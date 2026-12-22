//! One yt-dlp lookup per song, shared by the stage's picture, mpv's sound and the vocal decode.
//! Lookups are few on purpose: YouTube refuses a PC that asks a lot, so they are cached, shared, run one at a time (the
//! song being played may take a second slot), and after a refusal the background ones wait.
//! Addresses expire and are tied to this PC: they live in memory only and never reach a log or an error.
use crate::mpv::valid_video_id;
use crate::youtube::Youtube;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{Mutex, Notify};
use tokio::time::{sleep_until, timeout, Instant};
use url::Url;

type Key = (String, u32);
/// The outcome, and whether YouTube said the cookies it was given are no longer good.
type Resolved = Pin<Box<dyn Future<Output = (Result<Found, Problem>, bool)> + Send>>;
type Resolve = Box<dyn Fn(Key, Option<PathBuf>) -> Resolved + Send + Sync>;
pub type Log = Box<dyn Fn(&str) + Send + Sync>;

const RESOLVE_TIMEOUT: Duration = Duration::from_secs(30);
const HEIGHT: u32 = 1080;

/// What one lookup gave: the stage's picture and the address of the sound. Either may be missing.
#[derive(Clone, Default, Debug, PartialEq)]
pub struct Found { clip: Option<Value>, audio: Option<String> }

/// Why a lookup did not give anything.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Problem { Limited, Network, Slow, Other, Final(&'static str) }

impl Problem {
    fn why(self) -> &'static str {
        match self {
            Problem::Limited => "YouTube is limiting requests from this PC.",
            Problem::Network => "Could not reach YouTube.",
            Problem::Slow => "YouTube took too long to answer.",
            Problem::Other => "Could not load the song.",
            Problem::Final(why) => why,
        }
    }
}

/// A sentence for people and when the song is worth trying again; None means not by itself.
#[derive(Clone, Debug)]
pub struct Failure { why: String, pub retry: Option<Instant> }

impl Failure {
    pub fn fixed(why: impl Into<String>) -> Self { Self { why: why.into(), retry: None } }

    pub fn text(&self) -> String {
        match self.retry {
            None => self.why.clone(),
            Some(t) => {
                let min = t.saturating_duration_since(Instant::now()).as_secs_f64() / 60.0;
                format!("{} Trying again in {} min.", self.why, min.ceil().max(1.0))
            }
        }
    }
}

/// How long things last. Short in tests.
#[derive(Clone, Copy)]
struct Waits {
    /// A cached address. googlevideo addresses last hours; a stale one costs one lookup.
    ttl: Duration,
    /// Background lookups stop this long after a bot check, doubling each time up to 15 times it (2, 4, 8, 16, 30 min):
    /// refusals come and go, so the first wait is short enough for a party, and the cap still recovers the same evening.
    pause: Duration,
    /// A song that failed for a passing reason is tried again after this, doubling up to 30 times it.
    retry: Duration,
    /// The song the user starts may ask again this long after its last failure: one start asks once, though the
    /// picture, the sound and the decode all want it.
    user: Duration,
    /// A held back background request waits this long to turn out to be the song being played.
    grace: Duration,
}

const WAITS: Waits = Waits {
    ttl: Duration::from_secs(4 * 3600), pause: Duration::from_secs(120), retry: Duration::from_secs(60),
    user: Duration::from_secs(30), grace: Duration::from_millis(1500),
};

fn doubled(base: Duration, times: u32, cap: u32) -> Duration { base * (1u32 << times.saturating_sub(1).min(8)).min(cap) }

struct Miss { failure: Failure, asked: Instant, count: u32 }

#[derive(Default)]
struct State {
    cache: HashMap<Key, (Instant, Found)>,
    failed: HashMap<String, Miss>,
    /// Times mpv could not open an address that a lookup gave.
    broken: HashMap<String, u32>,
    /// The song /play was last asked for, and the first of /vocals' list: see `urgent`.
    playing: Option<String>,
    head: Option<String>,
    running: u8,
    paused: Option<Instant>,
    strikes: u32,
    sign_ins: u64,
}

impl State {
    /// The song being played. While nothing is (it is held until its vocals are gone), the first of the vocal list.
    fn urgent(&self, id: &str) -> bool { self.playing.as_ref().or(self.head.as_ref()).is_some_and(|p| p == id) }
}

pub struct Clips {
    resolve: Resolve,
    log: Log,
    waits: Waits,
    st: StdMutex<State>,
    /// Wakes the requests waiting for a slot.
    changed: Notify,
    /// One lock per song: a second request waits here, then reads the cache, so yt-dlp runs once.
    /// shortcut: gates are never removed, one small Arc per song asked for this run; drop them when that matters.
    gates: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    /// The optional sign-in; None never uses cookies.
    auth: Option<Arc<Youtube>>,
}

/// A running lookup. Dropping it frees the place, also when the request was cancelled.
struct Slot<'a>(&'a Clips);
impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.st.lock().unwrap().running -= 1;
        self.0.changed.notify_waiters();
    }
}

impl Clips {
    pub fn new(ytdlp: PathBuf, log: Log, auth: Option<Arc<Youtube>>) -> Self {
        let resolve: Resolve = Box::new(move |(id, h): Key, cookies: Option<PathBuf>| -> Resolved {
            let ytdlp = ytdlp.clone();
            Box::pin(async move { run_ytdlp(&ytdlp, &id, h, cookies.as_deref()).await })
        });
        Self { auth, ..Self::with_resolve(resolve, log, WAITS) }
    }

    fn with_resolve(resolve: Resolve, log: Log, waits: Waits) -> Self {
        Self { resolve, log, waits, st: Default::default(), changed: Notify::new(), gates: Default::default(), auth: None }
    }

    /// `POST /youtube {action}`: the optional sign-in.
    pub fn youtube(&self, body: &Value) -> Result<Value, String> {
        let auth = self.auth.as_ref().ok_or("sign-in is not available")?;
        match body["action"].as_str() {
            Some("status") => {}
            Some("signIn") => auth.sign_in(),
            Some("signOut") => auth.sign_out(),
            _ => return Err("action must be status, signIn or signOut".into()),
        }
        self.signed_in_now();
        let paused = self.st.lock().unwrap().paused;
        Ok(auth.status(paused.map(|t| t.saturating_duration_since(Instant::now())).filter(|d| !d.is_zero())))
    }

    /// A new sign-in ends the pause and the waits: songs that were refused may be asked at once.
    fn signed_in_now(&self) {
        if !self.auth.as_ref().is_some_and(|a| a.take_fresh()) { return; }
        let mut s = self.st.lock().unwrap();
        (s.strikes, s.paused) = (0, None);
        s.sign_ins += 1;
        s.failed.retain(|_, m| m.failure.retry.is_none());
        drop(s);
        self.changed.notify_waiters();
    }

    /// Successful sign-ins so far: whoever waits on a refused song tries again after one.
    pub fn sign_ins(&self) -> u64 {
        self.signed_in_now();
        self.st.lock().unwrap().sign_ins
    }

    /// One lookup, with the cookies only after a refusal.
    async fn ask(&self, key: &Key) -> Result<Found, Problem> {
        let mut jar = match &self.auth { Some(a) => a.jar().await, None => None };
        let mut result = self.run(key, jar.as_ref()).await;
        if let (Some(auth), None, Err(Problem::Limited)) = (&self.auth, &jar, &result) {
            jar = auth.jar_after_refusal().await;
            if jar.is_some() { result = self.run(key, jar.as_ref()).await; }
        }
        if let (Some(auth), Some(_), Err(Problem::Limited)) = (&self.auth, &jar, &result) { auth.refused(); }
        result
    }

    async fn run(&self, key: &Key, jar: Option<&crate::youtube::Jar>) -> Result<Found, Problem> {
        let (result, expired) = (self.resolve)(key.clone(), jar.map(|j| j.path().to_path_buf())).await;
        if let Some(auth) = self.auth.as_ref().filter(|_| expired) { auth.expired(); }
        result
    }

    /// `POST /video`: the picture's address.
    pub async fn handle(&self, body: &Value) -> Result<Value, String> {
        let ((id, h), fresh) = parse_request(body)?;
        let found = self.look(&id, h, fresh, false).await.map_err(|f| f.text())?;
        found.clip.ok_or_else(|| "This video has no picture the app can play.".into())
    }

    /// The sound's address; None when the song has no sound mpv can open directly.
    pub async fn audio(&self, id: &str) -> Result<Option<String>, Failure> {
        Ok(self.look(id, HEIGHT, false, true).await?.audio)
    }

    pub fn cached_audio(&self, id: &str) -> Option<String> {
        let s = self.st.lock().unwrap();
        s.cache.iter().filter(|(k, (at, _))| k.0 == id && at.elapsed() < self.waits.ttl).find_map(|(_, (_, f))| f.audio.clone())
    }

    /// `/play` asked for `id` (None: stopped). Its lookup goes first, also one already waiting.
    pub fn playing(&self, id: Option<&str>) {
        self.st.lock().unwrap().playing = id.map(String::from);
        self.changed.notify_waiters();
    }

    /// The first song `/vocals` wants.
    pub fn head(&self, id: Option<&str>) {
        self.st.lock().unwrap().head = id.map(String::from);
        self.changed.notify_waiters();
    }

    /// mpv could not open the address: the next request looks again.
    pub fn forget(&self, id: &str) { self.st.lock().unwrap().cache.retain(|k, _| k.0 != id); }

    /// The same for a background decode, which waits longer each time before it asks again.
    pub fn broken(&self, id: &str, why: &str) -> Failure {
        self.forget(id);
        let mut s = self.st.lock().unwrap();
        let n = s.broken.entry(id.to_string()).or_insert(0);
        *n += 1;
        Failure { why: why.into(), retry: Some(Instant::now() + doubled(self.waits.retry, *n, 30)) }
    }

    async fn look(&self, id: &str, h: u32, fresh: bool, sound: bool) -> Result<Found, Failure> {
        let gate = self.gates.lock().await.entry(id.to_string()).or_insert_with(|| Arc::new(Mutex::new(()))).clone();
        let _turn = gate.lock().await;
        self.signed_in_now();
        {
            let s = self.st.lock().unwrap();
            if !fresh {
                // any height has the sound; the picture must be the height asked for
                let hit = s.cache.iter().find(|(k, (at, f))| k.0 == id && at.elapsed() < self.waits.ttl && if sound { f.audio.is_some() } else { k.1 == h });
                if let Some((_, (_, f))) = hit { return Ok(f.clone()); }
            }
            if let Some(m) = s.failed.get(id) {
                let until = m.failure.retry.map(|t| if s.urgent(id) { m.asked + self.waits.user } else { t });
                if until.map_or(true, |t| Instant::now() < t) { return Err(m.failure.clone()); }
            }
        }
        let slot = self.slot(id).await?;
        let result = self.ask(&(id.to_string(), h)).await;
        let failure = self.record((id.to_string(), h), &result);
        drop(slot); // after the pause is set, so the next one in line sees it
        result.map_err(|_| failure.expect("recorded"))
    }

    fn record(&self, key: Key, result: &Result<Found, Problem>) -> Option<Failure> {
        let (mut s, now) = (self.st.lock().unwrap(), Instant::now());
        let problem = match result {
            Ok(found) => {
                (s.strikes, s.paused) = (0, None);
                s.failed.remove(&key.0);
                s.cache.insert(key, (now, found.clone()));
                return None;
            }
            Err(p) => *p,
        };
        let id = key.0;
        let count = s.failed.get(&id).map_or(0, |m| m.count) + 1;
        let retry = match problem {
            Problem::Final(_) => None,
            Problem::Limited => {
                if s.paused.map_or(true, |t| now >= t) { s.strikes += 1; } // a user's ask during the pause does not grow it
                let until = now + doubled(self.waits.pause, s.strikes, 15);
                s.paused = Some(until);
                Some(until)
            }
            Problem::Other => Some(now + doubled(self.waits.retry * 5, count, 6)),
            _ => Some(now + doubled(self.waits.retry, count, 30)),
        };
        let failure = Failure { why: problem.why().into(), retry };
        (self.log)(&format!("lookup | {id} | {}", failure.why));
        s.failed.insert(id, Miss { failure: failure.clone(), asked: now, count });
        Some(failure)
    }

    /// Waits for the turn of this lookup: the song being played may run next to one other, the rest only alone.
    async fn slot(&self, id: &str) -> Result<Slot<'_>, Failure> {
        let grace = Instant::now() + self.waits.grace;
        loop {
            let changed = self.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable(); // before looking, so no wake is missed
            let held = {
                let mut s = self.st.lock().unwrap();
                let urgent = s.urgent(id);
                let paused = s.paused.filter(|t| !urgent && Instant::now() < *t);
                if paused.is_none() && s.running < if urgent { 2 } else { 1 } {
                    s.running += 1;
                    return Ok(Slot(self));
                }
                if let Some(until) = paused.filter(|_| Instant::now() >= grace) {
                    return Err(Failure { why: Problem::Limited.why().into(), retry: Some(until) });
                }
                paused.is_some()
            };
            tokio::select! {
                _ = changed => {}
                _ = sleep_until(grace), if held => {}
            }
        }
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

/// For each chosen format yt-dlp prints "<width> <height> <available_at> <protocol>" and then its address. The one with a
/// size is the picture, the other the sound.
fn parse(out: &str) -> Result<Found, String> {
    let lines: Vec<&str> = out.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let mut found = Found::default();
    let mut refused = None;
    for pair in lines.chunks_exact(2) {
        let (info, url) = (pair[0].split(' ').collect::<Vec<_>>(), pair[1]);
        if let Err(e) = check_address(url) { refused = Some(e); continue; }
        match (info.first().and_then(|w| w.parse::<u32>().ok()), info.get(1).and_then(|h| h.parse::<u32>().ok())) {
            (Some(w), Some(h)) => found.clip = Some(json!({ "url": url, "width": w, "height": h })),
            // fragmented formats need mpv's own yt-dlp hook to be joined
            _ if matches!(info.get(3), Some(&("https" | "http" | "m3u8" | "m3u8_native"))) => found.audio = Some(url.to_string()),
            _ => {}
        }
    }
    if found == Found::default() { return Err(refused.unwrap_or_else(|| "yt-dlp did not print an address".into())); }
    Ok(found)
}

/// What yt-dlp's error says. Anything not recognised is temporary, so no song is given up by mistake.
fn classify(stderr: &str) -> Problem {
    let t = stderr.to_ascii_lowercase();
    let has = |all: &[&str]| all.iter().any(|x| t.contains(x));
    // before "unavailable": YouTube words its rate limit as "video unavailable ... try again later"
    if has(&["not a bot", "http error 429", "too many requests", "rate-limit", "try again later"]) { Problem::Limited }
    else if has(&["private video", "video is private"]) { Problem::Final("This video is private.") }
    else if has(&["confirm your age", "age-restricted", "inappropriate for some users"]) { Problem::Final("This video is age-restricted.") }
    else if has(&["your country", "from your location"]) { Problem::Final("This video is not available in your country.") }
    else if has(&["members-only", "join this channel"]) { Problem::Final("This video is for channel members only.") }
    else if has(&["video unavailable", "has been removed", "no longer available", "account has been terminated"]) { Problem::Final("This video was removed or is unavailable.") }
    else if has(&["timed out"]) { Problem::Slow }
    else if has(&["unable to download", "getaddrinfo", "connection", "network", "ssl:"]) { Problem::Network }
    else { Problem::Other }
}

/// `cookies`: the signed-in person's cookie file, else the lookup is anonymous. Errors are only classified, never logged.
async fn run_ytdlp(ytdlp: &Path, id: &str, h: u32, cookies: Option<&Path>) -> (Result<Found, Problem>, bool) {
    let sel = format!("{},bestaudio", format_selector(h)); // the same sound mpv's own hook picks, so instrumentals line up
    let watch = format!("https://www.youtube.com/watch?v={id}");
    let mut cmd = tokio::process::Command::new(ytdlp);
    match cookies {
        Some(file) => { cmd.arg("--cookies").arg(file); } // warnings stay on: one says the cookies are dead
        None => { cmd.arg("--no-warnings"); }
    }
    cmd.args(["--no-playlist", "-f"])
        .arg(&sel)
        .args(["--print", "%(width)s %(height)s %(available_at)s %(protocol)s", "--print", "urls", "--"])
        .arg(&watch)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true); // a timed-out lookup must not leave yt-dlp running
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let Ok(child) = cmd.spawn() else { return (Err(Problem::Other), false) };
    let pid = child.id();
    let running = child.wait_with_output();
    tokio::pin!(running);
    let out = match timeout(RESOLVE_TIMEOUT, &mut running).await {
        Ok(Ok(out)) => out,
        Ok(Err(_)) => return (Err(Problem::Other), false),
        Err(_) => {
            // yt-dlp.exe is a launcher with a child: both must go before the cookie file is deleted
            if let Some(pid) = pid { kill_tree(pid).await; }
            return (Err(Problem::Slow), false);
        }
    };
    let stderr = String::from_utf8_lossy(&out.stderr);
    let expired = cookies.is_some() && stderr.contains("cookies are no longer valid");
    if !out.status.success() {
        return (Err(classify(&errors(&stderr))), expired);
    }
    let out = String::from_utf8_lossy(&out.stdout);
    let Ok(found) = parse(&out) else { return (Err(Problem::Other), expired) };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    tokio::time::sleep(until_available(&out, now)).await;
    (Ok(found), expired)
}

/// yt-dlp's error lines; warnings talk about things that did not stop it.
fn errors(stderr: &str) -> String { stderr.lines().filter(|l| l.starts_with("ERROR")).collect::<Vec<_>>().join("\n") }

async fn kill_tree(pid: u32) {
    let mut cmd = tokio::process::Command::new("taskkill");
    cmd.args(["/F", "/T", "/PID", &pid.to_string()]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let _ = cmd.status().await;
}

/// YouTube answers 403 for the first seconds of a new address and yt-dlp says when that ends ("NA" when it does not apply).
/// The latest of the printed formats counts.
fn until_available(out: &str, now: u64) -> Duration {
    let at = out.lines().filter_map(|l| l.split_whitespace().nth(2)?.parse::<u64>().ok()).max().unwrap_or(0);
    Duration::from_secs(at.saturating_sub(now).min(20))
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::collections::VecDeque;
    use tokio::sync::Semaphore;
    use tokio::time::sleep;

    const VID: &str = "dQw4w9WgXcQ";
    const B: &str = "bbbbbbbbbbb";
    const C: &str = "ccccccccccc";
    const GOOD: &str = "https://rr1---sn-test.googlevideo.com/videoplayback?x=1";
    pub const SOUND: &str = "https://rr1---sn-test.googlevideo.com/videoplayback?x=audio";

    struct Fake {
        clips: Arc<Clips>,
        /// Lookups started, in order.
        asked: Arc<StdMutex<Vec<Key>>>,
        /// What the next lookups answer; none left is success.
        answers: Arc<StdMutex<VecDeque<Problem>>>,
        /// One permit lets one lookup finish.
        gate: Arc<Semaphore>,
        log: Arc<StdMutex<Vec<String>>>,
    }

    fn found(h: u32) -> Found { Found { clip: Some(json!({ "url": GOOD, "width": 1920, "height": h })), audio: Some(SOUND.into()) } }

    const SHORT: Waits = Waits {
        ttl: Duration::from_secs(60), pause: Duration::from_millis(200), retry: Duration::from_millis(100),
        user: Duration::from_millis(50), grace: Duration::from_millis(20),
    };

    /// `permits`: how many lookups may finish at once without being let go.
    fn fake_with(permits: usize, waits: Waits) -> Fake {
        let asked: Arc<StdMutex<Vec<Key>>> = Default::default();
        let answers: Arc<StdMutex<VecDeque<Problem>>> = Default::default();
        let (gate, log) = (Arc::new(Semaphore::new(permits)), Arc::new(StdMutex::new(Vec::new())));
        let (a, n, g, l) = (asked.clone(), answers.clone(), gate.clone(), log.clone());
        let resolve: Resolve = Box::new(move |key: Key, _| -> Resolved {
            a.lock().unwrap().push(key.clone());
            let (n, g) = (n.clone(), g.clone());
            Box::pin(async move {
                g.acquire().await.unwrap().forget();
                sleep(Duration::from_millis(5)).await;
                let r = n.lock().unwrap().pop_front().map_or(Ok(found(key.1)), Err);
                (r, false)
            })
        });
        let clips = Clips::with_resolve(resolve, Box::new(move |line| l.lock().unwrap().push(line.to_string())), waits);
        Fake { clips: Arc::new(clips), asked, answers, gate, log }
    }
    fn fake() -> Fake { fake_with(100, SHORT) }

    /// For mpv.rs: lookups that wait for a permit; `refused` answers them with a bot check.
    pub fn gated(refused: bool) -> (Arc<Clips>, Arc<Semaphore>) {
        let f = fake_with(0, Waits { user: Duration::from_secs(30), ..SHORT });
        if refused { f.fail(Problem::Limited); }
        (f.clips, f.gate)
    }

    impl Fake {
        fn asked(&self) -> Vec<String> { self.asked.lock().unwrap().iter().map(|k| k.0.clone()).collect() }
        fn fail(&self, p: Problem) { self.answers.lock().unwrap().push_back(p); }
        fn video(&self, id: &'static str) -> tokio::task::JoinHandle<Result<Value, String>> {
            let c = self.clips.clone();
            tokio::spawn(async move { c.handle(&json!({ "videoId": id })).await })
        }
    }
    async fn settle() { sleep(Duration::from_millis(10)).await; }

    #[test]
    fn a_new_address_is_held_back_until_youtube_serves_it() {
        assert_eq!(until_available("1920 1080 1004 https\nhttps://x\nNA NA 1006 https\nhttps://y", 1000), Duration::from_secs(6));
        for out in ["1920 1080 990 https\nhttps://x", "1920 1080 NA https\nhttps://x", ""] { assert_eq!(until_available(out, 1000), Duration::ZERO, "{out}"); }
        assert_eq!(until_available("1920 1080 9999 https\nhttps://x", 1000), Duration::from_secs(20)); // a wrong clock must not hang it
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
    fn parse_tells_the_picture_from_the_sound_and_either_may_be_missing() {
        let video = format!("1920 1080 NA https\n{GOOD}\n");
        let audio = format!("NA NA NA https\n{SOUND}\n");
        assert_eq!(parse(&format!("{video}{audio}")).unwrap(), found(1080));
        assert_eq!(parse(&video).unwrap().audio, None);
        assert_eq!(parse(&audio).unwrap(), Found { clip: None, audio: Some(SOUND.into()) });
        assert!(parse(&format!("NA NA NA http_dash_segments\n{SOUND}\n")).is_err()); // only mpv's hook can join it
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
            for info in ["1920 1080 NA https", "NA NA NA https"] {
                let err = parse(&format!("{info}\n{url}\n")).unwrap_err();
                assert!(!err.contains(url) && !err.contains("videoplayback") && !err.contains("pw@"), "{err}");
            }
        }
        assert!(parse("1920 1080 NA https\n").is_err()); // no address line
        assert!(parse("").is_err());
    }

    #[test]
    fn errors_are_final_or_temporary() {
        let e = |s: &str| classify(&format!("ERROR: [youtube] {VID}: {s}"));
        assert_eq!(e("Sign in to confirm you\u{2019}re not a bot. Use --cookies"), Problem::Limited);
        assert_eq!(e("Video unavailable. This content isn't available, try again later."), Problem::Limited);
        for s in ["Private video. Sign in if you've been granted access", "Video unavailable", "This video has been removed by the uploader",
                  "The uploader has not made this video available in your country", "Sign in to confirm your age. This video may be inappropriate for some users."] {
            assert!(matches!(e(s), Problem::Final(_)), "{s}");
        }
        assert_eq!(e("Unable to download API page: <urlopen error [Errno 11001] getaddrinfo failed>"), Problem::Network);
        assert_eq!(e("Read timed out."), Problem::Slow);
        assert_eq!(e("something new"), Problem::Other);
    }

    #[tokio::test]
    async fn handle_refuses_bad_requests_before_resolving() {
        let f = fake();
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
            assert!(f.clips.handle(&body).await.is_err(), "{body}");
        }
        assert!(f.asked().is_empty());
    }

    #[tokio::test]
    async fn one_lookup_serves_the_picture_and_the_sound_at_once_and_later() {
        let f = fake();
        let body = json!({ "videoId": VID });
        let (v, a) = tokio::join!(f.clips.handle(&body), f.clips.audio(VID));
        assert_eq!(v.unwrap(), json!({ "url": GOOD, "width": 1920, "height": 1080 }));
        assert_eq!(a.unwrap().as_deref(), Some(SOUND));
        f.clips.handle(&body).await.unwrap();
        assert_eq!(f.clips.cached_audio(VID).as_deref(), Some(SOUND));
        assert_eq!(f.asked(), [VID]);
        f.clips.handle(&json!({ "videoId": VID, "fresh": true })).await.unwrap();
        f.clips.handle(&json!({ "videoId": VID, "maxHeight": 720 })).await.unwrap(); // another height is another picture
        assert_eq!(f.asked().len(), 3);
        f.clips.forget(VID);
        assert_eq!(f.clips.cached_audio(VID), None);
    }

    #[tokio::test]
    async fn an_entry_past_its_lifetime_is_resolved_again() {
        let f = fake_with(100, Waits { ttl: Duration::from_millis(30), ..SHORT });
        f.clips.audio(VID).await.unwrap();
        f.clips.audio(VID).await.unwrap();
        assert_eq!(f.asked().len(), 1);
        sleep(Duration::from_millis(40)).await;
        assert_eq!(f.clips.cached_audio(VID), None);
        f.clips.audio(VID).await.unwrap();
        assert_eq!(f.asked().len(), 2);
    }

    #[tokio::test]
    async fn background_lookups_run_one_at_a_time_and_the_played_song_goes_next_to_them() {
        let f = fake_with(0, SHORT);
        let b = f.video(B);
        settle().await;
        let c = f.video(C);
        settle().await;
        let v = f.video(VID); // the picture of the song about to play arrives before /play
        settle().await;
        assert_eq!(f.asked(), [B]);
        f.clips.playing(Some(VID));
        settle().await;
        assert_eq!(f.asked(), [B, VID]); // it does not wait behind the others
        f.gate.add_permits(3);
        for t in [b, c, v] { t.await.unwrap().unwrap(); }
        assert_eq!(f.asked(), [B, VID, C]);
    }

    #[tokio::test]
    async fn after_a_bot_check_background_lookups_wait_while_the_played_song_asks_once() {
        let f = fake();
        f.fail(Problem::Limited);
        f.clips.playing(Some(VID));
        let e = f.clips.audio(VID).await.unwrap_err();
        assert_eq!(e.text(), "YouTube is limiting requests from this PC. Trying again in 1 min.");
        // the picture and the sound of the same start ask nothing more
        assert!(f.clips.handle(&json!({ "videoId": VID })).await.is_err());
        assert!(f.clips.audio(VID).await.is_err());
        // an upcoming song is not asked about
        assert_eq!(f.clips.audio(B).await.unwrap_err().retry, e.retry);
        assert_eq!(f.asked(), [VID]);
        assert_eq!(*f.log.lock().unwrap(), [format!("lookup | {VID} | YouTube is limiting requests from this PC.")]);
        // a song the user starts does ask, and a success ends the pause
        f.clips.playing(Some(C));
        f.clips.audio(C).await.unwrap();
        f.clips.audio(B).await.unwrap();
        assert_eq!(f.asked(), [VID, C, B]);
    }

    #[tokio::test]
    async fn the_pause_grows_and_a_waiting_background_song_is_asked_after_it() {
        let f = fake();
        f.fail(Problem::Limited);
        f.fail(Problem::Limited);
        let first = f.clips.audio(B).await.unwrap_err().retry.unwrap();
        assert!(f.clips.audio(B).await.is_err());
        sleep_until(first + Duration::from_millis(5)).await;
        let second = f.clips.audio(B).await.unwrap_err().retry.unwrap();
        assert!(second - Instant::now() > Duration::from_millis(300), "doubled");
        sleep_until(second + Duration::from_millis(5)).await;
        f.clips.audio(B).await.unwrap();
        assert_eq!(f.asked().len(), 3);
    }

    /// Lookups that record whether they got a cookie file and what it held.
    type Seen = Arc<StdMutex<Vec<Option<String>>>>;
    async fn with_sign_in(answers: &[(Option<Problem>, bool)]) -> (Arc<Clips>, Arc<Youtube>, Seen, Arc<StdMutex<Vec<PathBuf>>>) {
        let (auth, _, _) = crate::youtube::tests::signed_in().await;
        let (seen, paths): (Seen, Arc<StdMutex<Vec<PathBuf>>>) = Default::default();
        let answers = StdMutex::new(answers.iter().copied().collect::<VecDeque<_>>());
        let (s, p) = (seen.clone(), paths.clone());
        let resolve: Resolve = Box::new(move |key: Key, cookies: Option<PathBuf>| -> Resolved {
            s.lock().unwrap().push(cookies.as_ref().map(|c| std::fs::read_to_string(c).unwrap()));
            p.lock().unwrap().extend(cookies);
            let (problem, expired) = answers.lock().unwrap().pop_front().unwrap_or((None, false));
            Box::pin(async move { (problem.map_or(Ok(found(key.1)), Err), expired) })
        });
        let mut clips = Clips::with_resolve(resolve, Box::new(|line| assert!(!line.contains("secret"), "{line}")), SHORT);
        clips.auth = Some(auth.clone());
        (Arc::new(clips), auth, seen, paths)
    }
    fn used(seen: &Seen) -> Vec<bool> { seen.lock().unwrap().iter().map(Option::is_some).collect() }
    const BOT: (Option<Problem>, bool) = (Some(Problem::Limited), false);
    const FINE: (Option<Problem>, bool) = (None, false);

    #[tokio::test]
    async fn cookies_are_used_only_after_a_refusal_and_then_for_the_next_songs() {
        let (clips, _, seen, paths) = with_sign_in(&[FINE, BOT]).await;
        clips.audio(VID).await.unwrap();
        clips.audio(B).await.unwrap(); // refused without, fine with
        clips.audio(C).await.unwrap();
        assert_eq!(used(&seen), [false, false, true, true]);
        assert!(seen.lock().unwrap()[2].as_ref().unwrap().contains("LOGIN_INFO\tsecret-login"));
        assert!(paths.lock().unwrap().iter().all(|p| !p.exists()));
        let reply = clips.youtube(&json!({ "action": "status" })).unwrap();
        assert_eq!(reply, json!({ "signedIn": true, "signingIn": false, "limited": false, "retryInSec": null, "error": null }));
        assert!(clips.youtube(&json!({ "action": "cookies" })).is_err() && clips.youtube(&json!({})).is_err());
    }

    #[tokio::test]
    async fn a_refusal_with_cookies_too_pauses_and_they_are_not_tried_again() {
        let (clips, _, seen, paths) = with_sign_in(&[BOT, BOT, BOT]).await;
        assert!(clips.audio(VID).await.is_err());
        clips.playing(Some(B));
        assert!(clips.audio(B).await.is_err());
        assert_eq!(used(&seen), [false, true, false]);
        let reply = clips.youtube(&json!({ "action": "status" })).unwrap();
        assert!(reply["limited"] == true && reply["retryInSec"].as_u64().unwrap() >= 1);
        assert_eq!(reply["error"], "YouTube refused the signed-in request too.");
        assert!(paths.lock().unwrap().iter().all(|p| !p.exists()));
    }

    #[tokio::test]
    async fn expired_cookies_are_reported_and_dropped() {
        let (clips, _, seen, _) = with_sign_in(&[BOT, (Some(Problem::Limited), true), FINE]).await;
        assert!(clips.audio(VID).await.is_err());
        clips.playing(Some(B));
        clips.audio(B).await.unwrap();
        assert_eq!(used(&seen), [false, true, false]);
        let reply = clips.youtube(&json!({ "action": "status" })).unwrap();
        assert!(reply["signedIn"] == false && reply["error"].as_str().unwrap().contains("expired"), "{reply}");
    }

    #[tokio::test]
    async fn signing_in_lets_refused_songs_ask_at_once() {
        let (auth, _, _) = crate::youtube::tests::fake();
        let f = fake();
        let mut clips = Arc::into_inner(f.clips).unwrap();
        clips.auth = Some(auth.clone());
        f.answers.lock().unwrap().push_back(Problem::Limited);
        assert!(clips.audio(B).await.is_err());
        assert_eq!(clips.youtube(&json!({ "action": "status" })).unwrap()["limited"], true);
        clips.youtube(&json!({ "action": "signIn" })).unwrap();
        while clips.youtube(&json!({ "action": "status" })).unwrap()["signingIn"] == true { sleep(Duration::from_millis(5)).await; }
        assert_eq!(clips.sign_ins(), 1);
        clips.audio(B).await.unwrap();
    }

    #[tokio::test]
    async fn sign_out_during_a_lookup_leaves_no_file() {
        let (clips, auth, _, paths) = with_sign_in(&[BOT]).await;
        clips.audio(VID).await.unwrap(); // from here on lookups carry the cookies
        let jar = auth.jar().await.unwrap(); // as held by a lookup that is running
        let path = jar.path().to_path_buf();
        clips.youtube(&json!({ "action": "signOut" })).unwrap();
        assert!(!path.exists());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "written back by yt-dlp").unwrap();
        drop(jar);
        assert!(!path.exists() && auth.jar().await.is_none());
        assert!(paths.lock().unwrap().iter().all(|p| !p.exists()));
    }

    #[tokio::test]
    async fn a_temporary_failure_is_retried_later_and_a_final_one_never() {
        let f = fake();
        f.fail(Problem::Network);
        f.fail(Problem::Final("This video is private."));
        let e = f.clips.audio(B).await.unwrap_err();
        assert!(e.retry.is_some() && f.clips.audio(B).await.is_err());
        assert_eq!(f.asked().len(), 1);
        let gone = f.clips.audio(C).await.unwrap_err();
        assert!(gone.retry.is_none() && gone.text() == "This video is private.");
        sleep(Duration::from_millis(120)).await;
        f.clips.audio(B).await.unwrap();
        f.clips.playing(Some(C));
        assert!(f.clips.audio(C).await.is_err());
        assert_eq!(f.asked(), [B, C, B]);
    }

    /// One real lookup, no audio. Run: KC_YTDLP=<absolute path> cargo test real_ytdlp -- --ignored
    #[tokio::test]
    #[ignore]
    async fn real_ytdlp_resolves_one_public_video() {
        let ytdlp = std::env::var("KC_YTDLP").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("yt-dlp.exe"));
        let clips = Clips::new(ytdlp, Box::new(|line| println!("{line}")), None);
        let r = clips.handle(&json!({ "videoId": VID })).await.unwrap();
        let (w, h) = (r["width"].as_u64().unwrap_or(0), r["height"].as_u64().unwrap_or(0));
        assert!(w > 0 && h > 0 && h <= 1080, "size {w}x{h}");
        assert!(clips.cached_audio(VID).is_some(), "the same lookup gives the sound");
    }
}
