//! STFT, inverse STFT and overlap-add around the vocal model. The model only maps one 8 s spectrogram
//! to the vocal spectrogram; these constants are fixed by its export.
use realfft::{num_complex::Complex32, ComplexToReal, RealFftPlanner, RealToComplex};
use std::sync::Arc;

pub const SAMPLE_RATE: u32 = 44_100;
pub const N_FFT: usize = 2048;
pub const HOP: usize = 441;
pub const CHUNK: usize = 352_800;
pub const FRAMES: usize = CHUNK / HOP + 1;
pub const BINS: usize = N_FFT / 2 + 1;
/// Length of one model input/output: [1, BINS * 2 channels, FRAMES, re/im].
pub const SPEC_LEN: usize = BINS * 2 * FRAMES * 2;
/// One segment: half a chunk, 4 s.
pub const STEP: usize = CHUNK / 2;
/// 10 ms.
pub const FADE: usize = 441;

/// How much neighbouring chunks overlap. The model is the same; more overlap means more passes per sample.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub enum Quality { Fast, #[default] High, Best }

impl Quality {
    /// Samples between the starts of two neighbouring chunks.
    pub fn hop(self) -> usize { match self { Self::Fast => CHUNK * 7 / 8, Self::High => CHUNK / 2, Self::Best => CHUNK / 4 } }
    pub fn name(self) -> &'static str { match self { Self::Fast => "fast", Self::High => "high", Self::Best => "best" } }
    pub fn parse(s: &str) -> Option<Self> { [Self::Fast, Self::High, Self::Best].into_iter().find(|q| q.name() == s) }
}

struct Stft { fwd: Arc<dyn RealToComplex<f32>>, inv: Arc<dyn ComplexToReal<f32>>, win: Vec<f32> }

impl Stft {
    fn new() -> Self {
        let mut p = RealFftPlanner::new();
        let win = (0..N_FFT).map(|i| 0.5 - 0.5 * (std::f32::consts::TAU * i as f32 / N_FFT as f32).cos()).collect();
        Self { fwd: p.plan_fft_forward(N_FFT), inv: p.plan_fft_inverse(N_FFT), win }
    }

    /// Writes channel `ch` of one chunk into the packed spectrogram (bin index = 2 * freq + channel).
    fn forward(&self, x: &[f32], ch: usize, spec: &mut [f32]) {
        let pad = N_FFT / 2;
        let at = |i: isize| { // reflect padding, as torch.stft(center=True)
            let n = x.len() as isize;
            let i = if i < 0 { -i } else if i >= n { 2 * (n - 1) - i } else { i };
            x[i as usize]
        };
        let mut buf = self.fwd.make_input_vec();
        let mut out = self.fwd.make_output_vec();
        for t in 0..FRAMES {
            let start = (t * HOP) as isize - pad as isize;
            for (i, b) in buf.iter_mut().enumerate() { *b = at(start + i as isize) * self.win[i]; }
            self.fwd.process(&mut buf, &mut out).expect("fixed FFT sizes");
            for (f, c) in out.iter().enumerate() {
                let o = ((2 * f + ch) * FRAMES + t) * 2;
                spec[o] = c.re;
                spec[o + 1] = c.im;
            }
        }
    }

    fn inverse(&self, spec: &[f32], ch: usize) -> Vec<f32> {
        let pad = N_FFT / 2;
        let mut out = vec![0f32; CHUNK + N_FFT];
        let mut norm = vec![0f32; CHUNK + N_FFT];
        let mut buf = self.inv.make_input_vec();
        let mut frame = self.inv.make_output_vec();
        for t in 0..FRAMES {
            for (f, c) in buf.iter_mut().enumerate() {
                let o = ((2 * f + ch) * FRAMES + t) * 2;
                *c = Complex32::new(spec[o], spec[o + 1]);
            }
            buf[0] = Complex32::new(0.0, 0.0); // the model's DC bin is not trained
            buf[BINS - 1].im = 0.0;
            self.inv.process(&mut buf, &mut frame).expect("fixed FFT sizes");
            for i in 0..N_FFT {
                out[t * HOP + i] += frame[i] * self.win[i] / N_FFT as f32;
                norm[t * HOP + i] += self.win[i] * self.win[i];
            }
        }
        (0..CHUNK).map(|i| out[pad + i] / norm[pad + i].max(1e-8)).collect()
    }
}

/// One song being separated chunk by chunk, in any order. A segment (one `STEP`) is final once every
/// chunk that overlaps it is done, so playback can use the finished parts while the rest is still running.
pub struct Separator {
    mix: Vec<f32>,
    n: usize,
    hop: usize,
    stft: Stft,
    vocals: Vec<f32>,
    weight: Vec<f32>,
    done: Vec<bool>,
}

impl Separator {
    /// `mix` is interleaved stereo. High quality.
    #[cfg(test)]
    pub fn new(mix: Vec<f32>) -> Self { Self::with_quality(mix, Quality::High) }

    pub fn with_quality(mix: Vec<f32>, q: Quality) -> Self {
        let n = mix.len() / 2;
        let hop = q.hop();
        // the first chunk starts CHUNK - hop early, so the first samples are covered by every chunk that overlaps them
        let chunks = if n == 0 { 0 } else { (n + CHUNK - hop).div_ceil(hop) };
        Self { vocals: vec![0f32; n * 2], weight: vec![0f32; n], done: vec![false; chunks], stft: Stft::new(), mix, n, hop }
    }

    /// Where chunk `c` starts in the song; it can begin before the song does.
    pub fn chunk_start(&self, c: usize) -> isize { (c * self.hop) as isize - (CHUNK - self.hop) as isize }

    /// The chunks that overlap segment `k`.
    pub fn chunks_of(&self, k: usize) -> std::ops::Range<usize> {
        let (a, b) = (k * STEP, ((k + 1) * STEP).min(self.n));
        (a / self.hop)..(b + CHUNK - self.hop).div_ceil(self.hop)
    }

    pub fn samples(&self) -> usize { self.n }
    pub fn mix(&self) -> &[f32] { &self.mix[..self.n * 2] }
    pub fn segments(&self) -> usize { self.n.div_ceil(STEP) }
    pub fn chunks_done(&self) -> &[bool] { &self.done }

    /// The segment holding second `at`; past the end it is the last one.
    pub fn segment_at(&self, at: f64) -> usize {
        ((at * SAMPLE_RATE as f64) as usize / STEP).min(self.segments().saturating_sub(1))
    }

    /// `model` maps a mix spectrogram to the vocal spectrogram, both `SPEC_LEN` long.
    pub fn run_chunk(&mut self, c: usize, model: impl FnOnce(Vec<f32>) -> Result<Vec<f32>, String>) -> Result<(), String> {
        if self.done[c] { return Ok(()); }
        let (n, start) = (self.n, self.chunk_start(c));
        let mix = &self.mix;
        let sample = |i: usize, ch: usize| {
            let p = start + i as isize;
            if p < 0 || p >= n as isize { 0.0 } else { mix[p as usize * 2 + ch] }
        };
        let mut spec = vec![0f32; SPEC_LEN];
        for ch in 0..2 {
            let x: Vec<f32> = (0..CHUNK).map(|i| sample(i, ch)).collect();
            self.stft.forward(&x, ch, &mut spec);
        }
        let out = model(spec)?;
        if out.len() != SPEC_LEN || !out.iter().all(|v| v.is_finite()) {
            return Err("the vocal model returned an invalid result".into());
        }
        // a triangle that peaks mid-chunk; quality Fast is flat in the middle and fades over the one-second overlap
        let ov = CHUNK - self.hop;
        for ch in 0..2 {
            for (i, v) in self.stft.inverse(&out, ch).into_iter().enumerate() {
                let p = start + i as isize;
                if p < 0 || p >= n as isize { continue; }
                let w = (i + 1).min(CHUNK - i).min(ov) as f32 / ov as f32;
                self.vocals[p as usize * 2 + ch] += v * w;
                if ch == 0 { self.weight[p as usize] += w; }
            }
        }
        self.done[c] = true;
        Ok(())
    }

    /// The chunk to run next: the first missing one from the playhead's segment on, then the gaps before it.
    /// `None` when every chunk is done.
    pub fn next_chunk(&self, playhead_segment: usize) -> Option<usize> {
        let s = self.chunks_of(playhead_segment.min(self.segments().saturating_sub(1))).start.min(self.done.len());
        (s..self.done.len()).chain(0..s).find(|&c| !self.done[c])
    }

    /// Segment `k` needs every chunk that overlaps it.
    pub fn segment_done(&self, k: usize) -> bool { self.chunks_of(k).all(|c| self.done[c]) }

    /// The run of finished segments that holds `seg`; empty if `seg` itself is not finished.
    pub fn finished_span(&self, seg: usize) -> std::ops::Range<usize> {
        if seg >= self.segments() || !self.segment_done(seg) { return seg..seg; }
        let a = (0..seg).rev().take_while(|&k| self.segment_done(k)).last().unwrap_or(seg);
        let b = (seg + 1..self.segments()).take_while(|&k| self.segment_done(k)).last().unwrap_or(seg) + 1;
        a..b
    }

    /// Samples (interleaved) of finished segment `k` as they should be in the file now. Where a neighbour is not
    /// finished the instrumental fades in over `FADE` samples from the original, so the switch does not click;
    /// once the neighbour is finished, render again to take the fade out.
    pub fn render(&self, k: usize) -> Vec<f32> {
        let (a, b) = (k * STEP, ((k + 1) * STEP).min(self.n));
        let left = k > 0 && !self.segment_done(k - 1);
        let right = k + 1 < self.segments() && !self.segment_done(k + 1);
        (a * 2..b * 2).map(|i| {
            let p = i / 2;
            let inst = self.mix[i] - self.vocals[i] / self.weight[p];
            let mut g = 1f32;
            if left { g = g.min((p - a) as f32 / FADE as f32); }
            if right { g = g.min((b - 1 - p) as f32 / FADE as f32); }
            if g >= 1.0 { inst } else { self.mix[i] + g * (inst - self.mix[i]) }
        }).collect()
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
        assert_eq!(s.done.len(), 5);
        assert_eq!(s.next_chunk(0), Some(0)); // start of the song
        s.done[0] = true;
        s.done[1] = true;
        assert_eq!(s.next_chunk(0), Some(2));
        assert_eq!(s.next_chunk(3), Some(3)); // after a seek forward
        s.done[3] = true;
        s.done[4] = true;
        assert_eq!(s.next_chunk(3), Some(2)); // wrap to the gap
        assert_eq!(s.next_chunk(99), Some(2)); // past the end is the same as at the end
        s.done[2] = true;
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
}
