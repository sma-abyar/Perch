use crate::{Activity, Row};

impl Row {
    fn usage(&mut self, limits: &Value, at: i64) {
        if limits["limit_id"].as_str().is_some_and(|id| id != "codex") {
            return;
        }
        for field in ["primary", "secondary"] {
            let w = &limits[field];
            let (Some(minutes), Some(used), Some(reset)) = (
                w["window_minutes"].as_i64(),
                w["used_percent"].as_f64(),
                w["resets_at"].as_i64(),
            ) else {
                continue;
            };
            if !matches!(minutes, 300 | 10080) || !(0.0..=100.0).contains(&used) {
                continue;
            }
            self.quotas.retain(|q| q.minutes != minutes);
            self.quotas.push(crate::Quota {
                minutes,
                left: 100. - used,
                reset,
                observed: at,
            });
        }
    }
    fn tool(&mut self, id: &Value, tool: Option<&str>, at: i64) {
        let Some(id) = id.as_str() else { return };
        if let Some(kind) = tool {
            let title = match kind {
                "Read" => "Read file",
                "Edit" | "Write" | "apply_patch" => "Edit file",
                "Grep" | "Glob" => "Search project",
                "exec" | "Bash" | "exec_command" => "Run command",
                "js" => "Use desktop",
                "wait" => "Wait for task",
                "web_search" | "WebSearch" => "Search web",
                _ => "Use tool",
            };
            if self.activities.len() >= 5 {
                self.activities.remove(0);
            }
            self.activities.push(Activity {
                id: id.into(),
                title: title.into(),
                start: at,
                end: 0,
            });
        } else if let Some(a) = self.activities.iter_mut().find(|a| a.id == id) {
            a.end = at
        }
    }
}

use chrono::Utc;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, SystemTime},
};
use walkdir::WalkDir;

fn name(s: &str) -> String {
    s.trim_end_matches(['\\', '/'])
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .chars()
        .take(60)
        .collect()
}
fn stamp(v: &Value) -> i64 {
    v["timestamp"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.timestamp_millis())
        .unwrap_or(0)
}

// Keep only the reported status of each step. A partial or unfamiliar plan
// cannot be represented faithfully, so omit the whole indicator.
fn steps(list: &Value) -> Vec<String> {
    let Some(items) = list.as_array() else {
        return vec![];
    };
    let mut out = Vec::new();
    for item in items {
        match item["status"].as_str() {
            Some("pending" | "in_progress" | "completed") => {
                out.push(item["status"].as_str().unwrap().into())
            }
            Some("cancelled" | "canceled") => continue,
            _ => return vec![],
        }
    }
    out
}

// Claude Desktop can stop the VM without writing a transcript interruption.
// Only keep lifecycle markers, keyed by the Desktop ID in the session metadata.
#[derive(Default)]
struct Lifecycle {
    offset: u64,
    stops: HashMap<String, i64>,
}
impl Lifecycle {
    fn record(&mut self, line: &str) {
        let Some((time, event)) = line.trim_end().split_once(" [info] ") else {
            return;
        };
        let id = if let Some(id) =
            event.strip_prefix("LocalAgentModeSessions.stop: sessionId=local_")
        {
            id
        } else if let Some((id, transition)) = event
            .strip_prefix("[Lifecycle] Session local_")
            .and_then(|s| s.split_once(": "))
        {
            match transition.split_once(" → ").map(|(_, to)| to) {
                Some("running") => {
                    self.stops.remove(id);
                    return;
                }
                Some("stopping") => id,
                Some("idle") if transition == "stopping → idle" && !self.stops.contains_key(id) => {
                    id
                }
                _ => return,
            }
        } else {
            return;
        };
        if let Some(at) = chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M:%S")
            .ok()
            .and_then(|t| t.and_local_timezone(chrono::Local).latest())
        {
            self.stops.insert(id.into(), at.timestamp_millis());
        }
    }
    fn refresh(&mut self, path: &Path) -> std::io::Result<()> {
        let file = File::open(path)?;
        let len = file.metadata()?.len();
        if len < self.offset {
            self.offset = 0;
        }
        if len == self.offset {
            return Ok(());
        }
        let mut input = BufReader::new(file);
        let start = self.offset.max(len.saturating_sub(2_000_000));
        input.seek(SeekFrom::Start(start))?;
        if start > self.offset {
            input.skip_until(b'\n')?;
            self.offset = input.stream_position()?;
        }
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let n = input.read_until(b'\n', &mut buf)?;
            if buf.last() != Some(&b'\n') {
                break;
            }
            self.offset += n as u64;
            if let Ok(line) = std::str::from_utf8(&buf) {
                self.record(line)
            }
        }
        self.stops
            .retain(|_, at| Utc::now().timestamp_millis() - *at < 86_400_000);
        Ok(())
    }
}
fn interrupted(content: &Value) -> bool {
    let marker = |v: &Value| {
        matches!(
            v.as_str(),
            Some("[Request interrupted by user]" | "[Request interrupted by user for tool use]")
        )
    };
    marker(content)
        || content.as_array().is_some_and(|parts| {
            parts.len() == 1 && parts[0]["type"] == "text" && marker(&parts[0]["text"])
        })
}

#[derive(Default)]
struct Log {
    offset: u64,
    row: Row,
    claude: bool,
    thread: String,
    internal: bool,
    turn: Option<String>,
    prompt: i64,
}
impl Log {
    fn apply_stop(&self, row: &mut Row, stop: Option<i64>) {
        // Lifecycle timestamps have seconds precision. Late retries aren't new prompts.
        if let Some(at) = stop.filter(|at| self.prompt < at + 1000) {
            row.state = "stopped".into();
            row.at = at.max(row.start);
            row.questions.clear();
        }
    }
    fn record(&mut self, v: &Value) {
        let typ = v["type"].as_str().unwrap_or("");
        let p = &v["payload"];
        let r = &mut self.row;
        let at = stamp(v);
        if !self.claude && typ == "event_msg" && p["type"] == "token_count" {
            r.usage(&p["rate_limits"], at);
        }
        let content = &v["message"]["content"];
        let stop = self.claude
            && match typ {
                "user" => interrupted(content),
                "system" => matches!(
                    v["subtype"].as_str(),
                    Some("interrupted" | "cancelled" | "canceled")
                ),
                "assistant" => matches!(
                    v["message"]["stop_reason"].as_str(),
                    Some("interrupted" | "cancelled" | "canceled")
                ),
                _ => false,
            };
        let prompt = self.claude
            && typ == "user"
            && v["isMeta"] != true
            && !stop
            && !content
                .as_array()
                .is_some_and(|a| a.iter().any(|x| x["type"] == "tool_result"));
        let mut restart = prompt;
        if prompt {
            self.prompt = at;
            r.steps.clear();
            r.questions.clear();
        }
        if !self.claude && typ == "event_msg" {
            let id = p["turn_id"].as_str();
            restart = p["type"] == "task_started"
                || (p["type"] == "user_message" && (id.is_none() || id != self.turn.as_deref()));
            if restart {
                if p["type"] == "task_started" || id.is_some() {
                    self.turn = id.map(str::to_owned)
                }
            } else if id.zip(self.turn.as_deref()).is_some_and(|(a, b)| a != b) {
                return;
            }
        }
        if r.state == "stopped"
            && !restart
            && !matches!(typ, "session_meta" | "custom-title" | "ai-title")
        {
            return;
        }
        if prompt || (!self.claude && typ == "event_msg" && p["type"] == "task_started") {
            r.finished.clear();
            r.turn = self.turn.clone();
        }
        let before: Vec<_> = r.questions.iter().map(|q| q.call.clone()).collect();
        let had_question = !before.is_empty();
        crate::questions::observe_at(&mut r.questions, v, self.claude, at);
        for call in before {
            if !call.is_empty() && !r.questions.iter().any(|q| q.call == call) {
                r.finished.insert(call);
            }
        }
        r.questions.retain(|q| !r.finished.contains(&q.call));
        if !r.questions.is_empty() || had_question {
            if at > 0 {
                r.at = at
            }
            if r.state.is_empty() || (r.questions.is_empty() && r.state == "review") {
                r.state = "running".into()
            }
        }
        let meta = if self.claude { v } else { p };
        if let Some(s) = meta["cwd"].as_str() {
            r.project = name(s);
            r.dir = s.to_string();
        }
        if typ == "custom-title" || typ == "ai-title" {
            if let Some(title) = v["customTitle"].as_str().or_else(|| v["aiTitle"].as_str()) {
                r.title = title.chars().take(120).collect();
            }
        }
        if typ == "turn_context" || typ == "assistant" {
            if let Some(model) = meta["model"]
                .as_str()
                .or_else(|| v["message"]["model"].as_str())
            {
                r.model = model.chars().take(60).collect()
            }
        }
        if typ == "event_msg" && p["type"] == "task_started" {
            r.steps.clear()
        }
        if typ == "event_msg" && p["type"] == "plan_update" {
            r.steps = steps(&p["plan"])
        }
        if typ == "response_item" && p["type"] == "function_call" && p["name"] == "update_plan" {
            if let Some(args) = p["arguments"]
                .as_str()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
            {
                r.steps = steps(&args["plan"]);
            }
        }
        if typ == "response_item" {
            match p["type"].as_str() {
                Some("function_call" | "custom_tool_call") => {
                    r.tool(&p["call_id"], p["name"].as_str(), at)
                }
                Some("function_call_output" | "custom_tool_call_output") => {
                    r.tool(&p["call_id"], None, at)
                }
                _ => (),
            }
        }
        if self.claude {
            for part in v["message"]["content"].as_array().into_iter().flatten() {
                if part["type"] == "tool_use" && part["name"] == "TodoWrite" {
                    r.steps = steps(&part["input"]["todos"])
                }
                match part["type"].as_str() {
                    Some("tool_use") => r.tool(&part["id"], part["name"].as_str(), at),
                    Some("tool_result") => r.tool(&part["tool_use_id"], None, at),
                    _ => (),
                }
            }
        }
        let state = if self.claude {
            r.agent = "Claude Code".into();
            match typ {
                _ if stop => "stopped",
                "user" if v["isMeta"] != true => "running",
                "assistant"
                    if v["isApiErrorMessage"] == true
                        && matches!(
                            v["error"].as_str(),
                            Some("rate_limit" | "rate_limit_error" | "usage_limit_exceeded")
                        ) =>
                {
                    "limited"
                }
                "assistant" if v["isApiErrorMessage"] == true => "failed",
                "assistant"
                    if matches!(
                        v["message"]["stop_reason"].as_str(),
                        Some("end_turn" | "stop_sequence" | "max_tokens")
                    ) =>
                {
                    "done"
                }
                "assistant" => "running",
                "system" if v["subtype"] == "turn_duration" => "done",
                _ => return,
            }
        } else {
            if typ == "session_meta" {
                self.internal =
                    p["thread_source"] == "guardian_review" || !p["source"]["subagent"].is_null();
                self.thread = p["id"].as_str().unwrap_or_default().into();
                r.agent = if p["originator"] == "Codex Desktop" {
                    "Codex Desktop"
                } else {
                    "Codex"
                }
                .into();
                return;
            }
            if typ != "event_msg" {
                return;
            }
            match p["type"].as_str() {
                Some("task_started" | "user_message") => "running",
                Some("task_complete" | "error")
                    if matches!(
                        p["error"]["codex_error_info"]
                            .as_str()
                            .or_else(|| p["codex_error_info"].as_str()),
                        Some("usage_limit_exceeded" | "rate_limit_exceeded")
                    ) =>
                {
                    "limited"
                }
                Some("task_complete" | "error")
                    if matches!(
                        p["error"]["codex_error_info"]
                            .as_str()
                            .or_else(|| p["codex_error_info"].as_str()),
                        Some("interrupted" | "cancelled" | "canceled")
                    ) =>
                {
                    "stopped"
                }
                Some("task_complete") if !p["error"].is_null() => "failed",
                Some("task_complete") => "done",
                Some("turn_aborted") => "stopped",
                Some(
                    "exec_approval_request" | "apply_patch_approval_request" | "request_user_input",
                ) => "review",
                Some("exec_command_end" | "patch_apply_end" | "item_completed" | "token_count")
                    if r.state == "running" || r.state.is_empty() =>
                {
                    "running"
                }
                Some("exec_command_begin" | "patch_apply_begin") => "running",
                _ => return,
            }
        };
        if at == 0 {
            return;
        }
        let new_task = typ == "event_msg" && p["type"] == "task_started";
        if state == "running"
            && (prompt || new_task || (r.state != "running" && r.state != "review"))
        {
            r.activities.clear();
            r.start = at
        }
        if matches!(state, "stopped" | "failed" | "limited" | "done") {
            r.questions.clear();
        }
        // Codex can report the same limit in both error and task_complete.
        if state == "limited" && !(r.state == "limited" && p["type"] == "task_complete") {
            r.limited.push(at);
            if r.limited.len() > 20 {
                r.limited.remove(0);
            }
        }
        r.state = state.into();
        r.at = at;
    }
    fn refresh(&mut self, path: &Path) -> std::io::Result<()> {
        let mut file = File::open(path)?;
        let len = file.metadata()?.len();
        if len == self.offset {
            return Ok(());
        }
        if len < self.offset {
            *self = Self {
                claude: self.claude,
                ..Default::default()
            };
        }
        let mut buf = Vec::new();
        // Read the metadata header and a bounded tail on first attachment.
        if len - self.offset > 2_000_000 {
            if self.offset == 0 && !self.claude {
                let mut head = BufReader::new((&mut file).take(1_000_000));
                head.read_until(b'\n', &mut buf)?;
                if let Ok(v) = serde_json::from_slice(&buf) {
                    self.record(&v)
                }
            }
            file.seek(SeekFrom::Start(len - 2_000_000))?;
            let mut reader = BufReader::new(&mut file);
            reader.skip_until(b'\n')?;
            self.offset = reader.stream_position()?;
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut input = BufReader::new(file.take(len - self.offset));
        loop {
            buf.clear();
            let n = input.read_until(b'\n', &mut buf)?;
            if buf.last() != Some(&b'\n') {
                break;
            }
            self.offset += n as u64;
            if let Ok(v) = serde_json::from_slice(&buf) {
                self.record(&v)
            }
        }
        Ok(())
    }
}
#[derive(Default)]
pub struct Sessions {
    lifecycle: HashMap<PathBuf, Lifecycle>,
    logs: HashMap<PathBuf, Log>,
    titles: HashMap<String, String>,
    index_len: u64,
    sizes: HashMap<PathBuf, (u64, SystemTime)>,
}
impl Sessions {
    pub fn scan(&mut self) -> Vec<Row> {
        self.scan_at(Utc::now().timestamp_millis())
    }
    fn scan_at(&mut self, now_ms: i64) -> Vec<Row> {
        let home = PathBuf::from(std::env::var_os("USERPROFILE").unwrap_or_default());
        let codex = std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or(home.join(".codex"))
            .join("sessions");
        let claude = std::env::var_os("CLAUDE_CONFIG_DIR")
            .map(PathBuf::from)
            .unwrap_or(home.join(".claude"))
            .join("projects");
        let mut sources = vec![(codex.clone(), 4, false), (claude, 2, true)];
        let mut desktop = HashMap::new();
        for root in [
            "AppData/Local/Claude-3p",
            "AppData/Local/Claude",
            "AppData/Roaming/Claude",
        ] {
            let path = home.join(root).join("logs/main.log");
            let lifecycle = self.lifecycle.entry(path.clone()).or_default();
            let _ = lifecycle.refresh(&path);
            let base = home.join(root).join("local-agent-mode-sessions");
            // Only inspect per-session metadata and the matching VM project.
            // Never walk mounted workspaces, audit files or plugin directories.
            for entry in WalkDir::new(base)
                .min_depth(3)
                .max_depth(3)
                .into_iter()
                .flatten()
            {
                let path = entry.path();
                let Some(local) = path
                    .file_stem()
                    .and_then(|n| n.to_str())
                    .and_then(|s| s.strip_prefix("local_"))
                else {
                    continue;
                };
                if !entry.file_type().is_file()
                    || path.extension().is_none_or(|e| e != "json")
                    || local.len() < 8
                    || !local.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                {
                    continue;
                }
                if entry
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|age| age.as_secs() > 86400)
                {
                    continue;
                }
                let Some(v) = File::open(path)
                    .ok()
                    .and_then(|f| serde_json::from_reader::<_, Value>(f.take(2_000_000)).ok())
                else {
                    continue;
                };
                if v["isArchived"] == true {
                    continue;
                }
                let Some(id) = v["cliSessionId"].as_str() else {
                    continue;
                };
                let title: String = v["title"]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .take(120)
                    .collect();
                desktop.insert(id.to_owned(), (title, lifecycle.stops.get(local).copied()));
                let project = path
                    .parent()
                    .unwrap()
                    .join(&local[..8])
                    .join(".claude/projects");
                sources.push((project, 2, true));
            }
        }
        let index = codex.with_file_name("session_index.jsonl");
        if let Ok(file) = File::open(index) {
            let len = file.metadata().map_or(0, |m| m.len());
            if len != self.index_len {
                self.titles.clear();
                for line in BufReader::new(file).lines().map_while(Result::ok) {
                    if let Ok(v) = serde_json::from_str::<Value>(&line) {
                        if let (Some(id), Some(title)) =
                            (v["id"].as_str(), v["thread_name"].as_str())
                        {
                            self.titles
                                .insert(id.into(), title.chars().take(120).collect());
                        }
                    }
                }
                self.index_len = len;
            }
        }
        let now = SystemTime::now();
        let mut files = vec![];
        for (base, depth, is_claude) in sources {
            for e in WalkDir::new(base).max_depth(depth).into_iter().flatten() {
                if !e.file_type().is_file() || e.path().extension().is_none_or(|x| x != "jsonl") {
                    continue;
                }
                // Windows can keep mtime frozen while Desktop holds the rollout open.
                let Ok(m) = e.metadata() else { continue };
                let Some(t) = m.modified().ok() else { continue };
                let path = e.into_path();
                let entry = self.sizes.entry(path.clone()).or_insert((m.len(), t));
                if m.len() != entry.0 {
                    *entry = (m.len(), now)
                }
                if now.duration_since(entry.1).unwrap_or_default().as_secs() < 86400 {
                    files.push((entry.1, path, is_claude))
                }
            }
        }
        let paths: std::collections::HashSet<_> = files.iter().map(|(_, path, _)| path).collect();
        self.logs.retain(|p, _| paths.contains(p));
        let mut out = HashMap::<String, Row>::new();
        for (_, path, c) in files {
            let log = self.logs.entry(path.clone()).or_insert_with(|| Log {
                claude: c,
                ..Default::default()
            });
            if (log.refresh(&path).is_err()
                && log.row.questions.is_empty()
                && log.row.state != "review")
                || log.internal
            {
                continue;
            }
            let mut r = log.row.clone();
            if !c {
                r.title = self.titles.get(&log.thread).cloned().unwrap_or_default();
            }
            if r.state.is_empty() || r.agent.is_empty() {
                continue;
            }
            let stem = path.file_stem().unwrap().to_string_lossy();
            if c {
                r.terminal = !desktop.contains_key(stem.as_ref());
                if let Some((title, stop)) = desktop.get(stem.as_ref()) {
                    log.apply_stop(&mut r, *stop);
                    if !title.is_empty() {
                        r.title = title.clone()
                    }
                    if r.project == "session" {
                        r.project.clear()
                    }
                }
                r.id = format!("claude:{stem}");
            } else {
                r.id = format!(
                    "codex:{}",
                    if log.thread.is_empty() {
                        stem.as_ref()
                    } else {
                        log.thread.as_str()
                    }
                );
            }
            if !r.questions.is_empty() {
                r.state = "review".into()
            }
            let age = now_ms - r.at;
            if r.state != "review" && age > 7200000 && !(r.state == "limited" && age <= 86400000) {
                continue;
            }
            if r.state == "running" && age > 900000 {
                r.state = "stale".into()
            }
            if out.get(&r.id).is_none_or(|prev| prev.at < r.at) {
                out.insert(r.id.clone(), r);
            }
        }
        out.into_values().collect()
    }
}

fn api(exe: &Path, route: &str) -> Option<Value> {
    let mut child = Command::new(exe)
        .args(["api", "GET", route])
        .creation_flags(0x08000000)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let read = std::thread::spawn(move || {
        serde_json::from_reader::<_, Value>(stdout.take(4_000_000)).ok()
    });
    for _ in 0..60 {
        if let Ok(Some(s)) = child.try_wait() {
            return s.success().then(|| read.join().ok().flatten()).flatten();
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}
fn opencode_stopped(outcome: &Value, start: i64, end: i64) -> bool {
    start <= end
        && matches!(
            outcome.as_str(),
            Some("interrupted" | "cancelled" | "canceled")
        )
}
pub(crate) fn submit_choice(
    session: &str,
    form: &Value,
    index: usize,
    permission: bool,
    picks: Option<Vec<Vec<usize>>>,
) -> Result<(), String> {
    let (kind, payload) = if permission {
        ("permission", crate::questions::decision(form, index))
    } else {
        (
            "form",
            crate::questions::answers(form, &picks.unwrap_or_else(|| vec![vec![index]])),
        )
    };
    let payload = payload.ok_or("Unsupported option")?;
    let id = form["id"].as_str().ok_or("Missing form")?;
    let exe = opencode_cli();
    let route = format!("/api/session/{session}/{kind}");
    let live = api(&exe, &route).ok_or("Cannot verify form")?;
    if form["sessionID"] != session
        || !live["data"]
            .as_array()
            .is_some_and(|items| items.contains(form))
    {
        return Err("Form changed".into());
    }
    // A successful form reply returns HTTP 204 with no JSON body.
    let mut child = Command::new(exe)
        .args([
            "api",
            "POST",
            &format!("{route}/{id}/reply"),
            "--data",
            &payload.to_string(),
        ])
        .creation_flags(0x08000000)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "OpenCode unavailable")?;
    for _ in 0..160 {
        if let Ok(Some(status)) = child.try_wait() {
            return if status.success() {
                Ok(())
            } else {
                Err("Reply failed".into())
            };
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("Check reply in OpenCode".into())
}

pub(crate) fn opencode_cli() -> PathBuf {
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default())
        .join("Programs/ai.opencode.desktop/opencode-cli.exe")
}

fn go_windows(data: &Value, observed: i64) -> Vec<crate::Quota> {
    [("rolling", 300), ("weekly", 10080)]
        .into_iter()
        .filter_map(|(key, minutes)| {
            let meter = &data["go"][key];
            let used = meter["percent"].as_f64()?;
            let reset = meter["resetsAt"].as_i64()?;
            if !(0.0..=100.0).contains(&used) || reset <= observed {
                return None;
            }
            Some(crate::Quota {
                minutes,
                left: if meter["limited"] == true {
                    0.0
                } else {
                    100.0 - used
                },
                reset: reset / 1000,
                observed,
            })
        })
        .collect()
}

pub fn go_usage() -> Option<Vec<crate::Quota>> {
    let exe = opencode_cli();
    if !exe.is_file() {
        return Some(vec![]);
    }
    let result = api(&exe, "/api/experimental/usage/limits")?;
    Some(go_windows(
        result.get("data")?,
        Utc::now().timestamp_millis(),
    ))
}

fn pending(
    exe: &Path,
    dir: &str,
    id: &str,
    kind: &str,
    cache: &mut HashMap<(String, String), Option<Value>>,
) -> Option<Vec<Value>> {
    let scoped = cache.entry((dir.into(), kind.into())).or_insert_with(|| {
        if dir.is_empty() {
            return None;
        }
        let encoded: String = dir.bytes().map(|b| format!("%{b:02X}")).collect();
        let route = if kind == "permission" {
            "permission/request"
        } else {
            "form"
        };
        api(exe, &format!("/api/{route}?location[directory]={encoded}"))
            .filter(|v| v["data"].is_array())
    });
    let fallback;
    let raw = if let Some(data) = scoped {
        data
    } else {
        fallback = api(exe, &format!("/api/session/{id}/{kind}"))?;
        &fallback
    };
    Some(
        raw["data"]
            .as_array()?
            .iter()
            .filter(|item| item["sessionID"] == id)
            .cloned()
            .collect(),
    )
}

// Bind the visible request to the entire schema, including option values that
// never leave Rust. A reused form ID must not apply an old click to new data.
fn assign_revisions(questions: &mut [crate::questions::Question], old: Option<&Row>) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    for q in questions.iter_mut().filter(|q| q.source.is_some()) {
        q.revision = Some(
            old.and_then(|r| {
                r.questions.iter().find(|prev| {
                    prev.form == q.form
                        && prev.permission == q.permission
                        && prev.source == q.source
                })
            })
            .and_then(|prev| prev.revision)
            .unwrap_or_else(|| NEXT.fetch_add(1, Ordering::Relaxed)),
        );
    }
}

pub fn opencode(previous: &[Row]) -> Vec<Row> {
    let exe = opencode_cli();
    if !exe.is_file() {
        return vec![];
    }
    let mut rows = vec![];
    let mut seen = std::collections::HashSet::new();
    let mut requests = HashMap::new();
    let mut cursors = std::collections::HashSet::new();
    let base = "/api/session?limit=50&order=desc&archived=false";
    let mut route = base.to_string();
    loop {
        let Some(data) = api(&exe, &route).filter(|v| v["data"].is_array()) else {
            // A timeout is not evidence that any session ended.
            return previous.to_vec();
        };
        let mut recent = false;
        for v in data["data"].as_array().into_iter().flatten() {
            if v["time"]["updated"]
                .as_i64()
                .is_some_and(|at| Utc::now().timestamp_millis() - at <= 7200000)
            {
                recent = true;
            }
            let Some(id) = v["id"].as_str() else { continue };
            if !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
                || !v["time"]["archived"].is_null()
            {
                continue;
            }
            let time = &v["time"];
            let start = time["busy"].as_i64().unwrap_or_default();
            let end = time["idle"].as_i64().unwrap_or_default();
            if !seen.insert(id.to_owned()) {
                continue;
            }
            let at = start
                .max(end)
                .max(time["updated"].as_i64().unwrap_or_default());
            let old = previous.iter().find(|r| r.id == id && r.state == "review");
            if Utc::now().timestamp_millis() - at > 7200000 && start <= end && old.is_none() {
                continue;
            }
            recent = true;
            let dir = v["location"]["directory"].as_str().unwrap_or_default();
            let stopped = opencode_stopped(&v["outcome"], start, end);
            let mut questions = vec![];
            if !stopped {
                for kind in ["permission", "form"] {
                    if let Some(items) = pending(&exe, dir, id, kind, &mut requests) {
                        if kind == "permission" {
                            questions.extend(items.iter().filter_map(crate::questions::permission));
                        } else {
                            questions.extend(crate::questions::forms(
                                &serde_json::json!({"data":items}),
                            ));
                        }
                    } else if let Some(old) = old {
                        questions.extend(
                            old.questions
                                .iter()
                                .filter(|q| q.review.is_some() == (kind == "permission"))
                                .cloned(),
                        );
                    }
                }
            }
            if !v["parentID"].is_null() && questions.is_empty() {
                continue;
            }
            assign_revisions(&mut questions, old);
            let state = if stopped {
                "stopped"
            } else if !questions.is_empty() {
                "review"
            } else if start > end {
                "running"
            } else {
                match v["outcome"].as_str() {
                    Some("succeeded") => "done",
                    Some("failed") => "failed",
                    _ => "quiet",
                }
            };
            rows.push(Row {
                questions,
                limited: vec![],
                quotas: vec![],
                id: id.into(),
                title: v["title"]
                    .as_str()
                    .unwrap_or_default()
                    .chars()
                    .take(120)
                    .collect(),
                model: v["model"]["id"].as_str().unwrap_or("").into(),
                steps: steps(&v["todos"]),
                activities: vec![],
                agent: "OpenCode".into(),
                terminal: false,
                project: name(v["location"]["directory"].as_str().unwrap_or("")),
                dir: v["location"]["directory"].as_str().unwrap_or("").into(),
                state: state.into(),
                start,
                at,
                ..Default::default()
            });
        }
        if !recent {
            break;
        }
        let Some(cursor) = data["cursor"]["next"].as_str() else {
            break;
        };
        if cursor.is_empty() || !cursors.insert(cursor.to_owned()) {
            break;
        }
        let encoded: String = cursor.bytes().map(|b| format!("%{b:02X}")).collect();
        route = format!("{base}&cursor={encoded}");
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_old_selection_cannot_answer_a_changed_form_with_the_same_id() {
        let mut data = json!({"data":[{"sessionID":"s","id":"form","fields":[
            {"key":"item","type":"string","options":[{"label":"Same","value":"old"}]}
        ]}]});
        let mut row = Row {
            id: "s".into(),
            agent: "OpenCode".into(),
            state: "review".into(),
            questions: crate::questions::forms(&data),
            ..Default::default()
        };
        assign_revisions(&mut row.questions, None);
        let revision = row.questions[0].revision.unwrap();
        let resolve = |r: &Row, id: &str| {
            crate::reply_source(std::slice::from_ref(r), id, "form", revision, false)
        };
        assert!(resolve(&row, "other").is_none());
        for value in ["old", "changed"] {
            data["data"][0]["fields"][0]["options"][0]["value"] = json!(value);
            let mut next = crate::questions::forms(&data);
            assign_revisions(&mut next, Some(&row));
            row.questions = next;
            assert_eq!(resolve(&row, "s").is_some(), value == "old");
        }
    }

    #[test]
    #[ignore]
    fn live_go_limits() {
        let readings = go_usage().expect("OpenCode usage API");
        assert!(readings.iter().any(|q| q.minutes == 10080));
        for q in readings {
            assert!(q.reset * 1000 > q.observed);
            println!("Go {} min: {}% remaining", q.minutes, q.left);
        }
    }
    #[test]
    fn go_usage_converts_milliseconds_and_omits_missing_or_expired_windows() {
        let mut data = json!({"go":{"rolling":{"percent":0,"resetsAt":30000},"weekly":{"percent":32,"resetsAt":40000},"monthly":{"percent":25,"resetsAt":50000}}});
        let both = go_windows(&data, 10000);
        assert_eq!(both.len(), 2);
        assert_eq!(
            (both[0].minutes, both[0].left, both[0].reset),
            (300, 100., 30)
        );
        let weekly = go_windows(&data, 30000);
        assert_eq!(weekly.len(), 1);
        assert_eq!((weekly[0].minutes, weekly[0].left), (10080, 68.));
        data["go"]["rolling"] = Value::Null;
        assert_eq!(go_windows(&data, 10000).len(), 1);
        assert!(go_windows(&data, 40000).is_empty());
        assert!(go_windows(&Value::Null, 0).is_empty());
    }
    #[test]
    #[ignore]
    fn replay_desktop_stop() {
        let path = PathBuf::from(std::env::var_os("PERCH_CLAUDE_REPLAY").unwrap());
        let meta: Value = serde_json::from_reader(File::open(&path).unwrap()).unwrap();
        let id = meta["cliSessionId"].as_str().unwrap();
        let local = path
            .file_stem()
            .unwrap()
            .to_str()
            .unwrap()
            .strip_prefix("local_")
            .unwrap();
        let mut sessions = Sessions::default();
        let rows = sessions.scan_at(0);
        let at = sessions
            .lifecycle
            .values()
            .find_map(|l| l.stops.get(local))
            .copied()
            .unwrap();
        let raw = sessions
            .logs
            .iter()
            .find(|(p, _)| p.file_stem().unwrap() == id)
            .unwrap()
            .1;
        assert_eq!(raw.row.state, "running");
        assert!(raw.prompt <= at + 999);
        let row = rows
            .iter()
            .find(|r| r.id == format!("claude:{id}"))
            .unwrap();
        assert_eq!(row.state, "stopped");
        assert_eq!(row.at, at);
        assert!(row.questions.is_empty());
    }
    #[test]
    fn desktop_stop_is_scoped_and_reversible() {
        let mut life = Lifecycle::default();
        life.record("2026-12-19 16:38:18 [info] LocalAgentModeSessions.stop: sessionId=local_abc");
        life.record("2026-12-19 16:38:19 [info] [Lifecycle] Session local_abc: stopping → idle");
        let at = life.stops["abc"];
        let mut log = Log {
            claude: true,
            ..Default::default()
        };
        log.record(&json!({"type":"assistant","timestamp":chrono::DateTime::from_timestamp_millis(at+5000).unwrap().to_rfc3339(),"message":{"content":[{"type":"tool_use","name":"AskUserQuestion","id":"a","input":{"questions":[{"question":"Which?"}]}}]}}));
        assert!(!log.row.questions.is_empty());
        let mut row = log.row.clone();
        log.apply_stop(&mut row, life.stops.get("other").copied());
        assert_eq!(row.state, "running");
        log.apply_stop(&mut row, Some(at));
        assert_eq!(row.state, "stopped");
        assert!(row.questions.is_empty());
        log.record(&json!({"type":"user","timestamp":chrono::DateTime::from_timestamp_millis(at+6000).unwrap().to_rfc3339(),"message":{"content":"again"}}));
        let mut row = log.row.clone();
        log.apply_stop(&mut row, Some(at));
        assert_eq!(row.state, "running");
        assert_eq!(row.start, at + 6000);
        life.record(
            "2026-12-19 16:38:24 [info] [Lifecycle] Session local_abc: initializing → running",
        );
        assert!(life.stops.is_empty());
    }
    #[test]
    fn cli_interrupt_survives_late_tool_output() {
        for content in [
            json!("[Request interrupted by user]"),
            json!([{"type":"text","text":"[Request interrupted by user for tool use]"}]),
        ] {
            let mut log = Log {
                claude: true,
                ..Default::default()
            };
            for (kind, msg, state) in [
                ("user", json!("start"), "running"),
                ("user", content, "stopped"),
                ("user", json!([{"type":"tool_result"}]), "stopped"),
                ("assistant", json!("late"), "stopped"),
                ("user", json!("again"), "running"),
            ] {
                log.record(&json!({"timestamp":"2026-12-19T21:38:05Z","type":kind,"message":{"content":msg}}));
                assert_eq!(log.row.state, state);
            }
        }
    }
    #[test]
    fn codex_abort_is_terminal_for_one_turn() {
        let mut log = Log::default();
        for (id, kind, state) in [
            ("a", "task_started", "running"),
            ("a", "turn_aborted", "stopped"),
            ("a", "exec_command_begin", "stopped"),
            ("a", "task_complete", "stopped"),
            ("b", "task_started", "running"),
            ("a", "turn_aborted", "running"),
            ("b", "task_complete", "done"),
        ] {
            log.record(&json!({"timestamp":"2026-12-19T21:38:05Z","type":"event_msg","payload":{"type":kind,"turn_id":id}}));
            assert_eq!(log.row.state, state);
        }
    }
    #[test]
    fn opencode_new_busy_overrides_old_interruption() {
        assert!(opencode_stopped(&json!("interrupted"), 100, 200));
        assert!(!opencode_stopped(&json!("interrupted"), 300, 200));
        assert!(!opencode_stopped(&json!("succeeded"), 100, 200));
    }
    #[test]
    fn codex_new_turn_resets_unfinished_run() {
        let mut log = Log::default();
        for (id, ts) in [("a", "2026-01-01T01:00:00Z"), ("b", "2026-01-01T01:00:10Z")] {
            log.record(&json!({"type":"event_msg","timestamp":ts,"payload":{"type":"task_started","turn_id":id}}));
            if id == "a" {
                log.record(&json!({"type":"response_item","timestamp":ts,"payload":{"type":"function_call","name":"exec","call_id":"1"}}));
            }
        }
        assert_eq!(log.row.start, log.row.at);
        assert!(log.row.activities.is_empty());
    }
    #[test]
    fn limited_error_dismisses_question_and_counts_once() {
        let mut log = Log::default();
        for p in [
            json!({"type":"task_started"}),
            json!({"type":"request_user_input","call_id":"q","questions":[{"question":"Which?"}]}),
            json!({"type":"error","codex_error_info":"usage_limit_exceeded"}),
            json!({"type":"task_complete","error":{"codex_error_info":"usage_limit_exceeded"}}),
        ] {
            log.record(&json!({"timestamp":"2026-01-01T01:00:00Z","type":"event_msg","payload":p}));
            if p["type"] == "request_user_input" {
                assert_eq!(log.row.questions.len(), 1);
            }
            if p["type"] == "error" {
                assert!(log.row.questions.is_empty());
            }
        }
        assert_eq!(log.row.limited.len(), 1);
    }
    #[test]
    fn history_keeps_five_durations_and_omits_call_details() {
        let mut l = Log::default();
        for i in 0..6 {
            for (kind, at) in [
                ("custom_tool_call", "2026-01-01T01:00:00Z"),
                ("custom_tool_call_output", "2026-01-01T01:00:02Z"),
            ] {
                l.record(&serde_json::json!({"type":"response_item","timestamp":at,"payload":{"type":kind,"name":"exec","call_id":i.to_string(),"input":"secret input","output":"secret output"}}));
            }
        }
        assert_eq!(l.row.activities.len(), 5);
        let a = &l.row.activities[0];
        assert_eq!(a.end - a.start, 2000);
        assert!(!serde_json::to_string(&l.row).unwrap().contains("secret"));
    }
    #[test]
    fn limits_survive_unrelated_counters_and_next_turn() {
        let mut log = Log::default();
        log.row.usage(&serde_json::json!({"limit_id":"codex","primary":{"used_percent":32,"window_minutes":300,"resets_at":200},"secondary":{"used_percent":52,"window_minutes":10080,"resets_at":500}}),100);
        log.row.usage(
            &serde_json::json!({"limit_id":"premium","primary":null}),
            120,
        );
        assert_eq!(log.row.quotas[0].left, 68.);
        assert_eq!(log.row.quotas[1].left, 48.);
        log.record(&serde_json::json!({"timestamp":"2026-12-19T21:38:41Z","type":"event_msg","payload":{"type":"task_complete","error":{"codex_error_info":"usage_limit_exceeded"}}}));
        assert_eq!(log.row.state, "limited");
        log.record(&serde_json::json!({"timestamp":"2026-12-20T06:40:01Z","type":"event_msg","payload":{"type":"task_started"}}));
        assert_eq!(log.row.state, "running");
        assert_eq!(log.row.limited.len(), 1)
    }
    #[test]
    fn exclude_background_reviews_only() {
        for (source, kind, internal) in [
            (serde_json::json!("vscode"), "user", false),
            (
                serde_json::json!({"subagent":"review"}),
                "guardian_review",
                true,
            ),
        ] {
            let mut l = Log::default();
            l.record(&serde_json::json!({"type":"session_meta","payload":{"source":source,"thread_source":kind}}));
            assert_eq!(l.internal, internal);
        }
    }
    #[test]
    fn plans_are_scoped_to_one_turn() {
        let mut l = Log::default();
        l.record(&serde_json::json!({"type":"response_item","payload":{"type":"function_call","name":"update_plan","arguments":r#"{"plan":[{"status":"completed"},{"status":"in_progress"}]}"#}}));
        assert_eq!(l.row.steps, ["completed", "in_progress"]);
        l.record(&serde_json::json!({"type":"event_msg","payload":{"type":"task_started"}}));
        assert!(l.row.steps.is_empty());
        let mut c = Log {
            claude: true,
            ..Default::default()
        };
        c.record(&serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"TodoWrite","input":{"todos":[{"status":"pending"}]}}]}}));
        assert_eq!(c.row.steps, ["pending"]);
        assert!(steps(&serde_json::json!([{"status":"unknown"}])).is_empty())
    }
    #[test]
    fn desktop_turn() {
        let mut l = Log::default();
        l.record(&serde_json::json!({"type":"session_meta","payload":{"cwd":"C:\\work\\Perch","originator":"Codex Desktop"}}));
        for (kind, s) in [("task_started", "running"), ("task_complete", "done")] {
            l.record(&serde_json::json!({"type":"event_msg","timestamp":"2026-01-01T01:00:00Z","payload":{"type":kind}}));
            assert_eq!(l.row.state, s);
        }
        assert_eq!(l.row.agent, "Codex Desktop");
        assert_eq!(l.row.project, "Perch");
    }
    #[test]
    fn claude_turn() {
        let mut l = Log {
            claude: true,
            ..Default::default()
        };
        for (reason, s) in [("tool_use", "running"), ("end_turn", "done")] {
            l.record(&serde_json::json!({"type":"assistant","timestamp":"2026-01-01T01:00:00Z","message":{"stop_reason":reason}}));
            assert_eq!(l.row.state, s);
        }
    }
}
