//! Direct clip address for the stage: yt-dlp resolves one H.264 video stream, mpv plays the sound.
//! Addresses expire and are tied to this PC: they live in memory only and never reach a log or an error.
use crate::mpv::valid_video_id;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;
use tokio::time::timeout;
use url::Url;

type Key = (String, u32);
type Resolved = Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>;
type Resolve = Box<dyn Fn(Key) -> Resolved + Send + Sync>;

const TTL: Duration = Duration::from_secs(4 * 3600); // googlevideo addresses last hours; a stale one costs one lookup
const RESOLVE_TIMEOUT: Duration = Duration::from_secs(30);

pub struct Clips {
    resolve: Resolve,
    cache: Mutex<HashMap<Key, (Instant, Value)>>,
    /// One lock per clip: a second request waits here, then reads the cache, so yt-dlp runs once.
    /// shortcut: gates are never removed, one small Arc per clip asked for this run; drop them when that matters.
    gates: Mutex<HashMap<Key, Arc<Mutex<()>>>>,
}

impl Clips {
    pub fn new(ytdlp: PathBuf) -> Self {
        let resolve: Resolve = Box::new(move |(id, h): Key| -> Resolved {
            let ytdlp = ytdlp.clone();
            Box::pin(async move { run_ytdlp(&ytdlp, &id, h).await })
        });
        Self::with_resolve(resolve)
    }

    fn with_resolve(resolve: Resolve) -> Self {
        Self { resolve, cache: Mutex::new(HashMap::new()), gates: Mutex::new(HashMap::new()) }
    }

    pub async fn handle(&self, body: &Value) -> Result<Value, String> {
        self.serve(body, Instant::now()).await
    }

    async fn serve(&self, body: &Value, now: Instant) -> Result<Value, String> {
        let (key, fresh) = parse_request(body)?;
        let gate = self.gates.lock().await.entry(key.clone()).or_insert_with(|| Arc::new(Mutex::new(()))).clone();
        let _turn = gate.lock().await;
        if !fresh {
            let hit = {
                let mut cache = self.cache.lock().await;
                fresh_entry(&mut cache, &key, now)
            };
            if let Some(reply) = hit {
                return Ok(reply);
            }
        }
        let reply = (self.resolve)(key.clone()).await?;
        self.cache.lock().await.insert(key, (now, reply.clone()));
        Ok(reply)
    }
}

/// H.264 first (every WebView2 decodes it in hardware), video only: mpv plays the sound.
fn format_selector(h: u32) -> String {
    format!("bv*[vcodec^=avc1][protocol=https][height<={h}]/bv*[protocol=https][height<={h}]/b[protocol=https][height<={h}]")
}

/// The clip and the height cap, or the reason the request is refused. Nothing is spawned for a refused one.
fn parse_request(body: &Value) -> Result<(Key, bool), String> {
    let id = body.get("videoId").and_then(Value::as_str).ok_or("videoId must be a string")?;
    if !valid_video_id(id) {
        return Err("invalid YouTube video id".into());
    }
    let h = match body.get("maxHeight") {
        None => 1080,
        Some(v) => v.as_u64().filter(|h| (144..=2160).contains(h)).ok_or("maxHeight must be an integer from 144 to 2160")? as u32,
    };
    let fresh = match body.get("fresh") {
        None => false,
        Some(v) => v.as_bool().ok_or("fresh must be true or false")?,
    };
    Ok(((id.to_string(), h), fresh))
}

/// A reply younger than TTL, or None. An older one is dropped, so the caller resolves again.
fn fresh_entry(cache: &mut HashMap<Key, (Instant, Value)>, key: &Key, now: Instant) -> Option<Value> {
    let (at, reply) = cache.get(key)?;
    if now.saturating_duration_since(*at) < TTL {
        return Some(reply.clone());
    }
    cache.remove(key);
    None
}

/// Only an https address on googlevideo.com, with no user or password. The refusal never repeats the address.
fn check_address(raw: &str) -> Result<(), String> {
    let refused = || "yt-dlp returned an address this app refuses".to_string();
    let u = Url::parse(raw).map_err(|_| refused())?;
    let host = u.host_str().unwrap_or("");
    let ok = u.scheme() == "https"
        && (host == "googlevideo.com" || host.ends_with(".googlevideo.com"))
        && u.username().is_empty()
        && u.password().is_none();
    if ok { Ok(()) } else { Err(refused()) }
}

/// yt-dlp prints "<width> <height> <available_at>" and then the address(es). We keep the first address.
pub fn parse(out: &str) -> Result<Value, String> {
    let mut lines = out.lines().map(str::trim).filter(|l| !l.is_empty());
    let size = lines.next().unwrap_or("");
    let (w, h) = size
        .split_once(' ')
        .map(|(w, rest)| (w, rest.split(' ').next().unwrap_or("")))
        .and_then(|(w, h)| Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?)))
        .ok_or("yt-dlp did not print the clip size")?;
    let url = lines.next().ok_or("yt-dlp did not print an address")?;
    check_address(url)?;
    Ok(json!({ "url": url, "width": w, "height": h }))
}

async fn run_ytdlp(ytdlp: &Path, id: &str, h: u32) -> Result<Value, String> {
    let sel = format_selector(h);
    let watch = format!("https://www.youtube.com/watch?v={id}");
    let mut cmd = tokio::process::Command::new(ytdlp);
    cmd.args(["--no-playlist", "--no-warnings", "-f"])
        .arg(&sel)
        .args(["--print", "%(width)s %(height)s %(available_at)s", "--print", "urls", "--"])
        .arg(&watch)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true); // a timed-out lookup must not leave yt-dlp running
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let child = cmd.spawn().map_err(|e| format!("yt-dlp not available: {e}"))?;
    let out = timeout(RESOLVE_TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| "yt-dlp timed out".to_string())?
        .map_err(|e| format!("yt-dlp failed: {e}"))?;
    if !out.status.success() {
        return Err("yt-dlp could not find this clip".into());
    }
    let out = String::from_utf8_lossy(&out.stdout);
    let reply = parse(&out)?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    tokio::time::sleep(until_available(&out, now)).await;
    Ok(reply)
}

/// YouTube answers 403 for the first seconds of a new address and yt-dlp says when that ends ("NA" when it does not apply).
fn until_available(out: &str, now: u64) -> Duration {
    let at = out.split_whitespace().nth(2).and_then(|t| t.parse::<u64>().ok()).unwrap_or(0);
    Duration::from_secs(at.saturating_sub(now).min(20))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_address_is_held_back_until_youtube_serves_it() {
        assert_eq!(until_available("1920 1080 1004\nhttps://x", 1000), Duration::from_secs(4));
        for out in ["1920 1080 990\nhttps://x", "1920 1080 NA\nhttps://x", ""] { assert_eq!(until_available(out, 1000), Duration::ZERO, "{out}"); }
        assert_eq!(until_available("1920 1080 9999\nhttps://x", 1000), Duration::from_secs(20)); // a wrong clock must not hang it
        assert!(parse("1920 1080 1004\nhttps://r1.googlevideo.com/videoplayback").is_ok());
    }
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use tokio::time::sleep;

    const VID: &str = "dQw4w9WgXcQ";
    const GOOD: &str = "https://rr1---sn-test.googlevideo.com/videoplayback?x=1";

    /// Counts resolver calls; answers after a short pause so two requests can overlap.
    fn fake(calls: Arc<AtomicUsize>) -> Clips {
        Clips::with_resolve(Box::new(move |(_, h): Key| -> Resolved {
            calls.fetch_add(1, SeqCst);
            Box::pin(async move {
                sleep(Duration::from_millis(20)).await;
                Ok(json!({ "url": GOOD, "width": 1920, "height": h }))
            })
        }))
    }

    #[test]
    fn selector_is_h264_video_only_with_the_height_cap() {
        assert_eq!(
            format_selector(1080),
            "bv*[vcodec^=avc1][protocol=https][height<=1080]/bv*[protocol=https][height<=1080]/b[protocol=https][height<=1080]"
        );
        assert_eq!(
            format_selector(144),
            "bv*[vcodec^=avc1][protocol=https][height<=144]/bv*[protocol=https][height<=144]/b[protocol=https][height<=144]"
        );
    }

    #[test]
    fn parse_reads_the_size_and_the_first_address() {
        let out = format!("1920 1080\n{GOOD}\n");
        assert_eq!(parse(&out).unwrap(), json!({ "url": GOOD, "width": 1920, "height": 1080 }));
        let two = format!("1280 720\n{GOOD}\nhttps://rr2---sn-test.googlevideo.com/videoplayback?x=2\n");
        assert_eq!(parse(&two).unwrap()["url"], GOOD);
    }

    #[test]
    fn parse_refuses_anything_but_an_https_googlevideo_address() {
        let bad = [
            "http://rr1---sn-test.googlevideo.com/videoplayback?x=1",
            "ftp://rr1---sn-test.googlevideo.com/videoplayback?x=1",
            "https://evilgooglevideo.com/videoplayback?x=1",
            "https://googlevideo.com.evil.com/videoplayback?x=1",
            "https://user:pw@rr1---sn-test.googlevideo.com/videoplayback?x=1",
            "https://user@rr1---sn-test.googlevideo.com/videoplayback?x=1",
        ];
        for url in bad {
            let err = parse(&format!("1920 1080\n{url}\n")).unwrap_err();
            assert!(!err.contains(url) && !err.contains("videoplayback") && !err.contains("pw@"), "{err}");
        }
        assert!(parse("1920 1080\n").is_err()); // no address line
        assert!(parse(&format!("{GOOD}\n")).is_err()); // no size line
        assert!(parse(&format!("NA NA\n{GOOD}\n")).is_err()); // yt-dlp prints NA for a field it does not know
        assert!(parse(&format!("1920x1080\n{GOOD}\n")).is_err());
        assert!(parse("").is_err());
    }

    #[tokio::test]
    async fn handle_refuses_bad_requests_before_resolving() {
        let calls = Arc::new(AtomicUsize::new(0));
        let clips = fake(calls.clone());
        let bad = [
            json!({}),
            json!({ "videoId": 42 }),
            json!({ "videoId": "short" }),
            json!({ "videoId": "dQw4w9WgXcQ extra" }),
            json!({ "videoId": VID, "maxHeight": 143 }),
            json!({ "videoId": VID, "maxHeight": 2161 }),
            json!({ "videoId": VID, "maxHeight": 1080.5 }),
            json!({ "videoId": VID, "maxHeight": "1080" }),
            json!({ "videoId": VID, "fresh": "yes" }),
        ];
        for body in bad {
            assert!(clips.handle(&body).await.is_err(), "{body}");
        }
        assert_eq!(calls.load(SeqCst), 0);
    }

    #[tokio::test]
    async fn default_height_is_1080_and_a_repeat_is_served_from_the_cache() {
        let calls = Arc::new(AtomicUsize::new(0));
        let clips = fake(calls.clone());
        let body = json!({ "videoId": VID });
        let first = clips.handle(&body).await.unwrap();
        assert_eq!(first, json!({ "url": GOOD, "width": 1920, "height": 1080 }));
        assert_eq!(clips.handle(&body).await.unwrap(), first);
        assert_eq!(calls.load(SeqCst), 1);
    }

    #[tokio::test]
    async fn fresh_skips_the_cache_and_resolves_again() {
        let calls = Arc::new(AtomicUsize::new(0));
        let clips = fake(calls.clone());
        clips.handle(&json!({ "videoId": VID })).await.unwrap();
        clips.handle(&json!({ "videoId": VID, "fresh": true })).await.unwrap();
        assert_eq!(calls.load(SeqCst), 2);
    }

    #[tokio::test]
    async fn an_entry_older_than_four_hours_is_resolved_again() {
        let calls = Arc::new(AtomicUsize::new(0));
        let clips = fake(calls.clone());
        let body = json!({ "videoId": VID });
        let t0 = Instant::now();
        clips.serve(&body, t0).await.unwrap();
        clips.serve(&body, t0 + TTL - Duration::from_secs(1)).await.unwrap();
        assert_eq!(calls.load(SeqCst), 1); // just under four hours: still served from the cache
        clips.serve(&body, t0 + TTL + Duration::from_secs(1)).await.unwrap();
        assert_eq!(calls.load(SeqCst), 2); // past four hours: dropped and resolved again
    }

    #[tokio::test]
    async fn two_simultaneous_requests_run_the_resolver_once() {
        let calls = Arc::new(AtomicUsize::new(0));
        let clips = fake(calls.clone());
        let body = json!({ "videoId": VID });
        let (a, b) = tokio::join!(clips.handle(&body), clips.handle(&body));
        assert_eq!(a.unwrap(), b.unwrap());
        assert_eq!(calls.load(SeqCst), 1);
    }

    /// One real lookup, no audio. Run: KC_YTDLP=<absolute path> cargo test real_ytdlp -- --ignored
    #[tokio::test]
    #[ignore]
    async fn real_ytdlp_resolves_one_public_video() {
        let ytdlp = std::env::var("KC_YTDLP").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("yt-dlp.exe"));
        let r = Clips::new(ytdlp).handle(&json!({ "videoId": VID })).await.unwrap();
        let (w, h) = (r["width"].as_u64().unwrap_or(0), r["height"].as_u64().unwrap_or(0));
        assert!(w > 0 && h > 0 && h <= 1080, "size {w}x{h}");
    }
}
