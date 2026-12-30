#![windows_subsystem = "windows"]
mod chat;
mod dock;
mod feeds;
mod hooks;
mod notify;
mod opencode_events;
mod questions;
mod shortcut;
use std::{
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{
    menu::{CheckMenuItemBuilder, MenuBuilder, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_notification::NotificationExt;

#[derive(Default, Clone, serde::Serialize)]
struct Activity {
    #[serde(skip)]
    id: String,
    title: String,
    start: i64,
    end: i64,
}
#[derive(Default, Clone, serde::Serialize)]
struct Quota {
    minutes: i64,
    left: f64,
    reset: i64,
    observed: i64,
}
#[derive(Default, Clone, serde::Serialize)]
struct Row {
    quotas: Vec<Quota>,
    limited: Vec<i64>,
    questions: Vec<questions::Question>,
    steps: Vec<String>,
    title: String,
    model: String,
    activities: Vec<Activity>,
    id: String,
    agent: String,
    terminal: bool,
    unlinked: bool,
    #[serde(skip)]
    turn: Option<String>,
    #[serde(skip)]
    finished: std::collections::HashSet<String>,
    project: String,
    dir: String,
    state: String,
    start: i64,
    at: i64,
}
type Hub = Arc<Mutex<[Vec<Row>; 3]>>;
// True when launched by the Windows startup entry: stay hidden in the tray
// until the user shows the widget (tray, hotkey, toast click, second launch).
pub struct AutostartHidden(pub std::sync::atomic::AtomicBool);
fn disarm_autostart(a: &tauri::AppHandle) {
    if let Some(s) = a.try_state::<AutostartHidden>() {
        s.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}
#[tauri::command]
fn hide(window: tauri::WebviewWindow) {
    let _ = window.hide();
}
type GoUsage = Arc<Mutex<Vec<Quota>>>;
// A failed refresh keeps the last readings until they reset; the meter
// tooltip still shows when they were checked. Dropping them after a fixed
// timeout made the meter vanish during outages.
fn quota_current(reset_secs: i64, now_ms: i64) -> bool {
    reset_secs * 1000 > now_ms
}
#[derive(serde::Serialize)]
struct Snapshot {
    rows: Vec<Row>,
    go: Vec<Quota>,
}
#[tauri::command]
fn snapshot(h: tauri::State<Hub>, usage: tauri::State<GoUsage>) -> Snapshot {
    let mut rows: Vec<Row> = h.lock().unwrap().iter().flatten().cloned().collect();
    rows.sort_by_key(|r| {
        (
            r.questions.is_empty(),
            match r.state.as_str() {
                "review" => 0,
                "running" => 1,
                "failed" | "limited" => 2,
                "done" => 3,
                _ => 4,
            },
            std::cmp::Reverse(if r.state == "running" || r.state == "review" {
                r.start
            } else {
                r.at
            }),
            r.id.clone(),
        )
    });
    Snapshot {
        rows,
        go: usage.lock().unwrap().clone(),
    }
}
fn codex_review_link(rows: &[Row], session: &str) -> Option<String> {
    let id = session.strip_prefix("codex:")?;
    if id.len() != 36
        || !id.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
    {
        return None;
    }
    rows.iter()
        .any(|r| r.id == session && r.agent == "Codex Desktop" && r.state == "review")
        .then(|| format!("codex://threads/{id}"))
}

#[tauri::command]
fn show_codex(h: tauri::State<Hub>, session: String) -> Result<(), String> {
    use windows::{
        core::{HSTRING, PCWSTR},
        Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
    };
    let link = codex_review_link(&h.lock().unwrap()[0], &session).ok_or("Review unavailable")?;
    let result = unsafe {
        ShellExecuteW(
            None,
            windows::core::w!("open"),
            &HSTRING::from(link),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if result.0 as isize > 32 {
        Ok(())
    } else {
        Err("Codex unavailable".into())
    }
}

fn reply_source(
    rows: &[Row],
    session: &str,
    form: &str,
    revision: u64,
    permission: bool,
) -> Option<serde_json::Value> {
    rows.iter()
        .find(|r| r.id == session && r.agent == "OpenCode" && r.state == "review")
        .and_then(|r| {
            r.questions.iter().find(|q| {
                let id = if permission { &q.permission } else { &q.form };
                id.as_deref() == Some(form) && q.revision == Some(revision)
            })
        })
        .and_then(|q| q.source.clone())
}

#[tauri::command]
async fn reply_choice(
    h: tauri::State<'_, Hub>,
    session: String,
    form: String,
    permission: Option<bool>,
    revision: u64,
    picks: Option<Vec<Vec<usize>>>,
    index: usize,
) -> Result<(), String> {
    let permission = permission.unwrap_or(false);
    let source = reply_source(&h.lock().unwrap()[1], &session, &form, revision, permission)
        .ok_or("Question expired")?;
    tauri::async_runtime::spawn_blocking(move || {
        feeds::submit_choice(&session, &source, index, permission, picks)
    })
    .await
    .map_err(|_| "Reply failed")?
}
fn toggle(a: &tauri::AppHandle) {
    disarm_autostart(a);
    if let Some(w) = a.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.show();
        }
    }
}
// Only shield missing rows. A successful read that resolves a request wins.
#[derive(Default)]
struct Reviews {
    missing: std::collections::HashSet<String>,
}
impl Reviews {
    fn reconcile(&mut self, previous: &[Row], next: &mut Vec<Row>) {
        let mut missing = std::collections::HashSet::new();
        for old in previous.iter().filter(|r| r.state == "review") {
            if old.unlinked || self.missing.contains(&old.id) {
                continue;
            }
            if next.iter().any(|r| r.id == old.id) {
                continue;
            }
            next.push(old.clone());
            missing.insert(old.id.clone());
        }
        self.missing = missing;
    }
}
fn main() {
    let argv: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if argv.first().map(|v| v.as_os_str()) == Some(std::ffi::OsStr::new("--perch-hook")) {
        if let Some(provider) = argv.get(1).and_then(|v| v.clone().into_string().ok()) {
            hooks::forward(&provider);
        }
        return;
    }
    let autostart_hidden = argv.iter().any(|v| v.as_os_str() == "--autostart");
    let hub = Hub::default();
    let usage = GoUsage::default();
    let notifier = Arc::new(Mutex::new(notify::Notifier::new()));
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|a, _, _| {
            disarm_autostart(a);
            if let Some(w) = a.get_webview_window("main") {
                let _ = w.show();
            }
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .app_name("Perch")
                .args(vec!["--autostart"])
                .build(),
        )
        .manage(AutostartHidden(std::sync::atomic::AtomicBool::new(
            autostart_hidden,
        )))
        .manage(hub.clone())
        .manage(dock::Position::default())
        .manage(usage.clone())
        .invoke_handler(tauri::generate_handler![
            hide,
            snapshot,
            reply_choice,
            chat::show_opencode,
            chat::show_claude,
            show_codex,
            dock::layout,
            dock::drag
        ])
        .setup(move |app| {
            // Start with Windows on first run (hidden in the tray); the tray
            // toggle below is the user's persistent choice after that.
            let marker = app
                .handle()
                .path()
                .app_local_data_dir()
                .unwrap_or_default()
                .join("autostart-default.txt");
            if !marker.exists() {
                let _ = app.autolaunch().enable();
                let _ = std::fs::write(&marker, "1");
            }
            let autostart_item =
                CheckMenuItemBuilder::with_id("autostart-toggle", "Start with Windows")
                    .checked(app.autolaunch().is_enabled().unwrap_or(false))
                    .build(app)?;
            let codex_hooks_item =
                CheckMenuItemBuilder::with_id("codex-hooks", "Codex hooks")
                    .checked(hooks::is_installed("codex"))
                    .build(app)?;
            let claude_hooks_item =
                CheckMenuItemBuilder::with_id("claude-hooks", "Claude hooks")
                    .checked(hooks::is_installed("claude"))
                    .build(app)?;
            let shortcut_path = app
                .path()
                .app_local_data_dir()
                .unwrap_or_default()
                .join("shortcut.txt");
            let preset = shortcut::load_preset(&shortcut_path);
            let hotkey = Arc::new(shortcut::Shortcut::start(app.handle().clone(), preset));
            let shortcut_item = MenuItem::with_id(
                app,
                "shortcut",
                format!(
                    "Global shortcut: {} (click to change)",
                    shortcut::PRESETS[preset].0
                ),
                true,
                None::<&str>,
            )?;
            let notify_toggle = CheckMenuItemBuilder::with_id("notify-toggle", "Notifications")
                .checked(true)
                .build(app)?;
            let notify_sound = CheckMenuItemBuilder::with_id("notify-sound", "Notification sound")
                .checked(false)
                .build(app)?;
            let menu = MenuBuilder::new(app)
                .text("toggle", "Show / Hide Perch")
                .text("reset", "Reset position")
                .separator()
                .item(&notify_toggle)
                .item(&notify_sound)
                .item(&shortcut_item)
                .item(&autostart_item)
                .item(
                    &MenuItem::with_id(app, "proj-colors", "Toggle project colors", true, None::<&str>)
                        .map_err(|e| e.to_string())?,
                )
                .separator()
                .item(&codex_hooks_item)
                .item(&claude_hooks_item)
                .separator()
                .text("quit", "Quit Perch")
                .build()?;
            TrayIconBuilder::new()
                .tooltip("Perch")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, e| {
                    if matches!(
                        e,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        toggle(tray.app_handle())
                    }
                })
                .on_menu_event({
                    let state = notifier.clone();
                    let toggle_item = notify_toggle.clone();
                    let sound_item = notify_sound.clone();
                    let autostart_item_menu = autostart_item.clone();
                    let codex_hooks_menu = codex_hooks_item.clone();
                    let claude_hooks_menu = claude_hooks_item.clone();
                    let hotkey_menu = hotkey.clone();
                    let shortcut_path_menu = shortcut_path.clone();
                    let shortcut_label_item = shortcut_item.clone();
                    move |a, e| match e.id.as_ref() {
                        "quit" => {
                            hotkey_menu.stop();
                            a.exit(0)
                        }
                        "autostart-toggle" => {
                        let on = !a.autolaunch().is_enabled().unwrap_or(false);
                        if on {
                            let _ = a.autolaunch().enable();
                        } else {
                            let _ = a.autolaunch().disable();
                        }
                        let _ = autostart_item_menu
                            .set_checked(a.autolaunch().is_enabled().unwrap_or(on));
                    }
                    "proj-colors" => {
                        if let Some(w) = a.get_webview_window("main") {
                            let _ = w.eval(
                                "window.__perchToggleProjColors && window.__perchToggleProjColors()",
                            );
                        }
                    }
                    "shortcut" => {
                            let next = hotkey_menu.cycle();
                            shortcut::save_preset(&shortcut_path_menu, next);
                            let _ = shortcut_label_item.set_text(format!(
                                "Global shortcut: {} (click to change)",
                                shortcut::PRESETS[next].0
                            ));
                        }
                        "toggle" => toggle(a),
                        "notify-toggle" => {
                            let on = {
                                let mut n = state.lock().unwrap();
                                n.enabled = !n.enabled;
                                n.enabled
                            };
                            let _ = toggle_item.set_checked(on);
                        }
                        "notify-sound" => {
                            let on = {
                                let mut n = state.lock().unwrap();
                                n.sound = !n.sound;
                                n.sound
                            };
                            let _ = sound_item.set_checked(on);
                        }
                        "codex-hooks" => {
                            hooks::configure("codex", !hooks::is_installed("codex"));
                            let _ =
                                codex_hooks_menu.set_checked(hooks::is_installed("codex"));
                        }
                        "claude-hooks" => {
                            hooks::configure("claude", !hooks::is_installed("claude"));
                            let _ =
                                claude_hooks_menu.set_checked(hooks::is_installed("claude"));
                        }
                        "reset" => {
                            disarm_autostart(a);
                            if let Some(w) = a.get_webview_window("main") {
                                let _ = w.eval("resetPosition()");
                            }
                        }
                        _ => (),
                    }
                })
                .build(app)?;
            // Keep account refreshes independent of session polling and the UI.
            thread::spawn(move || loop {
                if let Some(readings) = feeds::go_usage() {
                    *usage.lock().unwrap() = readings;
                } else {
                    let now = chrono::Utc::now().timestamp_millis();
                    usage
                        .lock()
                        .unwrap()
                        .retain(|q| quota_current(q.reset, now));
                }
                thread::sleep(Duration::from_secs(60));
            });
            let h = hub.clone();
            let events = hooks::subscribe();
            thread::spawn(move || {
                let mut logs = feeds::Sessions::default();
                let mut reviews = Reviews::default();
                let mut tracker = hooks::Tracker::default();
                loop {
                    let mut rows = logs.scan();
                    for e in events.try_iter().take(512) {
                        tracker.record(e);
                    }
                    tracker.merge(&mut rows, chrono::Utc::now().timestamp_millis());
                    reviews.reconcile(&h.lock().unwrap()[0], &mut rows);
                    h.lock().unwrap()[0] = rows;
                    if let Ok(e) = events.recv_timeout(Duration::from_secs(2)) {
                        tracker.record(e);
                    }
                }
            });
            let h = hub.clone();
            thread::spawn(move || {
                let mut reviews = Reviews::default();
                let changes = opencode_events::watch();
                loop {
                    let previous = h.lock().unwrap()[1].clone();
                    let mut rows = feeds::opencode(&previous);
                    reviews.reconcile(&previous, &mut rows);
                    let wait = if rows.is_empty() { 10 } else { 3 };
                    h.lock().unwrap()[1] = rows;
                    if changes.recv_timeout(Duration::from_secs(wait)).is_ok() {
                        thread::sleep(Duration::from_millis(100));
                        let _ = changes.try_recv();
                    }
                }
            });
            let chat_hub = hub.clone();
            thread::spawn(move || {
                chat::watch(move |rows| {
                    chat_hub.lock().unwrap()[2] = rows;
                    true
                })
            });
            // Fresh-request toasts. Clicking one opens that request in Perch;
            // a toast never submits a decision.
            {
                let notify_app = app.handle().clone();
                let click_app = notify_app.clone();
                let state = notifier.clone();
                let _ = notify_app.notification().on_action(
                    move |performed: &tauri_plugin_notification::ActionPerformed| {
                        if performed.action_id() != "tap" {
                            return;
                        }
                        let key = state.lock().unwrap().last_target.take();
                        disarm_autostart(&click_app);
                        if let Some(w) = click_app.get_webview_window("main") {
                            let _ = w.show();
                            if let Some(key) = key {
                                let _ = w.eval(format!(
                                    "window.__perchOpenItem && window.__perchOpenItem({key:?})"
                                ));
                            }
                        }
                    },
                );
            }
            {
                let h = hub.clone();
                let state = notifier.clone();
                let app = app.handle().clone();
                thread::spawn(move || loop {
                    let toast = {
                        let rows: Vec<Row> = h.lock().unwrap().iter().flatten().cloned().collect();
                        state
                            .lock()
                            .unwrap()
                            .update(&rows, chrono::Utc::now().timestamp_millis())
                    };
                    if let Some(t) = toast {
                        let mut b = app.notification().builder().title(&t.title).body(&t.body);
                        if state.lock().unwrap().sound {
                            b = b.sound("default");
                        }
                        let _ = b.show();
                    }
                    thread::sleep(Duration::from_secs(1));
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Perch failed to start");
}
#[test]
#[ignore]
fn local_sources() {
    let rows = feeds::Sessions::default().scan();
    for r in &rows {
        println!("{} {}", r.agent, r.state)
    }
    let open = feeds::opencode(&[]);
    println!(
        "OpenCode rows {}, pending forms {}, pending permissions {}",
        open.len(),
        open.iter()
            .flat_map(|r| &r.questions)
            .filter(|q| q.form.is_some())
            .count(),
        open.iter()
            .flat_map(|r| &r.questions)
            .filter(|q| q.permission.is_some())
            .count()
    );
    assert!(rows
        .iter()
        .any(|r| r.agent == "Codex Desktop" && r.state == "running"));
}

#[test]
fn codex_links_only_target_the_pending_desktop_thread() {
    let id = "codex:01234567-89ab-cdef-0123-456789abcdef";
    let mut row = Row {
        id: id.into(),
        agent: "Codex Desktop".into(),
        state: "review".into(),
        ..Default::default()
    };
    assert_eq!(
        codex_review_link(std::slice::from_ref(&row), id).unwrap(),
        "codex://threads/01234567-89ab-cdef-0123-456789abcdef"
    );
    row.state = "stopped".into();
    assert_eq!(codex_review_link(std::slice::from_ref(&row), id), None);
    row.state = "review".into();
    row.agent = "Codex".into();
    assert_eq!(codex_review_link(std::slice::from_ref(&row), id), None);
    row.agent = "Codex Desktop".into();
    row.id = "codex:../../settings".into();
    assert_eq!(codex_review_link(std::slice::from_ref(&row), &row.id), None);
}

#[test]
fn quota_stays_until_its_reset_not_a_fixed_timeout() {
    assert!(quota_current(2000, 1_999_999));
    assert!(!quota_current(2000, 2_000_000));
}
#[test]
fn desktop_version_matches_tauri_metadata() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(config["version"], env!("CARGO_PKG_VERSION"));
}

#[test]
fn transient_missing_samples_keep_reviews_but_not_stopped_sessions() {
    for agent in ["OpenCode", "Claude Code", "Codex Desktop", "Codex"] {
        let old = Row {
            id: "s".into(),
            agent: agent.into(),
            state: "review".into(),
            ..Default::default()
        };
        let mut reviews = Reviews::default();
        let mut answered = vec![Row {
            state: "running".into(),
            ..old.clone()
        }];
        reviews.reconcile(std::slice::from_ref(&old), &mut answered);
        assert_eq!(answered[0].state, "running");
        let mut next = vec![];
        reviews.reconcile(std::slice::from_ref(&old), &mut next);
        assert_eq!(next.len(), 1);
        let mut empty = vec![];
        reviews.reconcile(&next, &mut empty);
        assert!(empty.is_empty());
        let mut stopped = vec![Row {
            state: "stopped".into(),
            ..old.clone()
        }];
        reviews.reconcile(&next, &mut stopped);
        assert_eq!(stopped[0].state, "stopped");
    }
}
