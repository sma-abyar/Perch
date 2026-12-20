#![windows_subsystem = "windows"]
mod chat;
mod dock;
mod feeds;
mod questions;
use std::{
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{
    menu::MenuBuilder,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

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
    project: String,
    state: String,
    start: i64,
    at: i64,
}
type Hub = Arc<Mutex<[Vec<Row>; 3]>>;
#[tauri::command]
fn hide(window: tauri::WebviewWindow) {
    let _ = window.hide();
}
type GoUsage = Arc<Mutex<Vec<Quota>>>;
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
        )
    });
    Snapshot {
        rows,
        go: usage.lock().unwrap().clone(),
    }
}
#[tauri::command]
async fn reply_choice(
    h: tauri::State<'_, Hub>,
    session: String,
    form: String,
    index: usize,
) -> Result<(), String> {
    let source = h.lock().unwrap()[1]
        .iter()
        .find(|r| r.id == session && r.state == "review")
        .and_then(|r| r.questions.iter().find(|q| q.form.as_ref() == Some(&form)))
        .and_then(|q| q.source.clone())
        .ok_or("Question expired")?;
    tauri::async_runtime::spawn_blocking(move || feeds::submit_choice(&session, &source, index))
        .await
        .map_err(|_| "Reply failed")?
}
fn toggle(a: &tauri::AppHandle) {
    if let Some(w) = a.get_webview_window("main") {
        if w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.show();
        }
    }
}
fn main() {
    let hub = Hub::default();
    let usage = GoUsage::default();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|a, _, _| {
            if let Some(w) = a.get_webview_window("main") {
                let _ = w.show();
            }
        }))
        .manage(hub.clone())
        .manage(usage.clone())
        .invoke_handler(tauri::generate_handler![
            hide,
            snapshot,
            reply_choice,
            chat::show_opencode,
            dock::layout,
            dock::drag
        ])
        .setup(move |app| {
            let menu = MenuBuilder::new(app)
                .text("toggle", "Show / Hide Perch")
                .text("reset", "Reset position")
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
                .on_menu_event(|a, e| match e.id.as_ref() {
                    "quit" => a.exit(0),
                    "toggle" => toggle(a),
                    "reset" => {
                        if let Some(w) = a.get_webview_window("main") {
                            let _ = w.eval("resetPosition()");
                        }
                    }
                    _ => (),
                })
                .build(app)?;
            // Keep account refreshes independent of session polling and the UI.
            thread::spawn(move || loop {
                if let Some(readings) = feeds::go_usage() {
                    *usage.lock().unwrap() = readings;
                } else {
                    let now = chrono::Utc::now().timestamp_millis();
                    usage.lock().unwrap().retain(|q| now - q.observed < 300_000);
                }
                thread::sleep(Duration::from_secs(60));
            });
            let h = hub.clone();
            thread::spawn(move || {
                let mut logs = feeds::Sessions::default();
                loop {
                    let rows = logs.scan();
                    h.lock().unwrap()[0] = rows;
                    thread::sleep(Duration::from_secs(2));
                }
            });
            let h = hub.clone();
            thread::spawn(move || loop {
                let rows = feeds::opencode();
                let wait = if rows.is_empty() { 15 } else { 6 };
                h.lock().unwrap()[1] = rows;
                thread::sleep(Duration::from_secs(wait));
            });
            thread::spawn(move || {
                chat::watch(|rows| {
                    hub.lock().unwrap()[2] = rows;
                    true
                })
            });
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
    println!("OpenCode rows {}", feeds::opencode().len());
    assert!(rows
        .iter()
        .any(|r| r.agent == "Codex Desktop" && r.state == "running"));
}
