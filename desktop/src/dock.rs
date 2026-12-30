use std::{fs, sync::Mutex, thread, time::Duration};
use tauri::{Manager, WebviewWindow};
use windows::Win32::{
    Foundation::{HWND, POINT},
    UI::{Input::KeyboardAndMouse::GetAsyncKeyState, WindowsAndMessaging::*},
};
type Result<T> = std::result::Result<T, String>;
// dock.json horizontal modes: legacy/left = 0, right = 1, reset = 2.
const CENTERED: i32 = 3;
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

// Remember the user's placement, not the last panel size. A temporary clamp
// to the work area while opening must not turn a floating icon into a dock.
#[derive(Clone, Copy)]
struct Placement {
    center_x: i32,
    y: i32,
    edges: [bool; 4],
}

impl Placement {
    fn resize(self, [left, top, right, bottom]: [i32; 4], width: i32, height: i32) -> (i32, i32) {
        let [t, r, b, l] = self.edges;
        let x = if l {
            left
        } else if r {
            right - width
        } else {
            self.center_x - width / 2
        };
        let y = if t {
            top
        } else if b {
            bottom - height
        } else {
            self.y
        };
        (
            axis(x, left, right - width, 0),
            axis(y, top, bottom - height, 0),
        )
    }
}

#[derive(Default)]
pub struct Position(Mutex<Option<Placement>>);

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
            anchor[0] as f64
                + if mode == "restore" {
                    0.
                } else {
                    old.width as f64 / 2.
                },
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
    let position = w.state::<Position>();
    let placement = if mode == "resize" {
        *position.0.lock().map_err(err)?
    } else if anchor[2] == CENTERED {
        Some(Placement {
            center_x: anchor[0],
            y: anchor[1],
            edges: [anchor[1] == top, false, anchor[3] == 1, false],
        })
    } else {
        None
    };
    let x = if reset {
        left + (right - left - width) / 2
    } else if anchor[2] == 1 {
        right - width
    } else if mode == "restore" && anchor[0] > left + 1 {
        // Saved positions use the original 192-point strip as their reference.
        anchor[0] + scale(192) / 2 - width / 2
    } else {
        anchor[0]
    };
    let y = if reset {
        top
    } else if anchor[3] == 1 {
        bottom - h
    } else {
        anchor[1]
    };
    let (x, y) = if let Some(saved) = placement {
        saved.resize([left, top, right, bottom], width, h)
    } else {
        (
            axis(x, left, right - width, snap),
            axis(y, top, bottom - h, snap),
        )
    };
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
    if let Some(saved) = placement {
        if mode == "restore" {
            *position.0.lock().map_err(err)? = Some(saved);
        }
        return Ok(saved.edges);
    }
    let edges = [y == top, x == right - width, y == bottom - h, x == left];
    *position.0.lock().map_err(err)? = Some(Placement {
        center_x: x + width / 2,
        y,
        edges,
    });
    if docking || reset {
        let (cx, side) = if edges[3] || edges[1] {
            (x, edges[1] as i32)
        } else {
            (x + width / 2, CENTERED)
        };
        fs::write(
            save_path(w)?,
            serde_json::to_vec(&[cx, y, side, edges[2] as i32]).unwrap(),
        )
        .map_err(err)?;
    }
    Ok(edges)
}
#[tauri::command]
pub fn layout(
    window: WebviewWindow,
    hidden: tauri::State<crate::AutostartHidden>,
    width: i32,
    height: i32,
    mode: String,
) -> Result<[bool; 4]> {
    let e = bounds(&window, width, height, &mode)?;
    // Launched by the startup entry: positioning (SetWindowPos) surfaces the
    // window, so re-hide after every layout until the user shows it.
    if hidden.0.load(std::sync::atomic::Ordering::SeqCst) && mode != "reset" {
        let _ = window.hide();
    } else if mode == "restore" || mode == "reset" {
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
fn floating_icon_returns_to_the_same_pixel_even_after_clamping() {
    let work = [0, 0, 1920, 1080];
    let p = Placement {
        center_x: 85,
        y: 960,
        edges: [false; 4],
    };
    assert_eq!(p.resize(work, 435, 360), (0, 720));
    assert_eq!(p.resize(work, 45, 45), (63, 960));
    let corner = Placement {
        edges: [false, true, true, false],
        ..p
    };
    assert_eq!(corner.resize(work, 435, 360), (1485, 720));
    assert_eq!(corner.resize(work, 45, 45), (1875, 1035));
}
#[test]
fn negative_display() {
    assert_eq!(axis(-1900, -1920, -200, 32), -1920);
    assert_eq!(axis(-219, -1920, -200, 32), -200);
    assert_eq!(axis(-500, -1920, -200, 32), -500);
}
