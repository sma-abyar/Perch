use super::*;

#[test]
#[ignore = "requires installed CLIs, writes isolated hook fixtures to a new PERCH_FIXTURE_DIR"]
fn write_host_fixtures() {
    let dir = PathBuf::from(std::env::var_os("PERCH_FIXTURE_DIR").unwrap());
    let exe = PathBuf::from(std::env::var_os("PERCH_TEST_EXE").unwrap());
    assert!(exe.is_file());
    std::fs::create_dir(&dir).unwrap();
    for (provider, file) in [("codex", "hooks.json"), ("claude", "settings.json")] {
        config::update(&dir.join(provider).join(file), provider, &exe, true).unwrap();
    }
}
use serde_json::json;
use std::{
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
};

fn event(provider: &str, name: &str, tool: &str, call: &str, at: i64) -> Event {
    Event::parse(
        provider,
        &json!({
            "session_id":"s","hook_event_name":name,"tool_name":tool,
            "turn_id":"turn","tool_use_id":call,"tool_input":{"command":"private"},
            "notification_type":"permission_prompt","prompt":"private"
        }),
        at,
    )
    .unwrap()
}

#[test]
fn mcp_decline_and_cancel_resolve_only_the_same_server_and_request() {
    let mut t = Tracker::default();
    for (at, server, name, action) in [
        (1, "a", "Elicitation", ""),
        (2, "b", "Elicitation", ""),
        (3, "a", "ElicitationResult", "decline"),
        (4, "b", "ElicitationResult", "cancel"),
    ] {
        let e=Event::parse("claude",&json!({"session_id":"s","hook_event_name":name,
            "mcp_server_name":server,"elicitation_id":"same","action":action,"content":{"value":"secret"}}),at).unwrap();
        assert!(!serde_json::to_string(&e).unwrap().contains("secret"));
        t.record(e);
        let mut rows = vec![];
        t.merge(&mut rows, at);
        assert_eq!(
            rows.iter().map(|r| r.questions.len()).sum::<usize>(),
            [1, 2, 1, 0][at as usize - 1]
        );
    }
}

#[test]
fn hook_stop_does_not_overwrite_a_confirmed_result() {
    for state in ["done", "failed", "stopped", "limited"] {
        let mut t = Tracker::default();
        t.record(event("claude", "Stop", "", "", 8));
        let mut rows = vec![Row {
            id: "claude:s".into(),
            at: 7,
            state: state.into(),
            ..Default::default()
        }];
        t.merge(&mut rows, 9);
        assert_eq!(rows[0].state, state);
    }
}

#[test]
fn ignores_inactive_unrelated_and_malformed_messages() {
    for payload in [
        json!({"session_id":"s","hook_event_name":"Notification","notification_type":"idle_prompt"}),
        json!({"session_id":"s","hook_event_name":"PreToolUse","tool_name":"Bash"}),
        json!({"session_id":"s","hook_event_name":"PreToolUse","tool_name":"AskUserQuestion","agent_id":"child"}),
        json!({"session_id":"s","hook_event_name":"PostToolUse","tool_name":"Bash"}),
        json!({"session_id":"s","hook_event_name":"PermissionRequest","turn_id":"bad id","tool_name":"Bash"}),
        json!({"session_id":"../s","hook_event_name":"Stop"}),
    ] {
        assert!(Event::parse("claude", &payload, 1).is_none());
    }
    let e = event("codex", "PermissionRequest", "Bash", "", 1);
    assert!(!serde_json::to_string(&e).unwrap().contains("private"));
}

#[test]
fn scoped_hooks_handle_replays_out_of_order_results_and_same_named_sessions() {
    let mut t = Tracker::default();
    for (provider, tool) in [
        ("claude", "AskUserQuestion"),
        ("codex", "request_user_input"),
    ] {
        t.record(event(provider, "UserPromptSubmit", "", "", 1));
        t.record(event(provider, "PostToolUse", tool, "late", 4));
        for call in ["a", "b", "a", "late"] {
            t.record(event(provider, "PreToolUse", tool, call, 2));
        }
    }
    t.record(event(
        "claude",
        "PostToolUseFailure",
        "AskUserQuestion",
        "b",
        5,
    ));
    let mut rows = vec![];
    t.merge(&mut rows, 6);
    assert_eq!(rows.len(), 2);
    let claude = rows.iter().find(|r| r.id == "claude:s").unwrap();
    assert_eq!(claude.questions.len(), 1);
    assert_eq!(claude.questions[0].call, "a");
    assert_eq!(
        rows.iter()
            .find(|r| r.id == "codex:s")
            .unwrap()
            .questions
            .len(),
        2
    );
    t.record(event("claude", "Interrupt", "", "", 7));
    t.record(event("claude", "PreToolUse", "AskUserQuestion", "late", 6));
    let mut next = vec![];
    t.merge(&mut next, 8);
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].id, "codex:s");
}

#[test]
fn anonymous_permissions_are_session_advisories_only() {
    let mut t = Tracker::default();
    t.record(event("claude", "PermissionRequest", "Bash", "", 1));
    t.record(event("claude", "Notification", "", "", 2));
    t.record(event("claude", "PostToolUse", "Bash", "another-tool", 3));
    let mut rows = vec![];
    t.merge(&mut rows, 4);
    let q = &rows[0].questions;
    assert_eq!(q.len(), 1);
    assert_eq!(q[0].review, Some("Check"));
    assert!(q[0].source.is_none() && q[0].permission.is_none() && q[0].form.is_none());
    t.record(event("claude", "Stop", "", "", 5));
    t.merge(&mut rows, 6);
    assert!(rows[0].questions.is_empty());
    assert_eq!(rows[0].state, "quiet");
}

#[test]
fn log_details_replace_generic_notice_and_receipt_does_not_close_async_question() {
    let mut t = Tracker::default();
    t.record(event(
        "codex",
        "PreToolUse",
        "request_user_input_async",
        "a",
        1,
    ));
    let receipt = json!({"session_id":"s","hook_event_name":"PostToolUse","tool_name":"request_user_input_async","tool_use_id":"a","tool_response":{"accepted":true}});
    assert!(Event::parse("codex", &receipt, 2).is_none());
    let mut rows = vec![Row {
        id: "codex:s".into(),
        questions: vec![Prompt::notice("a", None, "Actual prompt", 1)],
        ..Default::default()
    }];
    t.merge(&mut rows, 3);
    assert_eq!(rows[0].questions.len(), 1);
    assert_eq!(rows[0].questions[0].text, "Actual prompt");
    rows[0].questions.clear();
    rows[0].finished.insert("a".into());
    rows[0].state = "running".into();
    t.merge(&mut rows, 4);
    assert!(rows[0].questions.is_empty());
}

#[test]
fn old_turn_stop_does_not_cancel_newer_review() {
    let mut t = Tracker::default();
    t.record(event("codex", "UserPromptSubmit", "", "", 10));
    t.record(event("codex", "PermissionRequest", "Bash", "a", 11));
    let mut stop = event("codex", "Stop", "", "", 12);
    stop.turn = Some("old".into());
    t.record(stop);
    let mut rows = vec![Row {
        id: "codex:s".into(),
        turn: Some("turn".into()),
        state: "running".into(),
        ..Default::default()
    }];
    t.merge(&mut rows, 13);
    assert_eq!(rows[0].state, "review");
    rows[0].state = "done".into();
    rows[0].questions.clear();
    rows[0].at = 14;
    t.merge(&mut rows, 15);
    assert_eq!(rows[0].state, "done");
    assert!(rows[0].questions.is_empty());
}

#[test]
#[ignore = "requires PERCH_TEST_EXE and Git Bash, uses a private test pipe"]
fn real_windows_relay() {
    let exe = PathBuf::from(std::env::var_os("PERCH_TEST_EXE").unwrap());
    assert!(exe.is_file());
    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::sync_channel(8);
    let name = pipe_name(Some(dir.path().as_os_str().to_owned()));
    let task = tauri::async_runtime::spawn(listen(name, tx));
    std::thread::sleep(Duration::from_millis(250));
    for (provider, shell) in [
        ("codex", "powershell.exe"),
        ("codex", "cmd.exe"),
        ("claude", r"C:\Program Files\Git\bin\bash.exe"),
    ] {
        let args: &[&str] = match shell {
            "cmd.exe" => &["/d", "/c"],
            "powershell.exe" => &["-NoProfile", "-NonInteractive", "-Command"],
            _ => &["--noprofile", "--norc", "-c"],
        };
        let cmd = config::command(provider, &exe).unwrap();
        let mut command = Command::new(shell);
        command.args(args);
        if shell == "cmd.exe" {
            command.raw_arg(&cmd);
        } else {
            command.arg(&cmd);
        }
        let mut child = command
            .creation_flags(0x08000000)
            .env("USERPROFILE", dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(br#"{"session_id":"test","hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"private"}}"#).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(
            output.status.success() && output.stdout.is_empty(),
            "{shell} {:?}",
            String::from_utf8_lossy(&output.stderr)
        );
        let signal = rx
            .recv_timeout(Duration::from_secs(3))
            .unwrap_or_else(|e| panic!("{shell} {e}"));
        assert_eq!(signal.session, format!("{provider}:test"));
        assert_eq!(signal.signal, Signal::Check);
    }
    task.abort();
}
