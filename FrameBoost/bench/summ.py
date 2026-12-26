"""빠른 요약 채점(병렬, PSNR만): python summ.py 이름1 이름2 ..."""
import os, sys, glob, numpy as np, cv2
from multiprocessing import Pool
ROOT = os.path.dirname(os.path.abspath(__file__))
SC = os.environ.get('SC') or ('scenes_s' if os.environ.get('FAST') else 'scenes')

def one(job):
    tag, sc, f = job
    A, T = map(int, os.path.basename(f)[:-4].split('_'))
    a = cv2.imread(f).astype(np.float32); b = cv2.imread(os.path.join(ROOT, SC, sc, 'truth_%04d.png' % T)).astype(np.float32)
    m = float(np.mean((a - b) ** 2))
    return tag, sc, 99.0 if m == 0 else 10 * np.log10(255 * 255 / m)

if __name__ == '__main__':
    jobs = []
    for t in sys.argv[1:]:
        for sc in sorted(os.listdir(os.path.join(ROOT, 'out', t))):
            jobs += [(t, sc, f) for f in glob.glob(os.path.join(ROOT, 'out', t, sc, '*_*.png'))]
    with Pool(max(2, os.cpu_count() - 1)) as p:
        res = p.map(one, jobs, chunksize=16)
    for t in sys.argv[1:]:
        d = {}
        for tt, sc, v in res:
            if tt == t: d.setdefault(sc, []).append(v)
        m = {sc: float(np.mean(v)) for sc, v in d.items()}
        print('%-8s %s  avg %.2f' % (t, ' '.join('%s %.2f' % (sc, m[sc]) for sc in sorted(m)), np.mean(list(m.values()))), flush=True)
