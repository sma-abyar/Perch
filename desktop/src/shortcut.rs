//! Configurable global shortcut: shows Perch and opens the oldest pending
//! request (or the overview when the queue is empty). Registration conflicts
//! are reported and the hotkey is released on quit.
use std::{
    fs,
    path::PathBuf,
    sync::{
        mpsc::{channel, Sender},
        Arc, Mutex,
    },
    thread,
};
use tauri::{AppHandle, Manager};
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::{LPARAM, WPARAM},
        System::Threading::GetCurrentThreadId,
        UI::{
            Input::KeyboardAndMouse::{RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS},
            WindowsAndMessaging::{
                DispatchMessageW, GetMessageW, MessageBoxW, PostQuitMessage, PostThreadMessageW,
                TranslateMessage, MB_ICONWARNING, MB_OK, MSG, WM_HOTKEY,
            },
        },
    },
};

// (label, MOD_* flags with MOD_NOREPEAT, virtual-key)
pub const PRESETS: [(&str, u32, u32); 3] = [
    ("Ctrl+Alt+P", 0x4000 | 0x0002 | 0x0001, 0x50),
    ("Ctrl+Shift+Space", 0x4000 | 0x0002 | 0x0004, 0x20),
    ("Alt+Shift+P", 0x4000 | 0x0001 | 0x0004, 0x50),
];
const HOTKEY_ID: i32 = 0xC001;
const WAKE: u32 = 0x0411;

enum Cmd {
    Set(usize),
    Stop,
}

pub struct Shortcut {
    tx: Sender<Cmd>,
    thread_id: Arc<Mutex<u32>>,
    current: Arc<Mutex<usize>>,
}

pub fn load_preset(path: &PathBuf) -> usize {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| s.trim().parse().ok())
        .filter(|i: &usize| *i < PRESETS.len())
        .unwrap_or(0)
}

pub fn save_preset(path: &PathBuf, idx: usize) {
    let _ = fs::write(path, idx.to_string());
}

fn report(text: &str) {
    unsafe {
        MessageBoxW(
            None,
            &HSTRING::from(text),
            &HSTRING::from("Perch shortcut"),
            MB_OK | MB_ICONWARNING,
        );
    }
}

unsafe fn register(idx: usize) -> bool {
    let (_, mods, vk) = PRESETS[idx];
    RegisterHotKey(None, HOTKEY_ID, HOT_KEY_MODIFIERS(mods), vk).is_ok()
}

impl Shortcut {
    pub fn start(app: AppHandle, preset: usize) -> Self {
        let (tx, rx) = channel::<Cmd>();
        let (id_tx, id_rx) = channel::<u32>();
        let current = Arc::new(Mutex::new(preset));
        thread::spawn(move || unsafe {
            let tid = GetCurrentThreadId();
            let _ = id_tx.send(tid);
            let mut active: Option<usize> = None;
            if register(preset) {
                active = Some(preset);
            } else {
                report(&format!(
                    "{} is already in use by another app. Pick another shortcut from the tray menu.",
                    PRESETS[preset].0
                ));
            }
            loop {
                let mut msg: MSG = std::mem::zeroed();
                if GetMessageW(&mut msg, None, 0, 0).0 <= 0 {
                    break;
                }
                if msg.message == WM_HOTKEY {
                    if let Some(s) = app.try_state::<crate::AutostartHidden>() {
                        s.0.store(false, std::sync::atomic::Ordering::SeqCst);
                    }
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.eval("window.__perchHotkey && window.__perchHotkey()");
                    }
                } else if msg.message == WAKE {
                    while let Ok(cmd) = rx.try_recv() {
                        match cmd {
                            Cmd::Set(next) => {
                                let prev = active.take();
                                if prev.is_some() {
                                    let _ = UnregisterHotKey(None, HOTKEY_ID);
                                }
                                if register(next) {
                                    active = Some(next);
                                } else {
                                    report(&format!(
                                        "{} is already in use by another app. Keeping the previous shortcut.",
                                        PRESETS[next].0
                                    ));
                                    if let Some(prev) = prev {
                                        if register(prev) {
                                            active = Some(prev);
                                        }
                                    }
                                }
                            }
                            Cmd::Stop => {
                                if active.is_some() {
                                    let _ = UnregisterHotKey(None, HOTKEY_ID);
                                    active = None;
                                }
                                PostQuitMessage(0);
                            }
                        }
                    }
                } else {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
        let thread_id = Arc::new(Mutex::new(id_rx.recv().unwrap_or(0)));
        Self {
            tx,
            thread_id,
            current,
        }
    }

    fn wake(&self) {
        let tid = *self.thread_id.lock().unwrap();
        if tid != 0 {
            let _ = unsafe { PostThreadMessageW(tid, WAKE, WPARAM(0), LPARAM(0)) };
        }
    }

    pub fn cycle(&self) -> usize {
        let next = {
            let mut cur = self.current.lock().unwrap();
            *cur = (*cur + 1) % PRESETS.len();
            *cur
        };
        let _ = self.tx.send(Cmd::Set(next));
        self.wake();
        next
    }

    pub fn stop(&self) {
        let _ = self.tx.send(Cmd::Stop);
        self.wake();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_are_distinct_and_persist() {
        let mut chords: Vec<(u32, u32)> = PRESETS.iter().map(|(_, m, v)| (*m, *v)).collect();
        chords.sort();
        chords.dedup();
        assert_eq!(chords.len(), PRESETS.len());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shortcut.txt");
        assert_eq!(load_preset(&path), 0);
        save_preset(&path, 2);
        assert_eq!(load_preset(&path), 2);
        fs::write(&path, "garbage").unwrap();
        assert_eq!(load_preset(&path), 0);
        fs::write(&path, "99").unwrap();
        assert_eq!(load_preset(&path), 0);
    }
}
