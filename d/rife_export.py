"""RIFE 4.16 lite(ONNX) -> WebGL용 가중치 파일 + 검증용 정답 출력.
사용: python rife_export.py <rife_v2/rife_v4.16_lite.onnx> <출력폴더>
 - rife416l.bin : float16 가중치(합성곱마다 [가중치, 편향]), 잔차 블록의 beta는 가중치/편향에 미리 곱해 둠
 - rife416l.json: 층 목록(이름, 모양, 오프셋)
 - ref_*.bin   : 검증용(장면 walk 50/60, 960x544, t=0.5) 입력 그림과 신경망 움직임(4ch)/섞는 비율(1ch) float32
"""
import os, sys, json, numpy as np, onnx, cv2, onnxruntime as ort
from onnx import numpy_helper, helper, TensorProto
src, outd = sys.argv[1], sys.argv[2]
os.makedirs(outd, exist_ok=True)
m = onnx.load(src); g = m.graph
W = {t.name: numpy_helper.to_array(t) for t in g.initializer}
consts = {}
for n in g.node:
    if n.op_type == 'Constant':
        for a in n.attribute:
            if a.name == 'value':
                consts[n.output[0]] = numpy_helper.to_array(a.t)
for b in range(4):
    for k in ('Constant', 'Constant_1', 'Constant_2'):
        nm = '/block%d/%s_output_0' % (b, k)
        if nm in consts: print(nm, consts[nm].tolist())
for nm in ('/Constant_98_output_0', '/Constant_99_output_0'):
    if nm in consts: print(nm, consts[nm].tolist())

layers, blob, off = [], [], 0
def add(name, w, b, kind):
    global off
    w = w.astype(np.float32); b = b.astype(np.float32)
    layers.append({'name': name, 'kind': kind, 'shape': list(w.shape), 'w': off, 'b': off + w.size})
    blob.append(w.ravel()); blob.append(b.ravel()); off += w.size + b.size
beta = {}
for n in g.node:
    if n.op_type == 'Mul' and '/convblock/' in n.name and n.input[1] in W:
        beta[n.name.rsplit('/Mul', 1)[0]] = W[n.input[1]].reshape(-1)
for n in g.node:
    if n.op_type in ('Conv', 'ConvTranspose'):
        w, b = W[n.input[1]], W[n.input[2]]
        name = n.name.rsplit('/', 1)[0]
        base = name.rsplit('/conv', 1)[0] if '/convblock/' in name else None
        if base and base in beta:
            s = beta[base]; w = w * s[:, None, None, None]; b = b * s
        attrs = {a.name: helper.get_attribute_value(a) for a in n.attribute}
        add(name, w, b, n.op_type + ('_s2' if attrs.get('strides') == [2, 2] else ''))
allw = np.concatenate(blob).astype(np.float16)
allw.tofile(os.path.join(outd, 'rife416l.bin'))
json.dump({'layers': layers, 'count': int(off)}, open(os.path.join(outd, 'rife416l.json'), 'w'), indent=0)
print('layers', len(layers), 'params', off, 'beta blocks', len(beta))
for L in layers: print(L['kind'], L['name'], L['shape'])

# 검증용 정답
for nm in ('/Add_5_output_0', '/Sigmoid_output_0'):
    m.graph.output.append(helper.make_tensor_value_info(nm, TensorProto.FLOAT, None))
sess = ort.InferenceSession(m.SerializeToString(), providers=['CPUExecutionProvider'])
R = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'scenes', 'walk')
def ld(i):
    im = cv2.imread(os.path.join(R, 'truth_%04d.png' % i))
    im = cv2.copyMakeBorder(im, 0, 4, 0, 0, cv2.BORDER_REPLICATE)  # 960x544
    return cv2.cvtColor(im, cv2.COLOR_BGR2RGB).astype(np.float32).transpose(2, 0, 1) / 255
a, b = ld(50), ld(60)
x = np.concatenate([a, b, np.full((1, 544, 960), 0.5, np.float32)])[None]
out, fl, mk = sess.run(None, {sess.get_inputs()[0].name: x})
a.tofile(os.path.join(outd, 'ref_a.bin')); b.tofile(os.path.join(outd, 'ref_b.bin'))
fl[0].astype(np.float32).tofile(os.path.join(outd, 'ref_flow.bin')); mk[0].astype(np.float32).tofile(os.path.join(outd, 'ref_mask.bin'))
print('ref flow range', fl.min(), fl.max(), 'mask', mk.min(), mk.max(), fl.shape, mk.shape)
