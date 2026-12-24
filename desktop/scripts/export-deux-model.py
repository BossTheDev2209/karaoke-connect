"""Makes mel-deux-vocals-dml-v1.onnx, the main model of the Ultimate vocal level.

  python export-deux-model.py <becruily_deux.ckpt> <Music-Source-Separation-Training folder> <out.onnx>

Checkpoint: https://huggingface.co/becruily/mel-band-roformer-deux (CC BY-NC 4.0). Model code: https://github.com/ZFTurbo/Music-Source-Separation-Training (MIT).
Needs torch, onnx, onnxruntime, einops, rotary-embedding-torch, beartype and librosa.
Vocals stem only, 801 frames, names and layout as mel-inst-dml-v1.onnx: spec -> vocals, both [1,2050,801,2], STFT outside.
"""
import hashlib, os, sys
import numpy as np, onnx, torch
from einops import rearrange, pack, unpack
from onnxruntime.transformers.float16 import convert_float_to_float16

ckpt, code, out = sys.argv[1:4]
sys.path.insert(0, code)
from models.bs_roformer.mel_band_roformer import MelBandRoformer
from models.bs_roformer import attend

# time attention is frames x frames for every band at once (13 s: 60*8*1301*1301); same result 6 bands at a time, a tenth of the memory
def sliced(self, q, k, v):
    f = torch.nn.functional.scaled_dot_product_attention
    if q.shape[-2] < 200: return f(q, k, v)
    return torch.cat([f(*x) for x in zip(q.split(6), k.split(6), v.split(6))])
attend.Attend.forward = sliced

def build(ckpt):
    m = MelBandRoformer(dim=256, depth=12, stereo=True, num_stems=2, time_transformer_depth=1, freq_transformer_depth=1,
        num_bands=60, dim_head=64, heads=8, attn_dropout=0., ff_dropout=0., flash_attn=True, dim_freqs_in=1025, sample_rate=44100,
        stft_n_fft=2048, stft_hop_length=441, stft_win_length=2048, stft_normalized=False, mask_estimator_depth=2)
    sd = torch.load(ckpt, map_location="cpu", weights_only=True)
    sd = sd.get("state_dict", sd)
    m.load_state_dict({k: v.float() for k, v in sd.items()}, strict=True)
    return m.eval()

class Core(torch.nn.Module):
    """MelBandRoformer.forward without STFT/iSTFT; complex numbers as a last axis of 2, scatter_add as a MatMul."""
    def __init__(s, m):
        super().__init__(); s.m = m
        A = torch.zeros(2050, len(m.freq_indices)); A[m.freq_indices, torch.arange(len(m.freq_indices))] = 1
        s.register_buffer("A", A)
        s.register_buffer("den", m.num_bands_per_freq.repeat_interleave(2).float().clamp(min=1e-8)[:, None, None])
    def forward(s, spec):
        m = s.m
        x = rearrange(spec.index_select(1, m.freq_indices), 'b f t c -> b t (f c)')
        x = m.band_split(x)
        for tt, ft in m.layers:
            x = rearrange(x, 'b t f d -> b f t d'); x, ps = pack([x], '* t d'); x = tt(x); x, = unpack(x, ps, '* t d')
            x = rearrange(x, 'b f t d -> b t f d'); x, ps = pack([x], '* f d'); x = ft(x); x, = unpack(x, ps, '* f d')
        out = []
        for fn in m.mask_estimators:
            k = rearrange(fn(x)[0], 't (f c) -> f (t c)', c=2)
            mask = (s.A @ k).reshape(2050, spec.shape[2], 2) / s.den
            re, im = spec[0, ..., 0], spec[0, ..., 1]; mr, mi = mask[..., 0], mask[..., 1]
            out.append(torch.stack([re * mr - im * mi, re * mi + im * mr], -1))
        return torch.stack(out)[None]

class Vocals(torch.nn.Module):
    def __init__(s, core):
        super().__init__(); s.c = core; k = torch.ones(1, 2050, 1, 1); k[:, :2] = 0; s.register_buffer("dc", k)  # zero_dc, as the model does
    def forward(s, spec): return s.c(spec)[:, 0] * s.dc

m = build(ckpt); del m.mask_estimators[1]
core = Core(m).eval().requires_grad_(False)
full = out + ".fp32"
torch.onnx.export(Vocals(core).eval(), (torch.randn(1, 2050, 801, 2) * 0.1,), full, input_names=["spec"], output_names=["vocals"],
                  opset_version=17, dynamo=False, do_constant_folding=True)
f = convert_float_to_float16(onnx.load(full), keep_io_types=True, disable_shape_infer=True)
# RMSNorm's eps lands on an FP16 subnormal that the card flushes to 0: digital silence then gives 0/0. Smallest normal value instead.
for n in f.graph.node:
    if n.op_type == "Constant" and n.attribute[0].t.data_type == onnx.TensorProto.FLOAT16:
        v = onnx.numpy_helper.to_array(n.attribute[0].t)
        if v.size == 1 and 0 < abs(float(v.reshape(-1)[0])) < 6.104e-5:
            n.attribute[0].t.CopyFrom(onnx.numpy_helper.from_array(np.full(v.shape, 6.104e-5, np.float16)))
onnx.save(f, out); os.remove(full)
print(hashlib.sha256(open(out, "rb").read()).hexdigest(), os.path.getsize(out))
