//! What mpv does to the sound: the whole `af` value from one state, and the speaker-test signal.

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub enum Speakers { #[default] Stereo, Fill, Surround }

pub const SPEAKERS: [&str; 3] = ["stereo", "fill", "surround"];

impl Speakers {
    pub fn parse(s: &str) -> Option<Self> {
        [Self::Stereo, Self::Fill, Self::Surround].into_iter().zip(SPEAKERS).find(|(_, n)| *n == s).map(|(v, _)| v)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Sound {
    pub key: i64,
    pub speakers: Speakers,
    pub dolby: bool,
    pub exclusive: bool,
    /// The song without its vocals, and how many dB quieter that made it. None is the original.
    pub lift: Option<f64>,
    /// What the device took when asked for more than two: 8, 6 or 2. None = not asked yet.
    pub channels: Option<u8>,
    pub volume: f64,
    pub muted: bool,
}

impl Default for Sound {
    fn default() -> Self {
        Self { key: 0, speakers: Speakers::Stereo, dolby: false, exclusive: true, lift: None, channels: None, volume: 100.0, muted: false }
    }
}

/// The channel count to remember for what the device reports.
pub fn fit(got: u64) -> u8 { if got >= 8 { 8 } else if got >= 6 { 6 } else { 2 } }

impl Sound {
    /// An upmix in mpv's own output. A two-channel device gets none: mpv would fold it back down.
    pub fn upmix(&self) -> bool { !self.dolby && self.speakers != Speakers::Stereo && self.channels != Some(2) }

    /// What mpv's `audio-channels` must be; its default forces stereo on a device with no preferred layout.
    pub fn audio_channels(&self) -> &'static str {
        if !self.dolby && self.speakers != Speakers::Stereo { "7.1,5.1,stereo" } else { "auto-safe" }
    }

    /// mpv's `volume-gain`: headroom whenever we change samples. With Dolby, or with a changed key,
    /// it is inside `af` instead. An instrumental's own peaks are the limiter's business.
    pub fn gain_db(&self) -> f64 {
        let changed = self.upmix() || !self.exclusive;
        if changed && !self.dolby && self.key == 0 { -3.0 } else { 0.0 }
    }

    /// The whole `af` value; empty is the untouched path.
    pub fn af(&self) -> String {
        let mut f = Vec::new();
        // as loud as the original would be here; a peak that no longer fits is held by the limiter
        let lift = 10f64.powf(self.lift.unwrap_or(0.0) / 20.0);
        if self.key != 0 {
            // {:?} keeps "1.0"
            f.push(format!("@pitch:rubberband=pitch-scale={:?}:pitch=quality", 2f64.powf(self.key as f64 / 12.0)));
            // rubberband overshoots full scale, so the -3 dB (0.7079) happens in a limiter right after it
            f.push(limiter(0.7079 * lift));
        } else if self.lift.is_some() {
            f.push(limiter(lift));
        }
        if self.dolby {
            f.push(format!("lavfi=[aresample=48000,aformat=channel_layouts=stereo,{}]", mix(self.speakers, "5.1")));
            f.push(dolby_tail(self.volume, self.muted, self.key == 0));
        } else if self.upmix() {
            let layout = if self.channels == Some(6) { "5.1" } else { "7.1" };
            f.push(format!("lavfi=[aformat=channel_layouts=stereo,{}]", mix(self.speakers, layout)));
        }
        f.join(",")
    }
}

fn limiter(gain: f64) -> String { format!("lavfi=[alimiter=level_in={gain:.4}:limit=0.98:attack=5:release=50:level=disabled]") }

fn mix(speakers: Speakers, layout: &str) -> String {
    match speakers {
        Speakers::Surround => format!("surround=chl_out={layout}"),
        Speakers::Stereo => format!("pan={layout}|FL=FL|FR=FR"),
        Speakers::Fill => {
            let sides = if layout == "7.1" { "|SL=0.7*FL|SR=0.7*FR" } else { "" };
            format!("pan={layout}|FL=FL|FR=FR|FC=0.35*FL+0.35*FR|LFE=0.25*FL+0.25*FR|BL=0.7*FL|BR=0.7*FR{sides},lowpass=f=100:c=LFE")
        }
    }
}

/// Volume, mute and headroom (unless the limiter took it), then the encoder: mpv's own volume does
/// not act on spdif.
pub fn dolby_tail(volume: f64, muted: bool, headroom: bool) -> String {
    // cubic, as mpv's volume
    let gain = if muted { 0.0 } else { (volume / 100.0).powi(3) * if headroom { 10f64.powf(-3.0 / 20.0) } else { 1.0 } };
    format!("@vol:lavfi=[volume=volume={gain:.6}:precision=float],lavcac3enc=bitrate=640")
}

/// Seconds each speaker has in the test.
pub const SLOT: f64 = 1.5;

/// The speakers of a test with that many channels, in the order they sound.
pub fn test_names(channels: u8) -> &'static [&'static str] {
    // a 5.1 layout calls its surrounds "back"; in the room they are the side speakers
    match channels {
        8 => &["FL", "FR", "FC", "LFE", "SL", "SR", "BL", "BR"],
        6 => &["FL", "FR", "FC", "LFE", "SL", "SR"],
        _ => &["FL", "FR"],
    }
}

/// An mpv address that sounds one channel after another, each in its own `SLOT`.
pub fn test_signal(channels: u8) -> String {
    let (layout, slots): (&str, &[usize]) = match channels {
        8 => ("7.1", &[0, 1, 2, 3, 6, 7, 4, 5]), // FFmpeg has the backs before the sides
        6 => ("5.1", &[0, 1, 2, 3, 4, 5]),
        _ => ("stereo", &[0, 1]),
    };
    let exprs: Vec<String> = slots.iter().enumerate().map(|(channel, &slot)| {
        let hz = if channels > 2 && channel == 3 { 60 } else { 500 }; // a subwoofer cannot play 500 Hz
        let start = slot as f64 * SLOT;
        format!("0.2*sin(2*PI*{hz}*t)*clip(min(t-{start}\\,{}-t)/0.02\\,0\\,1)", start + 1.1)
    }).collect();
    format!("av://lavfi:aevalsrc=exprs='{}':channel_layout={layout}:sample_rate=48000:duration={}", exprs.join("|"), slots.len() as f64 * SLOT)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(f: impl FnOnce(&mut Sound)) -> Sound { let mut s = Sound::default(); f(&mut s); s }

    #[test]
    fn untouched_path_has_no_filter_and_no_gain() {
        let d = Sound::default();
        assert_eq!((d.af().as_str(), d.gain_db(), d.audio_channels()), ("", 0.0, "auto-safe"));
        let shared = s(|s| s.exclusive = false);
        assert_eq!((shared.af().as_str(), shared.gain_db()), ("", -3.0));
    }

    #[test]
    fn an_instrumental_is_raised_by_what_it_lost_and_the_original_never_is() {
        let i = |f: fn(&mut Sound)| s(|s| { s.lift = Some(6.0); f(s) });
        assert_eq!((i(|_| {}).af().as_str(), i(|_| {}).gain_db()), ("lavfi=[alimiter=level_in=1.9953:limit=0.98:attack=5:release=50:level=disabled]", 0.0));
        // whatever else is on acts on both alike, so they stay as loud as each other
        for f in [(|s| s.exclusive = false) as fn(&mut Sound), |s| s.speakers = Speakers::Fill, |s| s.dolby = true] {
            assert_eq!(i(f).gain_db(), s(f).gain_db());
            assert_eq!(i(f).af().trim_end_matches(',').strip_prefix(&limiter(1.9953)).unwrap().trim_start_matches(','), s(f).af());
        }
        assert_eq!(i(|s| s.key = 2).af().matches("alimiter").count(), 1);
        assert!(i(|s| s.key = 2).af().contains("level_in=1.412"));
    }

    #[test]
    fn key_comes_before_the_upmix() {
        let c = s(|s| (s.key, s.speakers) = (12, Speakers::Surround));
        assert_eq!(c.af(), "@pitch:rubberband=pitch-scale=2.0:pitch=quality,lavfi=[alimiter=level_in=0.7079:limit=0.98:attack=5:release=50:level=disabled],lavfi=[aformat=channel_layouts=stereo,surround=chl_out=7.1]");
        assert_eq!(c.gain_db(), 0.0, "the limiter has the headroom");
    }

    #[test]
    fn a_changed_key_takes_the_headroom_in_the_limiter_once() {
        let d = s(|s| (s.key, s.dolby) = (-3, true));
        assert!(d.af().contains("alimiter=level_in=0.7079") && d.af().contains("volume=volume=1.000000:"), "{}", d.af());
        assert_eq!(s(|s| (s.key, s.lift, s.exclusive) = (2, Some(0.0), false)).gain_db(), 0.0);
    }

    #[test]
    fn upmix_follows_what_the_device_takes() {
        let fill = |n| s(|s| (s.speakers, s.channels) = (Speakers::Fill, n));
        for n in [None, Some(8)] {
            assert_eq!(fill(n).af(), "lavfi=[aformat=channel_layouts=stereo,pan=7.1|FL=FL|FR=FR|FC=0.35*FL+0.35*FR|LFE=0.25*FL+0.25*FR|BL=0.7*FL|BR=0.7*FR|SL=0.7*FL|SR=0.7*FR,lowpass=f=100:c=LFE]");
        }
        assert_eq!(fill(Some(6)).af(), "lavfi=[aformat=channel_layouts=stereo,pan=5.1|FL=FL|FR=FR|FC=0.35*FL+0.35*FR|LFE=0.25*FL+0.25*FR|BL=0.7*FL|BR=0.7*FR,lowpass=f=100:c=LFE]");
        assert_eq!((fill(Some(2)).af().as_str(), fill(Some(2)).gain_db()), ("", 0.0));
        assert_eq!([2, 6, 7, 8].map(fit), [2, 6, 6, 8]);
    }

    #[test]
    fn dolby_carries_volume_inside_the_chain() {
        let d = s(|s| (s.dolby, s.volume, s.channels) = (true, 50.0, Some(2))); // the encoder's two spdif channels do not matter
        assert_eq!(d.af(), "lavfi=[aresample=48000,aformat=channel_layouts=stereo,pan=5.1|FL=FL|FR=FR],@vol:lavfi=[volume=volume=0.088493:precision=float],lavcac3enc=bitrate=640");
        assert_eq!(d.gain_db(), 0.0);
        assert!(s(|s| (s.dolby, s.muted) = (true, true)).af().contains("volume=0.000000"));
        assert!(s(|s| (s.dolby, s.speakers) = (true, Speakers::Surround)).af().contains("surround=chl_out=5.1]"));
    }

    #[test]
    fn test_signal_gives_each_channel_its_own_slot() {
        let a = test_signal(8);
        assert!(a.contains("channel_layout=7.1") && a.ends_with("duration=12"), "{a}");
        let exprs: Vec<&str> = a.split('\'').nth(1).unwrap().split('|').collect();
        assert!(exprs[4].contains("t-9\\,") && exprs[6].contains("t-6\\,") && exprs[3].contains("*60*t"), "{a}");
        assert_eq!([8, 6, 2].map(|n| test_names(n).len()), [8, 6, 2]);
    }
}
