//! STFT, inverse STFT and overlap-add around the vocal models. A model only maps the spectrogram of one chunk to the
//! vocal spectrogram; the constants are fixed by its export.
//!
//! Two models can work on one song. The scout (small, a few hundredths of a second per chunk) makes the next seconds
//! playable at once; the main model then replaces them, mixed with the scout's result: the two make different mistakes,
//! so the mix is closer to the true instrumental than either (docs/superpowers/plans/2026-12-23-instant-vocals.md).
use realfft::{num_complex::Complex32, ComplexToReal, RealFftPlanner, RealToComplex};
use std::sync::Arc;

pub const SAMPLE_RATE: u32 = 44_100;
const N_FFT: usize = 2048;
const HOP: usize = 441;
const CHUNK: usize = 352_800;
const FRAMES: usize = CHUNK / HOP + 1;
const BINS: usize = N_FFT / 2 + 1;
/// Length of the main model's input and output: [1, BINS * 2 channels, FRAMES, re/im].
#[cfg(test)]
pub const SPEC_LEN: usize = BINS * 2 * FRAMES * 2;
/// One segment: half a chunk, 4 s.
pub const STEP: usize = CHUNK / 2;
/// 10 ms.
pub const FADE: usize = 441;

/// Share of the scout in a refined segment. Measured best between 0.35 and 0.5; the lower end has the milder worst case.
const SCOUT_SHARE: f32 = 0.35;
/// The same for Ultimate, whose main model is another one.
const ULTIMATE_SCOUT_SHARE: f32 = 0.2;
/// Segments from the playhead on that the scout finishes before the main model gets a turn.
const LEAD: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Net { Scout, Main }

/// How a model cuts and transforms the sound.
#[derive(Debug, PartialEq)]
pub struct Shape {
    n_fft: usize,
    hop: usize,
    /// Samples it takes at once, and how many at each end are only context.
    chunk: usize,
    edge: usize,
    frames: usize,
    /// Frequency bins the model sees; those above hold no vocals.
    bins: usize,
    /// Correction of the model's level.
    gain: f32,
}

const MAIN: Shape = Shape { n_fft: N_FFT, hop: HOP, chunk: CHUNK, edge: 0, frames: FRAMES, bins: BINS, gain: 1.0 };
/// Kim_Vocal_2, an MDX-Net; the values are from UVR's model data.
const SCOUT: Shape = Shape { n_fft: 7680, hop: 1024, chunk: 261_120, edge: 3840, frames: 256, bins: 3072, gain: 1.009 };

impl Net {
    pub fn shape(self) -> &'static Shape { match self { Self::Main => &MAIN, Self::Scout => &SCOUT } }
    /// The model's input and output shape.
    pub fn dims(self) -> [usize; 4] {
        let s = self.shape();
        match self { Self::Main => [1, s.bins * 2, s.frames, 2], Self::Scout => [1, 4, s.bins, s.frames] }
    }
    pub fn spec_len(self) -> usize { self.dims().iter().product() }
    /// Where the real part of a value is in the spectrogram, and how far after it the imaginary part.
    fn at(self, ch: usize, f: usize, t: usize) -> (usize, usize) {
        let s = self.shape();
        match self {
            Self::Main => (((2 * f + ch) * s.frames + t) * 2, 1),
            Self::Scout => ((ch * 2 * s.bins + f) * s.frames + t, s.bins * s.frames),
        }
    }
}

/// The level. Fast, High and Best use one main model and differ in how much neighbouring chunks overlap (more means
/// more passes per sample); Ultimate overlaps like High with a bigger model of the same shape. Ordered worst to best.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub enum Quality { Fast, #[default] High, Best, Ultimate }

impl Quality {
    /// Samples between the starts of two neighbouring chunks.
    pub fn hop(self) -> usize { match self { Self::Fast => CHUNK * 7 / 8, Self::High | Self::Ultimate => CHUNK / 2, Self::Best => CHUNK / 4 } }
    pub fn name(self) -> &'static str { match self { Self::Fast => "fast", Self::High => "high", Self::Best => "best", Self::Ultimate => "ultimate" } }
    fn scout_share(self) -> f32 { if self == Self::Ultimate { ULTIMATE_SCOUT_SHARE } else { SCOUT_SHARE } }
    pub fn parse(s: &str) -> Option<Self> { [Self::Fast, Self::High, Self::Best, Self::Ultimate].into_iter().find(|q| q.name() == s) }
}

struct Stft { net: Net, fwd: Arc<dyn RealToComplex<f32>>, inv: Arc<dyn ComplexToReal<f32>>, win: Vec<f32> }

impl Stft {
    fn new(net: Net) -> Self {
        let n = net.shape().n_fft;
        let mut p = RealFftPlanner::new();
        let win = (0..n).map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / n as f32).cos()).collect();
        Self { net, fwd: p.plan_fft_forward(n), inv: p.plan_fft_inverse(n), win }
    }

    /// The spectrum of one channel of one chunk, frame after frame.
    fn forward(&self, x: &[f32]) -> Vec<Complex32> {
        let s = self.net.shape();
        let pad = s.n_fft / 2;
        let at = |i: isize| { // reflect padding, as torch.stft(center=True)
            let n = x.len() as isize;
            let i = if i < 0 { -i } else if i >= n { 2 * (n - 1) - i } else { i };
            x[i as usize]
        };
        let mut buf = self.fwd.make_input_vec();
        let mut spectrum = vec![Complex32::default(); s.frames * (pad + 1)];
        for (t, out) in spectrum.chunks_exact_mut(pad + 1).enumerate() {
            let start = (t * s.hop) as isize - pad as isize;
            for (i, b) in buf.iter_mut().enumerate() { *b = at(start + i as isize) * self.win[i]; }
            self.fwd.process(&mut buf, out).expect("fixed FFT sizes");
        }
        spectrum
    }

    /// Writes it into the model's input as channel `ch`.
    fn pack(&self, spectrum: &[Complex32], ch: usize, spec: &mut [f32]) {
        let s = self.net.shape();
        // the scout was trained without its three lowest bins
        let low = if self.net == Net::Scout { 3 } else { 0 };
        for (t, frame) in spectrum.chunks_exact(s.n_fft / 2 + 1).enumerate() {
            for (f, c) in frame.iter().enumerate().take(s.bins).skip(low) {
                let (o, im) = self.net.at(ch, f, t);
                spec[o] = c.re;
                spec[o + im] = c.im;
            }
        }
    }

    fn inverse(&self, spec: &[f32], ch: usize) -> Vec<f32> {
        let s = self.net.shape();
        let (n_fft, pad) = (s.n_fft, s.n_fft / 2);
        let mut out = vec![0f32; s.chunk + n_fft];
        let mut norm = vec![0f32; s.chunk + n_fft];
        let mut buf = self.inv.make_input_vec();
        let mut frame = self.inv.make_output_vec();
        for t in 0..s.frames {
            for (f, c) in buf.iter_mut().enumerate() {
                *c = if f < s.bins { let (o, im) = self.net.at(ch, f, t); Complex32::new(spec[o], spec[o + im]) } else { Complex32::default() };
            }
            if self.net == Net::Main { buf[0].re = 0.0; } // its DC bin is not trained
            buf[0].im = 0.0;
            buf[pad].im = 0.0;
            self.inv.process(&mut buf, &mut frame).expect("fixed FFT sizes");
            for i in 0..n_fft {
                out[t * s.hop + i] += frame[i] * self.win[i] / n_fft as f32;
                norm[t * s.hop + i] += self.win[i] * self.win[i];
            }
        }
        (0..s.chunk).map(|i| s.gain * out[pad + i] / norm[pad + i].max(1e-8)).collect()
    }
}

/// The two channels at the same time.
fn both<T: Send>(f: impl Fn(usize) -> T + Sync) -> [T; 2] {
    std::thread::scope(|s| { let right = s.spawn(|| f(1)); [f(0), right.join().expect("no panic")] })
}

/// What one model has found so far.
struct Pass { net: Net, stft: Stft, len: usize, hop: usize, vocals: Vec<f32>, weight: Vec<f32>, done: Vec<bool> }

impl Pass {
    fn new(net: Net, n: usize, hop: usize) -> Self {
        let s = net.shape();
        let len = s.chunk - 2 * s.edge;
        // the first chunk starts len - hop early, so the first samples are covered by every chunk that overlaps them
        let chunks = if n == 0 { 0 } else { (n + len - hop).div_ceil(hop) };
        Self { net, stft: Stft::new(net), len, hop, vocals: vec![0f32; n * 2], weight: vec![0f32; n], done: vec![false; chunks] }
    }

    fn start(&self, c: usize) -> isize { (c * self.hop) as isize - (self.len - self.hop) as isize }

    fn chunks_of(&self, k: usize, n: usize) -> std::ops::Range<usize> {
        let (a, b) = (k * STEP, ((k + 1) * STEP).min(n));
        (a / self.hop)..(b + self.len - self.hop).div_ceil(self.hop)
    }

    fn run(&mut self, mix: &[f32], n: usize, c: usize, model: impl FnOnce(Vec<f32>) -> Result<Vec<f32>, String>) -> Result<(), String> {
        if self.done[c] { return Ok(()); }
        let (s, start) = (self.net.shape(), self.start(c));
        let sample = |i: usize, ch: usize| {
            let p = start - s.edge as isize + i as isize;
            if p < 0 || p >= n as isize { 0.0 } else { mix[p as usize * 2 + ch] }
        };
        let mut spec = vec![0f32; self.net.spec_len()];
        let stft = &self.stft;
        let spectra = both(|ch| stft.forward(&(0..s.chunk).map(|i| sample(i, ch)).collect::<Vec<f32>>()));
        for (ch, x) in spectra.iter().enumerate() { stft.pack(x, ch, &mut spec); }
        let out = model(spec)?;
        if out.len() != self.net.spec_len() || !out.iter().all(|v| v.is_finite()) {
            return Err("the vocal model returned an invalid result".into());
        }
        // a triangle that peaks mid-chunk; with less overlap it is flat in the middle and fades over the overlap
        let ov = self.len - self.hop;
        for (ch, x) in both(|ch| stft.inverse(&out, ch)).iter().enumerate() {
            for (i, v) in x[s.edge..s.edge + self.len].iter().enumerate() {
                let p = start + i as isize;
                if p < 0 || p >= n as isize { continue; }
                let w = (i + 1).min(self.len - i).min(ov) as f32 / ov as f32;
                self.vocals[p as usize * 2 + ch] += v * w;
                if ch == 0 { self.weight[p as usize] += w; }
            }
        }
        self.done[c] = true;
        Ok(())
    }

    fn segment_done(&self, k: usize, n: usize) -> bool { self.chunks_of(k, n).all(|c| self.done[c]) }
    fn vocal(&self, i: usize) -> f32 { self.vocals[i] / self.weight[i / 2] }
}

/// What to do next: `Wait` when only the main model has work left and it is not loaded yet.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Job { Run(Net, usize), Wait, Done }

/// One song being separated chunk by chunk, in any order. A segment (one `STEP`) has a level: 0 the original, 1 the
/// scout's result, 2 final. It goes up once every chunk that overlaps it is done, so playback can use the finished parts
/// while the rest is still running. Without a scout there is no level 1.
pub struct Separator { mix: Vec<f32>, n: usize, main: Option<Pass>, scout: Option<Pass>, share: f32 }

impl Separator {
    /// `mix` is interleaved stereo. High quality.
    #[cfg(test)]
    pub fn new(mix: Vec<f32>) -> Self { Self::with_quality(mix, Quality::High) }

    /// The main model alone.
    #[cfg(test)]
    pub fn with_quality(mix: Vec<f32>, q: Quality) -> Self { Self::with_scout(mix, q, false) }

    /// With the scout, Fast is the scout alone.
    pub fn with_scout(mix: Vec<f32>, q: Quality, scout: bool) -> Self {
        let n = mix.len() / 2;
        let s = &SCOUT;
        Self {
            main: (!scout || q != Quality::Fast).then(|| Pass::new(Net::Main, n, q.hop())),
            scout: scout.then(|| Pass::new(Net::Scout, n, (s.chunk - 2 * s.edge) * 3 / 4)),
            mix, n, share: q.scout_share(),
        }
    }

    fn pass(&self, net: Net) -> Option<&Pass> { match net { Net::Main => self.main.as_ref(), Net::Scout => self.scout.as_ref() } }
    /// The model the final result waits for.
    fn last(&self) -> &Pass { self.main.as_ref().or(self.scout.as_ref()).expect("one model at least") }

    pub fn samples(&self) -> usize { self.n }
    pub fn mix(&self) -> &[f32] { &self.mix[..self.n * 2] }
    pub fn segments(&self) -> usize { self.n.div_ceil(STEP) }
    /// The chunks of the model the final result waits for.
    pub fn chunks_done(&self) -> &[bool] { &self.last().done }

    /// The segment holding second `at`; past the end it is the last one.
    pub fn segment_at(&self, at: f64) -> usize {
        ((at * SAMPLE_RATE as f64) as usize / STEP).min(self.segments().saturating_sub(1))
    }

    /// `model` maps a mix spectrogram to the vocal spectrogram, both `spec_len` long.
    pub fn run_net(&mut self, net: Net, c: usize, model: impl FnOnce(Vec<f32>) -> Result<Vec<f32>, String>) -> Result<(), String> {
        let pass = match net { Net::Main => self.main.as_mut(), Net::Scout => self.scout.as_mut() };
        pass.expect("a job of this song").run(&self.mix, self.n, c, model)
    }

    /// The segments chunk `c` overlaps.
    pub fn touched(&self, net: Net, c: usize) -> Vec<usize> {
        self.pass(net).map_or(vec![], |p| (0..self.segments()).filter(|&k| p.chunks_of(k, self.n).contains(&c)).collect())
    }

    /// The scout first clears the next seconds, then the main model works from the playhead to the end and then the gaps
    /// before it, never ahead of the scout. Chunks that overlap the segment being played come last, so it is not swapped
    /// under the player while there is other work. `main_ready`: the main model is loaded.
    pub fn next_job(&self, playhead_segment: usize, main_ready: bool) -> Job {
        if self.n == 0 { return Job::Done; }
        let from = playhead_segment.min(self.segments() - 1);
        let missing = |p: &Pass, ks: std::ops::Range<usize>| ks.flat_map(|k| p.chunks_of(k, self.n)).find(|&c| !p.done[c]);
        let first = |p: &Pass, skip: std::ops::Range<usize>| {
            let s = p.chunks_of(from, self.n).start.min(p.done.len());
            (s..p.done.len()).chain(0..s).find(|c| !p.done[*c] && !skip.contains(c))
        };
        if let Some(c) = self.scout.as_ref().and_then(|p| missing(p, from..(from + LEAD).min(self.segments()))) { return Job::Run(Net::Scout, c); }
        if let (Some(p), true) = (&self.main, main_ready) {
            let playing = if self.scout.is_some() { p.chunks_of(from, self.n) } else { 0..0 };
            if let Some(c) = first(p, playing).or_else(|| first(p, 0..0)) {
                let under = self.touched(Net::Main, c);
                let gap = self.scout.as_ref().and_then(|s| under.iter().find_map(|&k| missing(s, k..k + 1)));
                return gap.map_or(Job::Run(Net::Main, c), |g| Job::Run(Net::Scout, g));
            }
        }
        if let Some(c) = self.scout.as_ref().and_then(|p| first(p, 0..0)) { return Job::Run(Net::Scout, c); }
        if self.main.as_ref().is_some_and(|p| p.done.contains(&false)) { Job::Wait } else { Job::Done }
    }

    /// 0 the original, 1 the scout's result, 2 final.
    fn level(&self, k: usize) -> u8 {
        let scout = self.scout.as_ref().map_or(true, |p| p.segment_done(k, self.n));
        match (&self.main, scout) {
            (_, false) => 0,
            (None, true) => 2,
            (Some(p), true) => if p.segment_done(k, self.n) { 2 } else { u8::from(self.scout.is_some()) },
        }
    }

    /// Segment `k` can be played without vocals.
    pub fn segment_done(&self, k: usize) -> bool { self.level(k) > 0 }

    /// The run of finished segments that holds `seg`; empty if `seg` itself is not finished.
    pub fn finished_span(&self, seg: usize) -> std::ops::Range<usize> {
        if seg >= self.segments() || !self.segment_done(seg) { return seg..seg; }
        let a = (0..seg).rev().take_while(|&k| self.segment_done(k)).last().unwrap_or(seg);
        let b = (seg + 1..self.segments()).take_while(|&k| self.segment_done(k)).last().unwrap_or(seg) + 1;
        a..b
    }

    /// Sample `i` (interleaved) at a level its segment has reached.
    fn sample(&self, i: usize, level: u8) -> f32 {
        let vocal = |p: &Option<Pass>| p.as_ref().map(|p| p.vocal(i));
        match level {
            0 => self.mix[i],
            1 => self.mix[i] - vocal(&self.scout).expect("level 1 is the scout"),
            _ => self.mix[i] - match (vocal(&self.main), vocal(&self.scout)) {
                (Some(m), Some(s)) => m + self.share * (s - m),
                (m, s) => m.or(s).expect("one model at least"),
            },
        }
    }

    /// Samples (interleaved) of finished segment `k` as they should be in the file now. Next to a neighbour of a lower
    /// level it fades over `FADE` samples from that level, so the switch does not click; once the neighbour has caught
    /// up, render again to take the fade out.
    pub fn render(&self, k: usize) -> Vec<f32> {
        let (a, b) = (k * STEP, ((k + 1) * STEP).min(self.n));
        let level = self.level(k);
        let left = if k > 0 { self.level(k - 1) } else { level };
        let right = if k + 1 < self.segments() { self.level(k + 1) } else { level };
        (a * 2..b * 2).map(|i| {
            let p = i / 2;
            let (mut g, mut from) = (1f32, level);
            if left < level && p - a < FADE { (g, from) = ((p - a) as f32 / FADE as f32, left); }
            let r = (b - 1 - p) as f32 / FADE as f32;
            if right < level && r < g { (g, from) = (r, right); }
            let v = self.sample(i, level);
            if g >= 1.0 { v } else { let low = self.sample(i, from); low + g * (v - low) }
        }).collect()
    }
}

/// K-weighting (ITU-R BS.1770) at 44.1 kHz: how loud a sound is to people, not how much bass it has.
#[derive(Default)]
struct KWeight { state: [[f64; 4]; 2] }

impl KWeight {
    /// b0, b1, b2, a1, a2 of the shelf and the high-pass.
    const STAGES: [[f64; 5]; 2] = [
        [1.530_841_230_050_348, -2.650_979_995_154_73, 1.169_079_079_921_587, -1.663_655_113_256_02, 0.712_595_428_073_225],
        [1.0, -2.0, 1.0, -1.989_169_673_629_796, 0.989_199_035_787_039],
    ];
    fn power(&mut self, x: f32) -> f64 {
        let mut v = x as f64;
        for (c, z) in Self::STAGES.iter().zip(&mut self.state) {
            let y = c[0] * v + c[1] * z[0] + c[2] * z[1] - c[3] * z[2] - c[4] * z[3];
            *z = [v, z[0], y, z[2]];
            v = y;
        }
        v * v
    }
}

/// The most a song without its vocals is raised, so a nearly unaccompanied one does not become a wall of noise.
const MAX_LIFT_DB: f64 = 8.0;

impl Separator {
    /// How many dB quieter the finished song is than the original. 0 when nothing was lost.
    pub fn lost_db(&self) -> f64 {
        let (mut before, mut after) = (0.0, 0.0);
        let mut k: [KWeight; 4] = Default::default();
        for seg in 0..self.segments() {
            let from = seg * STEP * 2;
            for (i, v) in self.render(seg).into_iter().enumerate() {
                before += k[i % 2].power(self.mix[from + i]);
                after += k[2 + i % 2].power(v);
            }
        }
        if after <= 0.0 { return 0.0; }
        (10.0 * (before / after).log10()).clamp(0.0, MAX_LIFT_DB)
    }
}

/// The main model alone, for the tests that drive single chunks.
#[cfg(test)]
impl Separator {
    pub fn chunk_start(&self, c: usize) -> isize { self.last().start(c) }
    pub fn chunks_of(&self, k: usize) -> std::ops::Range<usize> { self.last().chunks_of(k, self.n) }
    pub fn run_chunk(&mut self, c: usize, model: impl FnOnce(Vec<f32>) -> Result<Vec<f32>, String>) -> Result<(), String> { self.run_net(Net::Main, c, model) }
    pub fn next_chunk(&self, playhead_segment: usize) -> Option<usize> {
        match self.next_job(playhead_segment, true) { Job::Run(_, c) => Some(c), _ => None }
    }
}

/// The whole song at once, the reference for the tests: interleaved stereo in, interleaved stereo out with the vocals subtracted.
#[cfg(test)]
pub fn remove_vocals(
    mix: &[f32],
    mut model: impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>,
    mut progress: impl FnMut(f32),
) -> Result<Vec<f32>, String> {
    let mut s = Separator::new(mix.to_vec());
    let chunks = s.chunks_done().len();
    for c in 0..chunks {
        s.run_chunk(c, &mut model)?;
        progress((c + 1) as f32 / chunks as f32);
    }
    Ok((0..s.segments()).flat_map(|k| s.render(k)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Two tones that fade in and out: a hard cut has energy in the DC bin, which is dropped on purpose.
    fn song(seconds: usize) -> Vec<f32> {
        let n = seconds * SAMPLE_RATE as usize;
        (0..n).flat_map(|i| {
            let t = i as f32 / SAMPLE_RATE as f32;
            let fade = (std::f32::consts::PI * i as f32 / n as f32).sin();
            [440.0, 1234.0].map(|hz| 0.4 * fade * (t * hz * std::f32::consts::TAU).sin())
        }).collect()
    }

    #[test]
    fn silent_model_returns_the_mix_untouched() {
        let mix = song(10);
        let out = remove_vocals(&mix, |s| Ok(vec![0.0; s.len()]), |_| {}).unwrap();
        assert_eq!(out, mix);
    }

    #[test]
    fn echo_model_cancels_everything() {
        // vocals == mix, so a correct STFT round trip leaves silence on both channels
        let mix = song(10);
        let mut seen = vec![];
        let out = remove_vocals(&mix, Ok, |p| seen.push(p)).unwrap();
        let peak = out.iter().fold(0f32, |a, b| a.max(b.abs()));
        assert!(peak < 1e-3, "residual {peak}");
        assert_eq!(seen.last(), Some(&1.0));
    }

    #[test]
    fn bad_model_output_is_an_error() {
        assert!(remove_vocals(&song(1), |s| Ok(vec![f32::NAN; s.len()]), |_| {}).is_err());
        assert!(remove_vocals(&song(1), |_| Ok(vec![]), |_| {}).is_err());
    }

    #[test]
    fn empty_input_is_empty_output() {
        assert!(remove_vocals(&[], Ok, |_| {}).unwrap().is_empty());
    }

    /// A model that is not the identity, so chunks differ from each other and from the mix.
    fn half(s: Vec<f32>) -> Result<Vec<f32>, String> { Ok(s.into_iter().map(|v| v * 0.5).collect()) }

    fn run(s: &mut Separator, order: &[usize]) { for &c in order { s.run_chunk(c, half).unwrap(); } }

    #[test]
    fn next_chunk_follows_the_playhead_then_wraps() {
        let mut s = Separator::new(song(15)); // 5 chunks, 4 segments
        assert_eq!(s.chunks_done().len(), 5);
        assert_eq!(s.next_chunk(0), Some(0)); // start of the song
        s.main.as_mut().unwrap().done[0] = true;
        s.main.as_mut().unwrap().done[1] = true;
        assert_eq!(s.next_chunk(0), Some(2));
        assert_eq!(s.next_chunk(3), Some(3)); // after a seek forward
        s.main.as_mut().unwrap().done[3] = true;
        s.main.as_mut().unwrap().done[4] = true;
        assert_eq!(s.next_chunk(3), Some(2)); // wrap to the gap
        assert_eq!(s.next_chunk(99), Some(2)); // past the end is the same as at the end
        s.main.as_mut().unwrap().done[2] = true;
        assert_eq!(s.next_chunk(3), None); // complete
        assert_eq!(Separator::new(vec![]).next_chunk(0), None);
    }

    #[test]
    fn any_order_gives_the_same_bits_as_the_whole_song() {
        let mix = song(10); // 3 segments, 4 chunks, the last segment is short
        let whole = remove_vocals(&mix, half, |_| {}).unwrap();
        for order in [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1], [1, 3, 0, 2]] {
            let mut s = Separator::new(mix.clone());
            run(&mut s, &order);
            let out: Vec<f32> = (0..s.segments()).flat_map(|k| s.render(k)).collect();
            assert!(out == whole, "order {order:?}");
        }
        assert!(whole != mix);
    }

    #[test]
    fn every_sample_is_the_mix_the_final_result_or_inside_a_fade() {
        let mix = song(10);
        let whole = remove_vocals(&mix, half, |_| {}).unwrap();
        let mut s = Separator::new(mix.clone());
        let mut file = mix.clone(); // what the file holds: the original, then finished segments written over it
        for c in [2, 0, 3, 1] {
            s.run_chunk(c, half).unwrap();
            for k in (0..s.segments()).filter(|&k| s.segment_done(k)) {
                file[k * STEP * 2..][..s.render(k).len()].copy_from_slice(&s.render(k));
            }
            for (i, v) in file.iter().enumerate() {
                let p = i / 2;
                // inside the fade of a finished segment whose neighbour is not
                let near = (0..s.segments()).any(|k| k * STEP <= p && p < (k + 1) * STEP && s.segment_done(k) && (
                    (k > 0 && !s.segment_done(k - 1) && p - k * STEP < FADE)
                    || (k + 1 < s.segments() && !s.segment_done(k + 1) && ((k + 1) * STEP).min(s.samples()) - 1 - p < FADE)));
                assert!(*v == mix[i] || *v == whole[i] || near, "chunk {c}, sample {p}");
            }
        }
        assert!(file == whole); // the edges are rewritten once the neighbour is done
    }

    #[test]
    fn fade_is_gradual_and_meets_the_original() {
        let mix = song(10);
        let mut s = Separator::new(mix.clone());
        run(&mut s, &[0, 1]); // segment 0 is done, segment 1 is not
        let seg = s.render(0);
        let end = seg.len() / 2;
        assert_eq!(seg[(end - 1) * 2], mix[(end - 1) * 2]); // the last sample is the original
        assert!(seg[(end - FADE) * 2] != mix[(end - FADE) * 2]);
        let whole = remove_vocals(&mix, half, |_| {}).unwrap();
        assert_eq!(seg[..2 * (end - FADE)], whole[..2 * (end - FADE)]); // before the fade it is final
    }

    #[test]
    fn a_song_shorter_than_one_segment() {
        let mix = song(1);
        let mut s = Separator::new(mix.clone());
        assert_eq!((s.segments(), s.chunks_done().len(), s.segment_at(5.0)), (1, 2, 0));
        assert_eq!(s.next_chunk(0), Some(0));
        assert!(s.finished_span(0).is_empty());
        run(&mut s, &[1, 0]);
        assert_eq!(s.finished_span(0), 0..1);
        assert!(s.render(0) == remove_vocals(&mix, half, |_| {}).unwrap());
        assert_eq!(Separator::new(vec![]).segment_at(3.0), 0);
    }

    #[test]
    fn finished_span_is_the_run_around_the_playhead() {
        let mut s = Separator::new(song(30)); // 8 segments, 9 chunks
        assert_eq!(s.segments(), 8);
        run(&mut s, &[3, 4, 5, 6, 0, 1]);
        assert_eq!(s.finished_span(0), 0..1);
        assert_eq!(s.finished_span(2), 2..2);
        assert_eq!(s.finished_span(3), 3..6);
        assert_eq!(s.finished_span(5), 3..6);
        assert_eq!(s.finished_span(7), 7..7);
        assert_eq!(s.finished_span(99), 99..99);
        assert_eq!(s.segment_at(13.0), 3);
    }

    #[test]
    fn every_quality_covers_the_song_and_a_silent_model_leaves_it_untouched() {
        let mix = song(20);
        for q in [Quality::Fast, Quality::High, Quality::Best] {
            let mut s = Separator::with_quality(mix.clone(), q);
            for c in 0..s.chunks_done().len() { s.run_chunk(c, |v| Ok(vec![0.0; v.len()])).unwrap(); }
            let out: Vec<f32> = (0..s.segments()).flat_map(|k| s.render(k)).collect();
            assert!(out == mix, "{q:?}");
        }
    }

    #[test]
    fn an_identity_model_removes_everything_at_every_quality() {
        // vocals == mix, so the instrumental is silence: proves the window weights add up at every overlap
        let mix = song(20);
        for q in [Quality::Fast, Quality::High, Quality::Best] {
            let mut s = Separator::with_quality(mix.clone(), q);
            for c in 0..s.chunks_done().len() { s.run_chunk(c, Ok).unwrap(); }
            let peak = (0..s.segments()).flat_map(|k| s.render(k)).fold(0f32, |m, v| m.max(v.abs()));
            assert!(peak < 1e-3, "{q:?}: {peak}");
        }
    }

    #[test]
    fn each_level_mixes_the_scout_by_its_own_share() {
        let mix = song(20);
        for (q, share) in [(Quality::High, 0.35), (Quality::Best, 0.35), (Quality::Ultimate, 0.2)] {
            let mut s = Separator::with_scout(mix.clone(), q, true);
            drive(&mut s, 0, true, |_, _, _| {}); // main finds 0.5 of the sound, the scout 0.25 * 1.009
            let left = 1.0 - (0.5 * (1.0 - share) + 0.25 * 1.009 * share);
            let worst = (0..s.segments()).flat_map(|k| s.render(k)).zip(&mix).fold(0f32, |m, (o, x)| m.max((o - left * x).abs()));
            assert!(worst < 2e-3, "{q:?} {worst}");
        }
        assert_eq!(Quality::Ultimate.hop(), Quality::High.hop());
        assert_eq!(Quality::parse("ultimate"), Some(Quality::Ultimate));
    }

    #[test]
    fn knows_how_much_quieter_a_song_became() {
        let mut s = Separator::with_scout(song(20), Quality::Ultimate, true);
        drive(&mut s, 0, true, |_, _, _| {});
        let left = 1.0 - (0.5 * 0.8 + 0.25 * 1.009 * 0.2); // as in the test above: every sample is scaled by this
        assert!((s.lost_db() + 20.0 * f64::log10(left)).abs() < 0.05, "{}", s.lost_db());
        let mut silent = Separator::with_scout(vec![0.0; 44_100 * 2 * 10], Quality::High, true);
        drive(&mut silent, 0, true, |_, _, _| {});
        assert_eq!(silent.lost_db(), 0.0);
    }

    #[test]
    fn a_silent_song_stays_finite_and_silent() {
        let mut s = Separator::with_scout(vec![0.0; 44_100 * 2 * 10], Quality::Ultimate, true);
        drive(&mut s, 0, true, |_, _, _| {});
        assert!((0..s.segments()).flat_map(|k| s.render(k)).all(|v| v == 0.0));
    }

    #[test]
    fn chunk_counts_follow_the_hop() {
        let n = |q: Quality| Separator::with_quality(song(240), q).chunks_done().len();
        assert_eq!(n(Quality::High), 61); // unchanged
        assert!(n(Quality::Fast) <= 36 && n(Quality::Best) >= 120);
    }

    #[test]
    fn high_chunks_start_where_they_always_did() {
        let s = Separator::new(song(10));
        for c in 0..s.chunks_done().len() { assert_eq!(s.chunk_start(c), (c * STEP) as isize - STEP as isize); }
    }

    #[test]
    fn chunks_of_is_exactly_the_chunks_that_overlap_the_segment() {
        for q in [Quality::Fast, Quality::High, Quality::Best] {
            for n in [1, 44_100, 176_400, 441_001, 1_000_003] {
                let s = Separator::with_quality(vec![0.0; 2 * n], q);
                let count = s.chunks_done().len();
                for k in 0..s.segments() {
                    let (a, b) = ((k * STEP) as isize, ((k + 1) * STEP).min(n) as isize);
                    let r = s.chunks_of(k);
                    assert!(!r.is_empty() && r.end <= count, "{q:?} n={n} k={k}");
                    for c in r.clone() { // nothing extra
                        assert!(s.chunk_start(c) < b && s.chunk_start(c) + CHUNK as isize > a, "{q:?} n={n} k={k} chunk {c}");
                    }
                    for p in (a..b).step_by(509).chain([b - 1]) { // nothing missing
                        let cover: Vec<usize> = (0..count).filter(|&c| s.chunk_start(c) <= p && p < s.chunk_start(c) + CHUNK as isize).collect();
                        assert!(!cover.is_empty() && cover.iter().all(|c| r.contains(c)), "{q:?} n={n} k={k} sample {p}");
                    }
                }
            }
        }
    }

    #[test]
    fn a_segment_waits_for_every_chunk_that_overlaps_it() {
        let mix = song(10);
        for q in [Quality::Fast, Quality::High, Quality::Best] {
            let count = Separator::with_quality(mix.clone(), q).chunks_done().len();
            for missing in 0..count {
                let mut s = Separator::with_quality(mix.clone(), q);
                for c in (0..count).filter(|&c| c != missing) { s.run_chunk(c, Ok).unwrap(); }
                for k in 0..s.segments() {
                    assert_eq!(s.segment_done(k), !s.chunks_of(k).contains(&missing), "{q:?} missing {missing} segment {k}");
                }
            }
        }
    }

    #[test]
    fn any_order_gives_the_same_result_at_every_quality() {
        // Best adds four chunks per sample, so the rounding of the sum may differ in the last bit: compare within 1e-5
        let mix = song(10);
        for q in [Quality::Fast, Quality::High, Quality::Best] {
            let count = Separator::with_quality(mix.clone(), q).chunks_done().len();
            let run = |order: Vec<usize>| {
                let mut s = Separator::with_quality(mix.clone(), q);
                for c in order { s.run_chunk(c, half).unwrap(); }
                (0..s.segments()).flat_map(|k| s.render(k)).collect::<Vec<f32>>()
            };
            let whole = run((0..count).collect());
            for order in [(0..count).rev().collect::<Vec<_>>(), (0..count).step_by(2).chain((1..count).step_by(2)).collect()] {
                let out = run(order.clone());
                assert!(out.len() == whole.len() && out.iter().zip(&whole).all(|(a, b)| (a - b).abs() < 1e-5), "{q:?} order {order:?}");
            }
        }
    }

    // ---- two models ----

    fn drive(s: &mut Separator, at: usize, main_ready: bool, mut seen: impl FnMut(&Separator, Net, usize)) -> Job {
        loop {
            match s.next_job(at, main_ready) {
                Job::Run(net, c) => { s.run_net(net, c, |v| Ok(v.into_iter().map(|x| x * if net == Net::Main { 0.5 } else { 0.25 }).collect())).unwrap(); seen(s, net, c); }
                other => return other,
            }
        }
    }

    #[test]
    fn the_scout_round_trip_cancels_what_its_band_holds() {
        // an identity model finds every tone it can see, scaled by its level correction
        let mix = song(20);
        let mut s = Separator::with_scout(mix.clone(), Quality::Fast, true);
        while let Job::Run(net, c) = s.next_job(0, true) { assert_eq!(net, Net::Scout); s.run_net(net, c, Ok).unwrap(); }
        let worst = (0..s.segments()).flat_map(|k| s.render(k)).zip(&mix).fold(0f32, |m, (o, x)| m.max((o + 0.009 * x).abs()));
        assert!(worst < 4e-3, "{worst}"); // the start of the fade has a little sound in the bins it drops
    }

    #[test]
    fn the_scout_clears_the_playhead_then_the_main_model_refines_after_it() {
        let mut s = Separator::with_scout(song(60), Quality::High, true); // 15 segments
        let mut order = vec![];
        assert_eq!(drive(&mut s, 5, true, |s, net, _| order.push((net, s.finished_span(5), s.level(5)))), Job::Done);
        let first_main = order.iter().position(|o| o.0 == Net::Main).unwrap();
        assert!(order[..first_main].iter().any(|o| o.1.contains(&5)) && first_main <= 5, "{first_main}"); // playable long before the main model
        assert!(order[1].1.contains(&5), "{:?}", order[1]); // after two scout chunks
        assert!((0..15).all(|k| s.level(k) == 2));
        assert_eq!(order.iter().filter(|o| o.2 == 2).count() > 0, true);
    }

    #[test]
    fn the_segment_being_played_is_refined_last() {
        for q in [Quality::High, Quality::Best] {
            for at in [0, 5, 13, 14] { // also where nothing comes after it
                let mut s = Separator::with_scout(song(60), q, true);
                let playing = s.chunks_of(at);
                let mut main = vec![];
                drive(&mut s, at, true, |_, net, c| if net == Net::Main { main.push(c) });
                let (others, last) = main.split_at(main.len() - playing.len());
                assert!(others.iter().all(|c| !playing.contains(c)) && last.iter().all(|c| playing.contains(c)), "{q:?} at {at}: {main:?}");
                if at == 5 { assert_eq!(main[0], playing.end); } // and it goes on right after it
            }
        }
    }

    #[test]
    fn without_the_main_model_the_scout_goes_on_and_then_waits() {
        let mut s = Separator::with_scout(song(30), Quality::Best, true);
        assert_eq!(drive(&mut s, 0, false, |_, net, _| assert_eq!(net, Net::Scout)), Job::Wait);
        assert!((0..s.segments()).all(|k| s.level(k) == 1));
        assert_eq!(drive(&mut s, 0, true, |_, _, _| {}), Job::Done);
        let mut fast = Separator::with_scout(song(30), Quality::Fast, true);
        assert_eq!(drive(&mut fast, 0, false, |_, _, _| {}), Job::Done); // Fast never waits for it
        assert_eq!(Separator::with_scout(vec![], Quality::High, true).next_job(0, true), Job::Done);
    }

    #[test]
    fn a_refined_song_is_the_weighted_mix_and_every_step_before_it_is_free_of_jumps() {
        let mix = song(30);
        for q in [Quality::High, Quality::Best] {
            let mut s = Separator::with_scout(mix.clone(), q, true);
            let mut file = mix.clone();
            let natural = mix.windows(3).map(|w| (w[2] - w[0]).abs()).fold(0f32, f32::max);
            drive(&mut s, 2, true, |s, net, c| {
                let t = s.touched(net, c);
                for k in t[0].saturating_sub(1)..=(t[t.len() - 1] + 1).min(s.segments() - 1) {
                    if s.segment_done(k) { let r = s.render(k); file[k * STEP * 2..][..r.len()].copy_from_slice(&r); }
                }
                for k in 1..s.segments() { // at every segment edge the wave goes on
                    let e = k * STEP * 2;
                    for ch in 0..2 { assert!((file[e + ch] - file[e + ch - 2]).abs() <= natural * 1.5, "{q:?} edge {k}"); }
                }
            });
            // main finds 0.5 of the sound, the scout 0.25 * 1.009
            let left = 1.0 - (0.5 * (1.0 - SCOUT_SHARE) + 0.25 * 1.009 * SCOUT_SHARE);
            let worst = file.iter().zip(&mix).fold(0f32, |m, (o, x)| m.max((o - left * x).abs()));
            assert!(worst < 2e-3, "{q:?} {worst}");
        }
    }
}
