//! The song on this PC's Discord profile (Rich Presence), over the pipe the Discord app listens on.
use serde_json::{json, Value};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

/// Public id of the Discord application; its name is what the profile shows. Empty: the feature is not offered.
const APP_ID: &str = "1585397226379681864";
/// Discord takes 5 updates in 20 s and drops the rest.
const PACE: Duration = Duration::from_secs(4);
/// How often to look for Discord while there is a song to show.
const RETRY: Duration = Duration::from_secs(15);
const ANSWER: Duration = Duration::from_secs(5);
const HANDSHAKE: u32 = 0;
const FRAME: u32 = 1;
const CLOSE: u32 = 2;

pub fn offered() -> bool { !APP_ID.is_empty() }

/// Discord wants 2 to 128 characters.
fn text(s: &str) -> Option<String> {
    let s: String = s.trim().chars().take(128).collect();
    (s.chars().count() >= 2).then_some(s)
}

/// The activity for a `/discord` body: `{ "song": null }`, or the song with its times while it plays.
fn activity(body: &Value) -> Result<Value, String> {
    let song = &body["song"];
    if song.is_null() { return Ok(Value::Null); }
    let id = song["videoId"].as_str().filter(|id| crate::mpv::valid_video_id(id)).ok_or("invalid YouTube video id")?;
    let title = song["title"].as_str().and_then(text).ok_or("title must be text")?;
    let mut a = json!({
        "type": 2, // "Listening to"
        "details": title,
        "assets": { "large_image": format!("https://i.ytimg.com/vi/{id}/mqdefault.jpg"), "large_text": title },
    });
    if let Some(artist) = song["artist"].as_str().and_then(text) { a["state"] = json!(artist); }
    if let (Some(start), Some(end)) = (song["start"].as_u64(), song["end"].as_u64()) {
        if end > start { a["timestamps"] = json!({ "start": start, "end": end }); }
    }
    Ok(a)
}

async fn write(io: &mut (impl AsyncWrite + Unpin), op: u32, body: &Value) -> std::io::Result<()> {
    let body = body.to_string();
    let mut frame = Vec::with_capacity(8 + body.len());
    frame.extend(op.to_le_bytes());
    frame.extend((body.len() as u32).to_le_bytes());
    frame.extend(body.as_bytes());
    io.write_all(&frame).await?;
    io.flush().await
}

async fn read(io: &mut (impl AsyncRead + Unpin)) -> std::io::Result<(u32, Value)> {
    let (op, len) = (io.read_u32_le().await?, io.read_u32_le().await?);
    if len > 1 << 20 { return Err(std::io::Error::other("oversized frame")); }
    let mut body = vec![0; len as usize];
    io.read_exact(&mut body).await?;
    Ok((op, serde_json::from_slice(&body).unwrap_or_default()))
}

/// Sends one frame and takes Discord's answer to it. An error means the pipe is of no more use.
async fn ask(io: &mut (impl AsyncRead + AsyncWrite + Unpin), op: u32, body: Value) -> std::io::Result<()> {
    let answer = timeout(ANSWER, async { write(io, op, &body).await?; read(io).await });
    match answer.await.map_err(|_| std::io::Error::other("no answer"))?? {
        (CLOSE, why) => Err(std::io::Error::other(why.to_string())),
        (_, v) => {
            if v["evt"] == "ERROR" { eprintln!("[discord] {}", v["data"]["message"]); } // refused, but still connected
            Ok(())
        }
    }
}

async fn show(io: &mut (impl AsyncRead + AsyncWrite + Unpin), activity: &Value, n: u64) -> std::io::Result<()> {
    ask(io, FRAME, json!({ "cmd": "SET_ACTIVITY", "nonce": n.to_string(), "args": { "pid": std::process::id(), "activity": activity } })).await
}

async fn connect() -> Option<tokio::net::windows::named_pipe::NamedPipeClient> {
    for i in 0..10 {
        let Ok(mut io) = tokio::net::windows::named_pipe::ClientOptions::new().open(format!(r"\\.\pipe\discord-ipc-{i}")) else { continue };
        if ask(&mut io, HANDSHAKE, json!({ "v": 1, "client_id": APP_ID })).await.is_ok() { return Some(io); }
    }
    None
}

pub struct Discord(watch::Sender<Value>);

impl Discord {
    /// Needs a tokio runtime. Discord may start later or restart: the newest song is shown once it is there.
    pub fn start() -> Self {
        let (tx, mut rx) = watch::channel(Value::Null);
        tokio::spawn(async move {
            let (mut pipe, mut shown, mut n) = (None, Value::Null, 0);
            loop {
                let want = rx.borrow_and_update().clone();
                if want != shown {
                    if pipe.is_none() { (pipe, shown) = (connect().await, Value::Null); }
                    if let Some(io) = pipe.as_mut() {
                        n += 1;
                        if show(io, &want, n).await.is_ok() { shown = want.clone(); } else { pipe = None; }
                        sleep(PACE).await;
                    }
                }
                if pipe.is_none() && !want.is_null() {
                    let _ = timeout(RETRY, rx.changed()).await;
                    shown = Value::Null;
                } else if rx.changed().await.is_err() { return; }
            }
        });
        Self(tx)
    }

    pub fn handle(&self, body: &Value) -> Result<Value, String> {
        if !offered() { return Err("Discord is not set up in this app".into()); }
        self.0.send_replace(activity(body)?);
        Ok(json!({ "ok": true }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_the_activity() {
        let song = |v: Value| activity(&json!({ "song": v }));
        assert_eq!(song(Value::Null).unwrap(), Value::Null);
        let a = song(json!({ "videoId": "dQw4w9WgXcQ", "title": " เพลง ", "artist": "x", "start": 1000, "end": 5000 })).unwrap();
        assert_eq!(a["details"], "เพลง");
        assert_eq!(a["assets"]["large_image"], "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
        assert_eq!(a["timestamps"], json!({ "start": 1000, "end": 5000 }));
        assert!(a.get("state").is_none(), "one character is refused by Discord");
        let paused = song(json!({ "videoId": "dQw4w9WgXcQ", "title": "ก".repeat(300), "artist": "Bodyslam" })).unwrap();
        assert!(paused.get("timestamps").is_none() && paused["state"] == "Bodyslam");
        assert_eq!(paused["details"].as_str().unwrap().chars().count(), 128);
        assert!(song(json!({ "videoId": "../../etc", "title": "ab" })).is_err());
        assert!(song(json!({ "videoId": "dQw4w9WgXcQ" })).is_err());
    }

    /// Shows a song on the real profile for a moment. Discord must be running: cargo test real_discord -- --ignored
    #[tokio::test]
    #[ignore]
    async fn real_discord_accepts_a_song() {
        let mut io = connect().await.expect("no Discord app answered");
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
        let a = activity(&json!({ "song": { "videoId": "ZRtdQ81jPUQ", "title": "YOASOBI「アイドル」 Official Music Video", "artist": "YOASOBI", "start": now - 30_000, "end": now + 196_000 } })).unwrap();
        write(&mut io, FRAME, &json!({ "cmd": "SET_ACTIVITY", "nonce": "1", "args": { "pid": std::process::id(), "activity": a } })).await.unwrap();
        let (_, v) = timeout(ANSWER, read(&mut io)).await.unwrap().unwrap();
        println!("{v}");
        assert!(v["evt"].is_null() && v["data"]["details"] == a["details"], "{v}");
        sleep(PACE).await;
        show(&mut io, &Value::Null, 2).await.unwrap();
    }

    #[tokio::test]
    async fn frames_a_command_and_notices_a_close() {
        let (mut app, mut discord) = tokio::io::duplex(4096);
        let server = tokio::spawn(async move {
            let got = read(&mut discord).await.unwrap();
            write(&mut discord, FRAME, &json!({ "evt": null })).await.unwrap();
            read(&mut discord).await.unwrap();
            write(&mut discord, CLOSE, &json!({ "code": 4000 })).await.unwrap();
            got
        });
        show(&mut app, &json!({ "details": "ab" }), 7).await.unwrap();
        assert!(show(&mut app, &Value::Null, 8).await.is_err());
        let (op, v) = server.await.unwrap();
        assert!(op == FRAME && v["cmd"] == "SET_ACTIVITY" && v["nonce"] == "7" && v["args"]["activity"]["details"] == "ab");
    }
}
