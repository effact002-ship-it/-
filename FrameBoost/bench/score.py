"""보간 결과를 정답과 비교. 기준: 원본처럼 앞 그림 유지(hold), 단순 섞기(blend)."""
import os, sys, glob
import numpy as np, cv2
ROOT = os.path.dirname(os.path.abspath(__file__))
tag = sys.argv[1] if len(sys.argv) > 1 else 'cur'
SC = 'scenes_s' if os.environ.get('FAST') else 'scenes'

def psnr(a, b):
    m = np.mean((a.astype(np.float32) - b.astype(np.float32)) ** 2)
    return 99.0 if m == 0 else 10 * np.log10(255 * 255 / m)

def edge_err(a, b):
    """선(윤곽선) 품질: 정답 윤곽선 주변에서의 평균 오차(작을수록 좋음)"""
    g = cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
    e = cv2.dilate((cv2.Canny(g, 60, 150) > 0).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    d = np.abs(a.astype(np.float32) - b.astype(np.float32)).mean(axis=2)
    return float(d[e].mean()) if e.any() else 0.0

def tr(sc, i): return cv2.imread(os.path.join(ROOT, SC, sc, 'truth_%04d.png' % i))

rows = []
for sc in sorted(os.listdir(os.path.join(ROOT, 'out', tag))):
    d = os.path.join(ROOT, 'out', tag, sc)
    draws = list(map(int, open(os.path.join(ROOT, SC, sc, 'meta.txt')).read().split()))
    nxt = {draws[i]: draws[i + 1] for i in range(len(draws) - 1)}
    P, H, Bl, E, EH = [], [], [], [], []
    for f in sorted(glob.glob(os.path.join(d, '*_*.png'))):
        A, T = map(int, os.path.basename(f)[:-4].split('_'))
        B = nxt[A]; t = (T - A) / (B - A)
        out = cv2.imread(f); gt = tr(sc, T); a = tr(sc, A); b = tr(sc, B)
        blend = cv2.addWeighted(a, 1 - t, b, t, 0)
        P.append(psnr(out, gt)); H.append(psnr(a, gt)); Bl.append(psnr(blend, gt))
        E.append(edge_err(out, gt)); EH.append(edge_err(a, gt))
    rows.append((sc, np.mean(P), np.mean(H), np.mean(Bl), np.mean(E), np.mean(EH), np.min(P)))
print('%-7s %7s %7s %7s %7s %7s %7s' % ('scene', 'interp', 'hold', 'blend', 'edgeE', 'edgeH', 'worst'))
for r in rows: print('%-7s %7.2f %7.2f %7.2f %7.2f %7.2f %7.2f' % r)
print('평균 interp %.2f / hold %.2f' % (np.mean([r[1] for r in rows]), np.mean([r[2] for r in rows])))
