"""장면별 가장 나쁜 프레임: python worst.py <이름> [개수]"""
import os, sys, glob, numpy as np, cv2
ROOT = os.path.dirname(os.path.abspath(__file__))
tag = sys.argv[1]; k = int(sys.argv[2]) if len(sys.argv) > 2 else 2
def psnr(a, b):
    m = np.mean((a.astype(np.float32) - b.astype(np.float32)) ** 2)
    return 99.0 if m == 0 else 10 * np.log10(255 * 255 / m)
for sc in sorted(os.listdir(os.path.join(ROOT, 'out', tag))):
    r = []
    for f in glob.glob(os.path.join(ROOT, 'out', tag, sc, '*_*.png')):
        A, T = map(int, os.path.basename(f)[:-4].split('_'))
        r.append((psnr(cv2.imread(f), cv2.imread(os.path.join(ROOT, os.environ.get('SC', 'scenes'), sc, 'truth_%04d.png' % T))), A, T))
    r.sort()
    print(sc, ' '.join('%d_%d:%.1f' % (a, t, p) for p, a, t in r[:k]))
