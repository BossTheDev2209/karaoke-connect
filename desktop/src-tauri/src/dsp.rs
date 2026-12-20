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
const STEP: usize = CHUNK / 2;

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

/// Interleaved stereo in, interleaved stereo out with the vocals subtracted.
/// `model` maps a mix spectrogram to the vocal spectrogram, both `SPEC_LEN` long.
pub fn remove_vocals(
    mix: &[f32],
    mut model: impl FnMut(Vec<f32>) -> Result<Vec<f32>, String>,
    mut progress: impl FnMut(f32),
) -> Result<Vec<f32>, String> {
    let n = mix.len() / 2;
    let stft = Stft::new();
    let mut vocals = vec![0f32; n * 2];
    let mut weight = vec![0f32; n];
    let chunks = n.div_ceil(STEP) + 1;
    for c in 0..chunks {
        // the first chunk starts half a chunk early, so every sample is covered twice
        let start = c as isize * STEP as isize - STEP as isize;
        let sample = |i: usize, ch: usize| {
            let p = start + i as isize;
            if p < 0 || p >= n as isize { 0.0 } else { mix[p as usize * 2 + ch] }
        };
        let mut spec = vec![0f32; SPEC_LEN];
        for ch in 0..2 {
            let x: Vec<f32> = (0..CHUNK).map(|i| sample(i, ch)).collect();
            stft.forward(&x, ch, &mut spec);
        }
        let out = model(spec)?;
        if out.len() != SPEC_LEN || !out.iter().all(|v| v.is_finite()) {
            return Err("the vocal model returned an invalid result".into());
        }
        for ch in 0..2 {
            for (i, v) in stft.inverse(&out, ch).into_iter().enumerate() {
                let p = start + i as isize;
                if p < 0 || p >= n as isize { continue; }
                let w = (i + 1).min(CHUNK - i) as f32 / STEP as f32;
                vocals[p as usize * 2 + ch] += v * w;
                if ch == 0 { weight[p as usize] += w; }
            }
        }
        progress((c + 1) as f32 / chunks as f32);
    }
    Ok((0..n * 2).map(|i| mix[i] - vocals[i] / weight[i / 2]).collect())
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
}
