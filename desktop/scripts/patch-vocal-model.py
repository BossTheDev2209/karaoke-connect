"""Makes aaatmy/roformer-instrumental-ft's FP16 model run on DirectML.

  pip install onnx==1.24.0
  python patch-vocal-model.py mel_roformer_inst_ft_fp16.onnx mel-inst-dml-v1.onnx

Its one ScatterElements(add) node has no FP16 kernel outside CUDA, so that node alone runs in FP32.
"""
import sys

import onnx
from onnx import TensorProto, helper

model = onnx.load(sys.argv[1])
nodes, k = [], 0
for n in model.graph.node:
    if n.op_type != "ScatterElements":
        nodes.append(n)
        continue
    for i in (0, 2):  # data and updates; input 1 is the integer index
        cast = f"{n.input[i]}_f32_{k}"
        nodes.append(helper.make_node("Cast", [n.input[i]], [cast], to=TensorProto.FLOAT, name=f"kc_cast_{k}"))
        n.input[i] = cast
        k += 1
    out = n.output[0]
    n.output[0] = out + "_f32"
    nodes += [n, helper.make_node("Cast", [out + "_f32"], [out], to=TensorProto.FLOAT16, name=f"kc_cast_{k}")]
    k += 1
assert k == 3, "expected exactly one ScatterElements node"
del model.graph.node[:]
model.graph.node.extend(nodes)
onnx.save(model, sys.argv[2])
