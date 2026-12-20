use std::{fs, thread, time::Duration};
use tauri::{Manager, WebviewWindow};
use windows::Win32::{
    Foundation::{HWND, POINT},
    UI::{Input::KeyboardAndMouse::GetAsyncKeyState, WindowsAndMessaging::*},
};
type Result<T> = std::result::Result<T, String>;
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn save_path(w: &WebviewWindow) -> Result<std::path::PathBuf> {
    let dir = w.app_handle().path().app_local_data_dir().map_err(err)?;
    fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.join("dock.json"))
}
fn axis(pos: i32, min: i32, max: i32, snap: i32) -> i32 {
    if pos <= min + snap {
        min
    } else if pos >= max - snap {
        max
    } else {
        pos
    }
}
fn bounds(w: &WebviewWindow, width: i32, height: i32, mode: &str) -> Result<[bool; 4]> {
    let p = w.outer_position().map_err(err)?;
    let old = w.outer_size().map_err(err)?;
    let mut anchor = [p.x, p.y, 0, 0];
    if mode == "restore" {
        anchor = fs::read(save_path(w)?)
            .ok()
            .and_then(|v| serde_json::from_slice(&v).ok())
            .unwrap_or([0, 0, 2, 1]);
    }
    let reset = mode == "reset" || anchor[2] == 2;
    let m = if reset {
        None
    } else {
        w.monitor_from_point(
            anchor[0] as f64 + old.width as f64 / 2.,
            anchor[1] as f64 + old.height as f64 / 2.,
        )
        .map_err(err)?
    }
    .or(w.primary_monitor().map_err(err)?)
    .ok_or("Missing monitor")?;
    let a = m.work_area();
    let dpi = m.scale_factor();
    let scale = |v: i32| (v as f64 * dpi).round() as i32;
    let left = a.position.x;
    let top = a.position.y;
    let right = left + a.size.width as i32;
    let bottom = top + a.size.height as i32;
    let width = scale(width.clamp(36, 348));
    let h = scale(height.clamp(30, 320));
    let docking = matches!(mode, "snap" | "instant");
    let snap = if docking { scale(32) } else { 1 };
    let resize = mode == "resize";
    let x = if reset {
        left + (right - left - width) / 2
    } else if anchor[2] == 1 || resize && (p.x + old.width as i32 - right).abs() <= 1 {
        right - width
    } else if mode == "restore" && anchor[0] > left + 1 {
        // Saved positions use the original 192-point strip as their reference.
        anchor[0] + (scale(192) - width) / 2
    } else if resize && p.x > left + 1 {
        p.x + (old.width as i32 - width) / 2
    } else {
        anchor[0]
    };
    let y = if reset {
        top
    } else if anchor[3] == 1 || resize && (p.y + old.height as i32 - bottom).abs() <= 1 {
        bottom - h
    } else {
        anchor[1]
    };
    let x = axis(x, left, right - width, snap);
    let y = axis(y, top, bottom - h, snap);
    let hwnd = HWND(w.hwnd().map_err(err)?.0);
    // Only the drag worker does native movement. Skip interpolation across displays.
    if mode == "snap"
        && (p.x != x || p.y != y)
        && (p.x - x).abs() <= snap
        && (p.y - y).abs() <= snap
    {
        let start = std::time::Instant::now();
        let mut prev = (p.x, p.y);
        loop {
            let t = start.elapsed().as_secs_f64() / 0.096;
            if t >= 1. {
                break;
            }
            let k = 1. - (1. - t).powi(2);
            let next = (
                p.x + ((x - p.x) as f64 * k).round() as i32,
                p.y + ((y - p.y) as f64 * k).round() as i32,
            );
            if next != prev {
                unsafe {
                    SetWindowPos(
                        hwnd,
                        None,
                        next.0,
                        next.1,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
                    )
                    .map_err(err)?
                }
                prev = next;
            }
            thread::sleep(Duration::from_millis(8));
        }
    }
    unsafe { SetWindowPos(hwnd, None, x, y, width, h, SWP_NOACTIVATE | SWP_NOZORDER).map_err(err)? }
    if docking || reset {
        let cx = if x == left || x == right - width {
            x
        } else {
            x + (width - scale(192)) / 2
        };
        fs::write(
            save_path(w)?,
            serde_json::to_vec(&[cx, y, (x == right - width) as i32, (y == bottom - h) as i32])
                .unwrap(),
        )
        .map_err(err)?;
    }
    Ok([y == top, x == right - width, y == bottom - h, x == left])
}
#[tauri::command]
pub fn layout(window: WebviewWindow, width: i32, height: i32, mode: String) -> Result<[bool; 4]> {
    let e = bounds(&window, width, height, &mode)?;
    if mode == "restore" || mode == "reset" {
        window.show().map_err(err)?
    }
    Ok(e)
}
#[tauri::command]
pub async fn drag(
    window: WebviewWindow,
    width: i32,
    height: i32,
    reduced: bool,
) -> Result<[bool; 4]> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = window.outer_position().map_err(err)?;
        let hwnd = HWND(window.hwnd().map_err(err)?.0);
        unsafe {
            let mut origin = POINT::default();
            GetCursorPos(&mut origin).map_err(err)?;
            let mut prev = origin;
            while GetAsyncKeyState(1) < 0 {
                let mut cur = POINT::default();
                GetCursorPos(&mut cur).map_err(err)?;
                if cur != prev {
                    SetWindowPos(
                        hwnd,
                        None,
                        p.x + cur.x - origin.x,
                        p.y + cur.y - origin.y,
                        0,
                        0,
                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOSIZE,
                    )
                    .map_err(err)?;
                    prev = cur;
                }
                thread::sleep(Duration::from_millis(8));
            }
        }
        bounds(
            &window,
            width,
            height,
            if reduced { "instant" } else { "snap" },
        )
    })
    .await
    .map_err(err)?
}
#[test]
fn negative_display() {
    assert_eq!(axis(-1900, -1920, -200, 32), -1920);
    assert_eq!(axis(-219, -1920, -200, 32), -200);
    assert_eq!(axis(-500, -1920, -200, 32), -500);
}
