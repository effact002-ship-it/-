"""자막 띠(화면 아래 25%)만 따로 PSNR: python subscore.py 태그..."""
import os, sys, glob, cv2, numpy as np
ROOT = os.path.dirname(os.path.abspath(__file__)); SC = os.environ.get('SC', 'scenes_sub')
for tag in sys.argv[1:]:
    res = []
    for sc in sorted(os.listdir(os.path.join(ROOT, 'out', tag))):
        e = []
        for f in glob.glob(os.path.join(ROOT, 'out', tag, sc, '*_*.png')):
            A, T = map(int, os.path.basename(f)[:-4].split('_'))
            a = cv2.imread(f); b = cv2.imread(os.path.join(ROOT, SC, sc, 'truth_%04d.png' % T)); h = a.shape[0]
            m = np.mean((a[int(h * 0.75):].astype(np.float32) - b[int(h * 0.75):].astype(np.float32)) ** 2)
            e.append(99 if m == 0 else 10 * np.log10(255 * 255 / m))
        res.append('%s %.2f' % (sc, np.mean(e)))
    print(tag, ' '.join(res))
