"""RIFE(ONNX, vs-mlrt rife_v2 형식: 입력 [A(3), B(3), t(1)]) 시험대.
사용: python rife_bench.py <모델.onnx> <태그> [축소배율=1]
결과는 out/<태그>/<장면>/A_T.png (score.py / summ.py 로 채점). 축소배율 2면 절반 해상도로 추론 후 확대.
"""
import os, sys, time, numpy as np, cv2, onnxruntime as ort
ROOT = os.path.dirname(os.path.abspath(__file__))
model, tag = sys.argv[1], sys.argv[2]
div = float(sys.argv[3]) if len(sys.argv) > 3 else 1.0
SC = os.environ.get('SC', 'scenes')
KS = [float(x) for x in os.environ.get('KS', '0.25,0.5,0.75').split(',')]
scenes = (os.environ.get('SCENES') or 'pan,walk,face,enter,door,effect').split(',')
prov = ['DmlExecutionProvider', 'CPUExecutionProvider'] if os.environ.get('CPU') is None else ['CPUExecutionProvider']
sess = ort.InferenceSession(model, providers=prov)
inp = sess.get_inputs()[0].name

def prep(img, w, h):
    if (w, h) != (img.shape[1], img.shape[0]):
        img = cv2.resize(img, (w, h), interpolation=cv2.INTER_AREA)
    x = cv2.cvtColor(img, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    ph, pw = (64 - h % 64) % 64, (64 - w % 64) % 64
    x = np.pad(x, ((0, ph), (0, pw), (0, 0)), mode='edge')
    return x.transpose(2, 0, 1)

times = []
for sc in scenes:
    draws = list(map(int, open(os.path.join(ROOT, SC, sc, 'meta.txt')).read().split()))
    od = os.path.join(ROOT, 'out', tag, sc); os.makedirs(od, exist_ok=True)
    for A, B in zip(draws[:-1], draws[1:]):
        ia = cv2.imread(os.path.join(ROOT, SC, sc, 'truth_%04d.png' % A)); ib = cv2.imread(os.path.join(ROOT, SC, sc, 'truth_%04d.png' % B))
        H, W = ia.shape[:2]; w, h = int(round(W / div)), int(round(H / div))
        xa, xb = prep(ia, w, h), prep(ib, w, h)
        step = B - A
        for k in sorted(set(min(step - 1, max(1, round(step * f))) for f in KS)):
            t = k / step
            x = np.concatenate([xa, xb, np.full((1,) + xa.shape[1:], t, np.float32)], 0)[None]
            t0 = time.perf_counter(); y = sess.run(None, {inp: x})[0][0]; times.append(time.perf_counter() - t0)
            y = y[:, :h, :w].transpose(1, 2, 0)
            out = cv2.cvtColor(np.clip(y * 255 + 0.5, 0, 255).astype(np.uint8), cv2.COLOR_RGB2BGR)
            if (w, h) != (W, H):
                out = cv2.resize(out, (W, H), interpolation=cv2.INTER_CUBIC)
            cv2.imwrite(os.path.join(od, '%d_%d.png' % (A, A + k)), out)
ms = sorted(times[3:]) or times
print('%s done, 장당 %.1fms (중앙값, %dx%d)' % (tag, 1000 * ms[len(ms) // 2], w, h), flush=True)
