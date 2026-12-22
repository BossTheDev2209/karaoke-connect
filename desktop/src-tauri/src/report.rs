//! `/log`: what "Copy log" in the site's settings cannot see itself. Read-only; the site strips names and addresses.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const TAIL_LINES: usize = 60;
const TAIL_BYTES: usize = 12_000;

pub struct Report { pub mpv: PathBuf, pub ytdlp: PathBuf, pub log: PathBuf }

impl Report {
    pub async fn read(&self, app_version: String) -> Value {
        let (mpv, ytdlp) = tokio::join!(version(&self.mpv), version(&self.ytdlp));
        json!({
            "version": app_version,
            "mpv": { "found": self.mpv.is_file(), "version": mpv },
            "ytdlp": { "found": self.ytdlp.is_file(), "version": ytdlp },
            "log": tail(&std::fs::read(&self.log).unwrap_or_default()),
        })
    }
}

/// The first line of `<exe> --version`, or why it could not be had.
async fn version(exe: &Path) -> String {
    let mut c = tokio::process::Command::new(exe);
    c.arg("--version").stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    match tokio::time::timeout(Duration::from_secs(3), c.output()).await {
        Ok(Ok(o)) if o.status.success() => String::from_utf8_lossy(&o.stdout).lines().next().unwrap_or("").to_string(),
        Ok(Ok(o)) => format!("failed: {}", o.status),
        Ok(Err(e)) => format!("cannot start: {e}"),
        Err(_) => "no answer".into(),
    }
}

/// The last lines of the log, capped. A line the byte cap would cut is left out, so no half path or address shows.
fn tail(bytes: &[u8]) -> String {
    let mut from = bytes.len().saturating_sub(TAIL_BYTES);
    if from > 0 {
        from = bytes[from - 1..].iter().position(|b| *b == b'\n').map_or(bytes.len(), |i| from + i);
    }
    let text = String::from_utf8_lossy(&bytes[from..]);
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_is_capped_in_lines_and_bytes_and_keeps_whole_lines() {
        let many: String = (0..100).map(|i| format!("{i}\n")).collect();
        assert!(tail(many.as_bytes()).starts_with("40\n") && tail(many.as_bytes()).ends_with("\n99"));
        let long = format!("{}\nlast\n", "x".repeat(TAIL_BYTES));
        assert_eq!(tail(long.as_bytes()), "last");
        assert_eq!(tail(b""), "");
    }
}
