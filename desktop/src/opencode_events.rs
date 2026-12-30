//! Subscribe through the installed CLI so authentication stays with OpenCode.
//! The event stream is volatile. Use it to invalidate the current snapshot,
//! never to manufacture answers or apply a delta to the wrong session.
use serde_json::Value;
use std::{
    io::{self, BufRead, BufReader, Read},
    os::windows::{
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    process::{Command, Stdio},
    sync::mpsc::{self, SyncSender},
    thread,
    time::Duration,
};

const EVENTS: &[&str] = &[
    "permission.asked",
    "permission.replied",
    "form.created",
    "form.replied",
    "form.cancelled",
    "session.execution.started",
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
    "session.archived",
    "session.deleted",
    "session.status",
    "session.idle",
];

fn route() -> String {
    format!(
        "/api/event?{}",
        EVENTS
            .iter()
            .map(|e| format!("types={e}"))
            .collect::<Vec<_>>()
            .join("&")
    )
}

fn stream(mut reader: impl BufRead, tx: &SyncSender<()>) -> io::Result<()> {
    let mut line = Vec::new();
    let mut data = Vec::new();
    loop {
        line.clear();
        if reader
            .by_ref()
            .take(1_048_577)
            .read_until(b'\n', &mut line)?
            == 0
        {
            return Ok(());
        }
        if line.len() > 1_048_576 || data.len() + line.len() > 1_048_576 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        while matches!(line.last(), Some(b'\r' | b'\n')) {
            line.pop();
        }
        if let Some(payload) = line.strip_prefix(b"data:") {
            data.extend_from_slice(payload);
            data.push(b'\n');
        } else if line.is_empty() && !data.is_empty() {
            let refresh = serde_json::from_slice::<Value>(&data)
                .ok()
                .and_then(|v| {
                    v["type"]
                        .as_str()
                        .map(|s| s == "server.connected" || EVENTS.contains(&s))
                })
                .unwrap_or(true);
            data.clear();
            if refresh && matches!(tx.try_send(()), Err(mpsc::TrySendError::Disconnected(_))) {
                return Ok(());
            }
        }
    }
}

// Don't leave a streaming CLI process behind when Perch quits or crashes.
fn job() -> io::Result<OwnedHandle> {
    use windows_sys::Win32::System::JobObjects::*;
    unsafe {
        let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if h.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(h);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

fn subscribe(tx: &SyncSender<()>) -> io::Result<()> {
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    let job = job()?;
    let mut child = Command::new(crate::feeds::opencode_cli())
        .args(["api", "GET", &route()])
        .creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let result =
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } != 0 {
            stream(BufReader::new(child.stdout.take().unwrap()), tx)
        } else {
            Err(io::Error::last_os_error())
        };
    let _ = child.kill();
    let _ = child.wait();
    result
}

pub(crate) fn watch() -> mpsc::Receiver<()> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut wait = 1;
        loop {
            let start = std::time::Instant::now();
            let _ = subscribe(&tx);
            if start.elapsed() > Duration::from_secs(15) {
                wait = 1;
            }
            if matches!(tx.try_send(()), Err(mpsc::TrySendError::Disconnected(_))) {
                break;
            }
            thread::sleep(Duration::from_secs(wait));
            wait = (wait * 2).min(30);
        }
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires a running local OpenCode service"]
    fn live_subscription() {
        for _ in 0..2 {
            let (tx, rx) = mpsc::sync_channel(1);
            thread::spawn(move || {
                let _ = subscribe(&tx);
            });
            rx.recv_timeout(Duration::from_secs(8))
                .expect("no native stream connection");
        }
    }
    #[test]
    fn reconnect_permissions_forms_and_lifecycle_trigger_authoritative_reads() {
        for name in EVENTS.iter().copied().chain(["server.connected"]) {
            let (tx, rx) = mpsc::sync_channel(1);
            let line = format!(
                ": keepalive\r\n\r\ndata: {{\"type\":\"{name}\",\r\ndata: \"data\":{{}}}}\r\n\r\n"
            );
            stream(line.as_bytes(), &tx).unwrap();
            assert!(rx.try_recv().is_ok(), "{name}");
        }
    }
    #[test]
    fn skips_tokens_coalesces_bursts_and_resyncs_after_invalid_frames() {
        let (tx, rx) = mpsc::sync_channel(1);
        stream(
            b"data: {\"type\":\"session.text.delta\"}\n\n: ping\n\n".as_slice(),
            &tx,
        )
        .unwrap();
        assert!(rx.try_recv().is_err());
        stream(b"data: bad\n\ndata: bad\n\n".as_slice(), &tx).unwrap();
        assert!(rx.try_recv().is_ok());
        assert!(rx.try_recv().is_err());
        assert!(stream(vec![b'a'; 1_048_577].as_slice(), &tx).is_err());
    }
}
