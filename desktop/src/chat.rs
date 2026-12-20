//! Read control state only. Never inspect conversation text or edit fields.
use crate::Row;
use chrono::Utc;
use windows::{
    core::{BOOL, PWSTR},
    Win32::{
        Foundation::*,
        System::{Com::*, Threading::*, Variant::VARIANT},
        UI::{Accessibility::*, WindowsAndMessaging::*},
    },
};

fn is_chat(url: &str) -> bool {
    matches!(
        url.trim_end_matches('/'),
        "https://chatgpt.com" | "https://chat.openai.com"
    ) || url.starts_with("https://chatgpt.com/")
        || url.starts_with("https://chat.openai.com/")
}
unsafe extern "system" fn collect(hwnd: HWND, param: LPARAM) -> BOOL {
    if IsWindowVisible(hwnd).as_bool() {
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            let mut path = [0u16; 1024];
            let mut n = path.len() as u32;
            let ok =
                QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut n)
                    .is_ok();
            let _ = CloseHandle(h);
            if ok {
                let p = String::from_utf16_lossy(&path[..n as usize]).to_ascii_lowercase();
                let app = match p.rsplit('\\').next().unwrap_or("") {
                    "opencode-desktop.exe" => "OpenCode",
                    "claude.exe" | "claude-3p.exe" => "Claude Code",
                    "chatgpt.exe" => "ChatGPT Desktop",
                    "chrome.exe" | "msedge.exe" | "firefox.exe" | "brave.exe" => "ChatGPT Web",
                    _ => return BOOL(1),
                };
                (*(param.0 as *mut Vec<(HWND, &'static str)>)).push((hwnd, app));
            }
        }
    }
    BOOL(1)
}

#[tauri::command]
pub fn show_opencode() -> Result<(), String> {
    focus_app("OpenCode")
}
#[tauri::command]
pub fn show_claude() -> Result<(), String> {
    focus_app("Claude Code")
}

fn focus_app(target: &str) -> Result<(), String> {
    unsafe {
        let mut handles: Vec<(HWND, &'static str)> = vec![];
        EnumWindows(Some(collect), LPARAM(&mut handles as *mut _ as isize))
            .map_err(|_| "Window unavailable")?;
        let mut windows = handles
            .into_iter()
            .filter(|(_, app)| *app == target)
            .map(|(h, _)| h)
            .collect::<Vec<_>>();
        windows.sort_by_key(|&hwnd| {
            let mut rect = RECT::default();
            let _ = GetWindowRect(hwnd, &mut rect);
            std::cmp::Reverse((
                GetWindow(hwnd, GW_OWNER).is_err(),
                GetWindowTextLengthW(hwnd) > 0,
                i64::from(rect.right - rect.left) * i64::from(rect.bottom - rect.top),
            ))
        });
        for hwnd in windows {
            if IsIconic(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_RESTORE);
            }
            let _ = BringWindowToTop(hwnd);
            let _ = SetForegroundWindow(hwnd);
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
            // WebView hosts may activate their child control before their frame.
            if let Ok(u) =
                CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
            {
                if let Ok(root) = u.ElementFromHandle(hwnd) {
                    let _ = root.SetFocus();
                }
            }
            if GetForegroundWindow() == hwnd {
                return Ok(());
            }
        }
    }
    Err(format!("{target} window unavailable"))
}

#[test]
#[ignore]
fn live_focus() {
    if std::env::var_os("PERCH_TEST_FOCUS").is_some() {
        show_opencode().unwrap();
    }
}

unsafe fn inspect(
    u: &IUIAutomation,
    h: HWND,
    app: &str,
    id: &mut String,
    title: &mut String,
) -> windows::core::Result<&'static str> {
    let mut root = u.ElementFromHandle(h)?;
    if app == "ChatGPT Web" {
        let doc = u.CreatePropertyCondition(
            UIA_ControlTypePropertyId,
            &VARIANT::from(UIA_DocumentControlTypeId.0),
        )?;
        root = root.FindFirst(TreeScope_Descendants, &doc)?;
        let pattern: IUIAutomationValuePattern = root.GetCurrentPatternAs(UIA_ValuePatternId)?;
        let url = pattern.CurrentValue()?.to_string();
        if !is_chat(&url) {
            return Ok("");
        }
        if let Some(key) = url
            .split(['?', '#'])
            .next()
            .and_then(|p| p.split_once("/c/"))
            .and_then(|(_, s)| s.split('/').next())
            .filter(|s| {
                !s.is_empty()
                    && s.len() < 100
                    && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            *id = format!("web-{key}");
            *title = root
                .CurrentName()
                .unwrap_or_default()
                .to_string()
                .chars()
                .take(120)
                .collect();
        }
    }
    let button = u.CreatePropertyCondition(
        UIA_ControlTypePropertyId,
        &VARIANT::from(UIA_ButtonControlTypeId.0),
    )?;
    let controls = root.FindAll(TreeScope_Descendants, &button)?;
    let mut status = "open";
    for i in 0..controls.Length()?.min(500) {
        let Ok(b) = controls.GetElement(i) else {
            continue;
        };
        if b.CurrentIsOffscreen().map_or(true, |v| v.as_bool()) {
            continue;
        }
        match b
            .CurrentName()
            .unwrap_or_default()
            .to_string()
            .to_lowercase()
            .as_str()
        {
            "stop generating"
            | "stop streaming"
            | "stop response"
            | "stop generating response"
            | "توقف تولید"
            | "توقف پاسخ"
                if b.CurrentIsEnabled().is_ok_and(|v| v.as_bool()) =>
            {
                return Ok("running")
            }
            "send prompt" | "send message" | "ارسال پیام" => status = "ready",
            _ => (),
        }
    }
    Ok(status)
}
// Keep observed conversations in memory when switching browser tabs. A
// background tab has unknown status, so it must leave the active list.
fn retain_recent(rows: &mut Vec<Row>, previous: Vec<Row>, now: i64) {
    let mut ids = std::collections::HashSet::new();
    rows.retain(|r| ids.insert(r.id.clone()));
    for mut old in previous {
        if old.id.starts_with("web-") && !ids.contains(&old.id) {
            if old.state != "recent" {
                old.state = "recent".into();
                old.at = now;
                old.start = 0;
            }
            if now - old.at < 7_200_000 {
                rows.push(old)
            }
        }
    }
}
pub fn watch(mut publish: impl FnMut(Vec<Row>) -> bool) {
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
        let Ok(u): windows::core::Result<IUIAutomation> =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
        else {
            return;
        };
        let mut previous: Vec<Row> = vec![];
        loop {
            let mut handles: Vec<(HWND, &'static str)> = vec![];
            let _ = EnumWindows(Some(collect), LPARAM(&mut handles as *mut _ as isize));
            let mut rows = vec![];
            for (h, app) in handles {
                if matches!(app, "OpenCode" | "Claude Code") {
                    continue;
                }
                let mut id = format!("chat-{:p}", h.0);
                let mut title = String::new();
                let status = inspect(&u, h, app, &mut id, &mut title)
                    .unwrap_or(if app == "ChatGPT Desktop" { "open" } else { "" });
                if status.is_empty() {
                    continue;
                }

                let old = previous.iter().find(|r| r.id == id);
                let now = Utc::now().timestamp_millis();
                let start = if status == "running" {
                    old.filter(|r| r.state == status).map_or(now, |r| r.start)
                } else {
                    0
                };
                let at = old.filter(|r| r.state == status).map_or(now, |r| r.at);
                rows.push(Row {
                    id,
                    title,
                    agent: app.into(),
                    project: String::new(),
                    state: status.into(),
                    start,
                    at,
                    ..Default::default()
                });
            }
            // The Desktop app also owns utility windows. Keep one presence
            // indicator only when none of its windows expose a composer.
            let mut presence = rows
                .iter()
                .any(|r| r.agent == "ChatGPT Desktop" && r.state != "open");
            rows.retain(|r| {
                if r.agent != "ChatGPT Desktop" || r.state != "open" {
                    return true;
                }
                let keep = !presence;
                presence = true;
                keep
            });
            retain_recent(&mut rows, previous, Utc::now().timestamp_millis());
            previous = rows.clone();
            if !publish(rows) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_secs(4));
        }
        drop(u);
        CoUninitialize();
    }
}
#[test]
#[ignore]
fn live_desktop() {
    let mut seen = false;
    watch(|rows| {
        for r in rows {
            println!("{} {}", r.agent, r.state);
            if r.agent == "ChatGPT Desktop" && r.state == "open" {
                assert!(!seen)
            }
            seen |= r.agent == "ChatGPT Desktop";
        }
        false
    });
    assert!(seen)
}
#[test]
fn only_chatgpt_documents() {
    assert!(is_chat("https://chatgpt.com/c/1"));
    assert!(!is_chat("https://chatgpt.com.example.org/"))
}

#[test]
fn tab_history_expires_without_phantom_runs() {
    let mut rows = vec![];
    retain_recent(
        &mut rows,
        vec![Row {
            id: "web-a".into(),
            state: "running".into(),
            ..Default::default()
        }],
        100,
    );
    assert_eq!(rows[0].state, "recent");
    let mut later = vec![];
    retain_recent(&mut later, rows, 7_200_100);
    assert!(later.is_empty())
}
