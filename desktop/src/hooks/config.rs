//! Tray-initiated, reversible registration. Leave unrelated hooks intact.
use serde_json::{json, Value};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};

fn path(provider: &str) -> Option<PathBuf> {
    let (key, default, file) = match provider {
        "codex" => ("CODEX_HOME", ".codex", "hooks.json"),
        "claude" => ("CLAUDE_CONFIG_DIR", ".claude", "settings.json"),
        _ => return None,
    };
    let root = env::var_os(key)
        .map(PathBuf::from)
        .or_else(|| Some(PathBuf::from(env::var_os("USERPROFILE")?).join(default)))?;
    root.is_absolute().then(|| root.join(file))
}

fn definitions(provider: &str) -> Vec<(&'static str, &'static str)> {
    let tools = if provider == "codex" {
        "^(request_user_input|request_user_input_async|request_permissions)$"
    } else {
        "^(AskUserQuestion|ExitPlanMode)$"
    };
    let mut events = vec![
        ("UserPromptSubmit", ""),
        ("PreToolUse", tools),
        ("PermissionRequest", ""),
        ("PostToolUse", tools),
        ("Stop", ""),
        ("SessionEnd", ""),
    ];
    if provider == "claude" {
        events.extend([
            ("PostToolUseFailure", tools),
            ("Notification", "permission_prompt"),
            ("StopFailure", ""),
            ("Elicitation", ""),
            ("ElicitationResult", ""),
        ]);
    } else {
        // Claude Code 2.1.276 rejects Interrupt. Its transcript carries
        // explicit interruption records, which are still consumed by feeds.
        events.push(("Interrupt", ""));
    }
    events
}

pub(super) fn command(provider: &str, exe: &Path) -> Result<String, String> {
    let path = exe
        .to_str()
        .filter(|p| !p.contains(['"', '%', '!', '^', '$', '\x60', '\n', '\r']))
        .ok_or("Move Perch to a path without shell metacharacters first.")?;
    // Codex may use PowerShell or cmd as the outer shell. Use an unquoted
    // program token and let cmd's CALL parse the quoted absolute path.
    Ok(if provider == "codex" {
        format!(r#"cmd.exe /d /c call "{path}" --perch-hook codex"#)
    } else {
        format!(
            "'{}' --perch-hook claude",
            path.replace('\\', "/").replace('\'', "'\\''")
        )
    })
}

pub(super) fn update(path: &Path, provider: &str, exe: &Path, install: bool) -> Result<(), String> {
    let original = match fs::read(path) {
        Ok(bytes) => Some(bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err("Cannot read hook settings.".into()),
    };
    let invalid = "Unsupported settings format. No changes made.";
    let mut doc = match &original {
        Some(bytes) => {
            serde_json::from_slice(bytes.strip_prefix(&[239, 187, 191]).unwrap_or(bytes))
                .map_err(|_| invalid)?
        }
        None => json!({}),
    };
    let before = doc.clone();
    let root = doc.as_object_mut().ok_or(invalid)?;
    if !install && !root.contains_key("hooks") {
        return Ok(());
    }
    let hooks = root
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or(invalid)?;
    let suffix = format!(" --perch-hook {provider}");
    for (name, matcher) in definitions(provider) {
        if !install && !hooks.contains_key(name) {
            continue;
        }
        let list = hooks
            .entry(name)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or(invalid)?;
        for group in list.iter_mut() {
            let handlers = group
                .get_mut("hooks")
                .and_then(Value::as_array_mut)
                .ok_or(invalid)?;
            handlers.retain(|h| !h["command"].as_str().is_some_and(|c| c.ends_with(&suffix)));
        }
        list.retain(|g| g["hooks"].as_array().is_none_or(|a| !a.is_empty()));
        if install {
            let mut group =
                json!({"hooks":[{"type":"command","command":command(provider,exe)?,"timeout":3}]});
            if !matcher.is_empty() {
                group["matcher"] = json!(matcher);
            }
            list.push(group);
        }
        if list.is_empty() {
            hooks.remove(name);
        }
    }
    if hooks.is_empty() {
        root.remove("hooks");
    }
    if doc == before {
        return Ok(());
    }
    let dir = path.parent().ok_or(invalid)?;
    let failed = "Cannot write settings. Check the folder permissions.";
    fs::create_dir_all(dir).map_err(|_| failed)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| failed)?;
    serde_json::to_writer_pretty(&mut tmp, &doc).map_err(|_| failed)?;
    tmp.write_all(b"\n").map_err(|_| failed)?;
    tmp.as_file().sync_all().map_err(|_| failed)?;
    if let Some(bytes) = original {
        if fs::read(path).ok() != Some(bytes) {
            return Err("Settings changed. Try again.".into());
        }
        tmp.persist(path).map_err(|_| failed)?;
    } else {
        tmp.persist_noclobber(path).map_err(|_| failed)?;
    }
    Ok(())
}

pub(crate) fn is_installed(provider: &str) -> bool {
    let Some(p) = path(provider) else {
        return false;
    };
    fs::read_to_string(p)
        .map(|s| s.contains(&format!("--perch-hook {provider}")))
        .unwrap_or(false)
}

pub(crate) fn configure(provider: &str, install: bool) {
    use windows::{
        core::HSTRING,
        Win32::UI::WindowsAndMessaging::{MessageBoxW, IDYES, MB_OK, MB_YESNO},
    };
    let Some(path) = path(provider) else { return };
    let Ok(exe) = env::current_exe() else { return };
    let title = HSTRING::from("Perch · Event hooks");
    let action = if install {
        "Install or update"
    } else {
        "Remove"
    };
    let msg=format!("{action} Perch observation hooks in {}?\n\nHooks never approve or deny requests. Keep Perch at its current path while enabled.",path.display());
    if unsafe { MessageBoxW(None, &HSTRING::from(msg), &title, MB_YESNO) } != IDYES {
        return;
    }
    let result = match update(&path, provider, &exe, install) {
        Err(e) => e,
        Ok(()) if install && provider == "codex" => {
            "Open /hooks in Codex to review and trust the Perch commands. Start a new session."
                .into()
        }
        Ok(()) => "Settings updated. Start a new session to pick up the changes.".into(),
    };
    unsafe {
        MessageBoxW(None, &HSTRING::from(result), &title, MB_OK);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registration_is_idempotent_reversible_and_preserves_other_handlers() {
        for provider in ["claude", "codex"] {
            let dir = tempfile::tempdir().unwrap();
            let p = dir.path().join("settings.json");
            let exe = Path::new(r"C:\Some Folder\Perch.exe");
            let original = json!({"custom":17,"hooks":{"Stop":[{"hooks":[{"type":"command","command":"existing"}]}]}});
            fs::write(&p, original.to_string()).unwrap();
            update(&p, provider, exe, true).unwrap();
            let first = fs::read(&p).unwrap();
            update(&p, provider, exe, true).unwrap();
            assert_eq!(fs::read(&p).unwrap(), first);
            let doc: Value = serde_json::from_slice(&first).unwrap();
            assert_eq!(doc["hooks"]["Stop"].as_array().unwrap().len(), 2);
            assert!(doc["hooks"]["PermissionRequest"][0]["hooks"][0]["command"]
                .as_str()
                .unwrap()
                .ends_with(provider));
            update(&p, provider, exe, false).unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&fs::read(&p).unwrap()).unwrap(),
                original
            );
            fs::write(&p, "malformed").unwrap();
            assert!(update(&p, provider, exe, true).is_err());
            assert_eq!(fs::read_to_string(&p).unwrap(), "malformed");
        }
    }
}
