"""RIFE를 '움직임 추정기'로만 쓰는 방식 검증.
그림 쌍마다 t=0.5에서 한 번만 신경망을 돌려 중간 시점 움직임(F0: 중간->A, F1: 중간->B)과 섞는 비율(M)을 얻고,
다른 시점 t는 움직임을 비례로 늘이거나 줄여(F0*2t, F1*2(1-t)) 가볍게 합성한다.
사용: python flowtest.py <rife_v2 모델> <태그> [신경망 해상도 배율=1]
"""
import os, sys, time, numpy as np, cv2, onnx, onnxruntime as ort
from onnx import helper, TensorProto
ROOT = os.path.dirname(os.path.abspath(__file__))
src, tag = sys.argv[1], sys.argv[2]
div = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
mode = os.environ.get('MODE', 'lin')
m = onnx.load(src)
for n in ('/Add_5_output_0', '/Sigmoid_output_0'):
    m.graph.output.append(helper.make_tensor_value_info(n, TensorProto.FLOAT, None))
sess = ort.InferenceSession(m.SerializeToString(), providers=['DmlExecutionProvider', 'CPUExecutionProvider'])
inp = sess.get_inputs()[0].name

def prep(img, w, h):
    if (w, h) != (img.shape[1], img.shape[0]):
        img = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    x = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    ph, pw = (64 - h % 64) % 64, (64 - w % 64) % 64
    return np.pad(x, ((0, ph), (0, pw), (0, 0)), mode='edge').transpose(2, 0, 1)

def warp(img, fx, fy):
    H, W = fx.shape
    gx, gy = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))
    return cv2.remap(img, gx + fx, gy + fy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

times = []
for sc in (os.environ.get('SCENES') or 'pan,walk,face,enter,door,effect').split(','):
    draws = list(map(int, open(os.path.join(ROOT, 'scenes', sc, 'meta.txt')).read().split()))
    od = os.path.join(ROOT, 'out', tag, sc); os.makedirs(od, exist_ok=True)
    for A, B in zip(draws[:-1], draws[1:]):
        ia = cv2.imread(os.path.join(ROOT, 'scenes', sc, 'truth_%04d.png' % A)); ib = cv2.imread(os.path.join(ROOT, 'scenes', sc, 'truth_%04d.png' % B))
        H, W = ia.shape[:2]; w, h = int(round(W / div)), int(round(H / div))
        x = np.concatenate([prep(ia, w, h), prep(ib, w, h), np.full((1, (h + 63) // 64 * 64, (w + 63) // 64 * 64), 0.5, np.float32)], 0)[None]
        t0 = time.perf_counter(); _, fl, mk = sess.run(None, {inp: x}); times.append(time.perf_counter() - t0)
        fl = fl[0][:, :h, :w]; mk = mk[0, 0, :h, :w]
        sx, sy = W / w, H / h
        up = lambda a: cv2.resize(a, (W, H), interpolation=cv2.INTER_LINEAR) if (w, h) != (W, H) else a
        F0x, F0y, F1x, F1y = up(fl[0]) * sx, up(fl[1]) * sy, up(fl[2]) * sx, up(fl[3]) * sy
        M = up(mk)
        fa, fb = ia.astype(np.float32), ib.astype(np.float32)
        step = B - A
        for k in (round(step * 0.25), round(step * 0.5), round(step * 0.75)):
            t = k / step
            a = warp(fa, F0x * 2 * t, F0y * 2 * t); b = warp(fb, F1x * 2 * (1 - t), F1y * 2 * (1 - t))
            if mode == 'lin':
                wa = (1 - t) * M; wb = t * (1 - M)
                wa = wa / np.maximum(wa + wb, 1e-6)
            else:
                wa = M
            out = a * wa[..., None] + b * (1 - wa[..., None])
            cv2.imwrite(os.path.join(od, '%d_%d.png' % (A, A + k)), np.clip(out + 0.5, 0, 255).astype(np.uint8))
ms = sorted(times[3:]) or times
print('%s done, 신경망 %.1fms (%dx%d)' % (tag, 1000 * ms[len(ms) // 2], w, h), flush=True)
