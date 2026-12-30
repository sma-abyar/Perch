//! Read-only hook relay. The hook process never starts Tauri or returns a decision.
mod config;
#[cfg(test)]
mod tests;
pub(crate) use config::{configure, is_installed};

use crate::{questions::Question as Prompt, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::OpenOptions,
    io::{self, Read, Write},
    os::windows::fs::OpenOptionsExt,
    sync::mpsc::{self, SyncSender},
    time::Duration,
};
use tokio::{io::AsyncReadExt, net::windows::named_pipe::ServerOptions};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
enum Signal {
    Start,
    Question,
    AsyncQuestion,
    Plan,
    Permission,
    Check,
    Resolved,
    Stop,
    Interrupt,
    Failure,
    End,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Event {
    session: String,
    turn: Option<String>,
    call: Option<String>,
    signal: Signal,
    at: i64,
}

fn id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 180
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

impl Event {
    fn parse(provider: &str, v: &Value, at: i64) -> Option<Self> {
        use Signal::*;
        let claude = provider == "claude";
        if !(claude || provider == "codex")
            || !v["agent_id"].is_null()
            || !v["subagent_id"].is_null()
        {
            return None;
        }
        let session = v["session_id"].as_str().filter(|s| id(s))?;
        let turn = v["turn_id"].as_str().filter(|s| id(s)).map(String::from);
        if !v["turn_id"].is_null() && turn.is_none() {
            return None;
        }
        let mut call = v["tool_use_id"]
            .as_str()
            .filter(|s| id(s))
            .map(String::from);
        let tool = v["tool_name"].as_str();
        let signal = match v["hook_event_name"].as_str()? {
            "UserPromptSubmit" => Start,
            "Stop" => Stop,
            "StopFailure" if claude => Failure,
            "Interrupt" => Interrupt,
            "SessionEnd" => End,
            "PermissionRequest" => match (claude, tool?) {
                // These already have a correlated PreToolUse. A second,
                // anonymous notice would survive the actual answer.
                (true, "AskUserQuestion" | "ExitPlanMode") if call.is_none() => return None,
                (true, "AskUserQuestion") => Question,
                (true, "ExitPlanMode") => Plan,
                _ => Permission,
            },
            "Notification" if claude && v["notification_type"] == "permission_prompt" => Check,
            "Elicitation" | "ElicitationResult" if claude => {
                // Form-mode elicitation can omit the request ID. Never match
                // two concurrent forms by server name, action or message.
                call = v["mcp_server_name"]
                    .as_str()
                    .filter(|s| id(s))
                    .zip(v["elicitation_id"].as_str().filter(|s| id(s)))
                    .map(|(server, key)| format!("mcp:{}:{server}:{key}", server.len()))
                    .filter(|s| id(s));
                if v["hook_event_name"] == "Elicitation" {
                    Question
                } else if call.is_some()
                    && matches!(v["action"].as_str(), Some("accept" | "decline" | "cancel"))
                {
                    Resolved
                } else {
                    return None;
                }
            }
            "PreToolUse" => match (claude, tool?) {
                (true, "AskUserQuestion") | (false, "request_user_input") => Question,
                (true, "ExitPlanMode") => Plan,
                (false, "request_user_input_async") => AsyncQuestion,
                (false, "request_permissions") => Permission,
                _ => return None,
            },
            "PostToolUse" | "PostToolUseFailure" if call.is_some() => {
                // Async tool completion only acknowledges delivery. The structured
                // question reply (including partial replies) lives in the rollout.
                if !claude && tool == Some("request_user_input_async") {
                    return None;
                }
                Resolved
            }
            _ => return None,
        };
        let signal =
            if matches!(signal, Permission | Question | AsyncQuestion | Plan) && call.is_none() {
                Check
            } else {
                signal
            };
        if signal == Check {
            call = None;
        }
        Some(Self {
            session: format!("{provider}:{session}"),
            turn,
            call,
            signal,
            at,
        })
    }
}

fn pipe_name(profile: Option<std::ffi::OsString>) -> String {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut h = DefaultHasher::new();
    profile.hash(&mut h);
    format!(r"\\.\pipe\perch-observe-v1-{:016x}", h.finish())
}

// Only IDs, a timestamp and an enum cross the pipe. Never forward tool input,
// command lines, prompt text, answers, credentials or the transcript path.
pub(crate) fn forward(provider: &str) {
    let at = chrono::Utc::now().timestamp_millis();
    let mut input = Vec::new();
    if io::stdin().take(2_000_001).read_to_end(&mut input).is_err() || input.len() > 2_000_000 {
        return;
    }
    let Ok(v) = serde_json::from_slice(&input) else {
        return;
    };
    let Some(event) = Event::parse(provider, &v, at) else {
        return;
    };
    let Ok(bytes) = serde_json::to_vec(&event) else {
        return;
    };
    for _ in 0..5 {
        // SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION
        match OpenOptions::new()
            .write(true)
            .security_qos_flags(0x00110000)
            .open(pipe_name(std::env::var_os("USERPROFILE")))
        {
            Ok(mut pipe) => {
                let _ = pipe.write_all(&bytes);
                return;
            }
            Err(e) if e.raw_os_error() == Some(231) => std::thread::sleep(Duration::from_millis(8)),
            Err(_) => return,
        }
    }
}

async fn listen(name: String, tx: SyncSender<Event>) -> io::Result<()> {
    let mut opts = ServerOptions::new();
    opts.access_outbound(false).reject_remote_clients(true);
    let mut pipe = opts.first_pipe_instance(true).create(&name)?;
    loop {
        pipe.connect().await?;
        let next = opts.first_pipe_instance(false).create(&name)?;
        let mut reader = pipe.take(1025);
        pipe = next;
        let tx = tx.clone();
        tauri::async_runtime::spawn(async move {
            let mut bytes = Vec::new();
            if let Ok(Ok(1..=1024)) =
                tokio::time::timeout(Duration::from_millis(500), reader.read_to_end(&mut bytes))
                    .await
            {
                if let Ok(e) = serde_json::from_slice::<Event>(&bytes) {
                    if e.session.split_once(':').is_some_and(|(provider, s)| {
                        matches!(provider, "codex" | "claude") && id(s)
                    }) && e.call.as_deref().is_none_or(id)
                        && e.turn.as_deref().is_none_or(id)
                        && chrono::Utc::now().timestamp_millis().abs_diff(e.at) < 60_000
                    {
                        let _ = tx.try_send(e);
                    }
                }
            }
        });
    }
}

pub(crate) fn subscribe() -> mpsc::Receiver<Event> {
    let (tx, rx) = mpsc::sync_channel(512);
    tauri::async_runtime::spawn(async move {
        loop {
            let _ = listen(pipe_name(std::env::var_os("USERPROFILE")), tx.clone()).await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
    rx
}

#[derive(Default)]
struct Turn {
    id: Option<String>,
    start: i64,
    latest: i64,
    end: Option<Signal>,
    check: bool,
    pending: HashMap<String, (Signal, i64)>,
    resolved: HashSet<String>,
}

#[derive(Default)]
pub(crate) struct Tracker(HashMap<String, Turn>);

impl Tracker {
    pub(crate) fn record(&mut self, e: Event) {
        use Signal::*;
        if self.0.len() >= 512 && !self.0.contains_key(&e.session) {
            return;
        }
        let t = self.0.entry(e.session).or_default();
        let differs =
            t.id.as_ref()
                .zip(e.turn.as_ref())
                .is_some_and(|(a, b)| a != b);
        if e.signal == Start {
            if e.at < t.latest || (e.turn.is_some() && t.id == e.turn && t.start != 0) {
                return;
            }
            *t = Turn {
                id: e.turn,
                start: e.at,
                latest: e.at,
                ..Default::default()
            };
            return;
        }
        if differs || e.at < t.start || t.end.is_some() {
            return;
        }
        if t.id.is_none() {
            t.id = e.turn;
        }
        t.latest = t.latest.max(e.at);
        match e.signal {
            Stop | Interrupt | Failure | End => {
                if e.at < t.latest {
                    return;
                }
                t.end = Some(e.signal);
                t.pending.clear();
                t.check = false;
            }
            Check => t.check = true,
            Resolved => {
                if let Some(call) = e.call {
                    t.pending.remove(&call);
                    t.resolved.insert(call);
                }
            }
            Question | AsyncQuestion | Permission | Plan => {
                if let Some(call) = e.call {
                    if !t.resolved.contains(&call) {
                        t.pending.entry(call).or_insert((e.signal, e.at));
                    }
                }
            }
            Start => unreachable!(),
        }
    }

    pub(crate) fn merge(&mut self, rows: &mut Vec<Row>, now: i64) {
        use Signal::*;
        self.0.retain(|session, t| {
            let found = rows.iter().position(|r| &r.id == session);
            if let Some(i) = found {
                let r = &rows[i];
                let different = r
                    .turn
                    .as_ref()
                    .zip(t.id.as_ref())
                    .is_some_and(|(a, b)| a != b);
                if different {
                    return r.start < t.latest;
                }
                if r.start > t.latest && t.id.is_none() {
                    return false;
                }
                if matches!(r.state.as_str(), "done" | "failed" | "limited" | "stopped")
                    && (t.end.is_some()
                        || r.at >= t.latest
                        || (t.id.is_some() && r.turn == t.id)
                        || (t.start > 0 && r.at >= t.start))
                {
                    return false;
                }
            } else if t.end.is_some() || (t.pending.is_empty() && !t.check && t.start == 0) {
                return now - t.latest < 7200000;
            }
            if now - t.latest > 7200000 && t.pending.is_empty() && !t.check {
                return false;
            }
            let i = found.unwrap_or_else(|| {
                let claude = session.starts_with("claude:");
                rows.push(Row {
                    id: session.clone(),
                    agent: if claude { "Claude Code" } else { "Codex" }.into(),
                    unlinked: true,
                    start: t.start,
                    at: t.latest,
                    state: "running".into(),
                    ..Default::default()
                });
                rows.len() - 1
            });
            let r = &mut rows[i];
            if let Some(end) = t.end {
                if r.start <= t.latest && r.at <= t.latest {
                    r.questions.clear();
                    r.state = match end {
                        Interrupt => "stopped",
                        Failure => "failed",
                        _ => "quiet",
                    }
                    .into();
                    r.at = t.latest;
                }
                return true;
            }
            if t.start > r.at && (r.turn.is_none() || r.turn != t.id) {
                r.start = t.start;
                r.at = t.start;
                r.state = "running".into();
                r.questions.clear();
            }
            let had = !r.questions.is_empty();
            r.questions.retain(|q| !t.resolved.contains(&q.call));
            t.pending.retain(|call, _| !r.finished.contains(call));
            let mut pending: Vec<_> = t.pending.iter().collect();
            pending.sort_by_key(|(call, _)| *call);
            for (call, (kind, at)) in pending {
                if r.questions.iter().any(|q| &q.call == call) {
                    continue;
                }
                let (review, text) = match kind {
                    Plan => (Some("Plan"), "Review plan in Claude Code"),
                    Permission => (Some("Permission"), "Review permission in the source app"),
                    _ => (None, "Answer in the source app"),
                };
                r.questions.push(Prompt::notice(call, review, text, *at));
            }
            if t.check && r.questions.is_empty() {
                r.questions.push(Prompt::notice(
                    "",
                    Some("Check"),
                    "Check the source app for a pending request",
                    t.latest,
                ));
            }
            if !r.questions.is_empty() {
                r.state = "review".into();
            } else if had && r.state == "review" {
                r.state = "running".into();
            }
            true
        });
    }
}
