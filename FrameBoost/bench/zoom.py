"""오차가 가장 큰 부분 확대 비교: python zoom.py <출력jpg> <태그>:<장면>:<A>_<T> ...
각 줄: 정답 | 보간 | 차이(밝을수록 틀림), 가장 틀린 곳 360x360을 2배 확대"""
import os, sys, cv2, numpy as np
ROOT = os.path.dirname(os.path.abspath(__file__)); SC = os.environ.get('SC', 'scenes')
rows = []
for spec in sys.argv[2:]:
    tag, sc, at = spec.split(':'); A, T = map(int, at.split('_'))
    tr = cv2.imread(os.path.join(ROOT, SC, sc, 'truth_%04d.png' % T)); o = cv2.imread(os.path.join(ROOT, 'out', tag, sc, '%d_%d.png' % (A, T)))
    d = cv2.cvtColor(cv2.absdiff(tr, o), cv2.COLOR_BGR2GRAY).astype(np.float32)
    b = cv2.blur(d, (121, 121)); y, x = np.unravel_index(np.argmax(b), b.shape)
    h, w = d.shape; R = 180; x0 = int(min(max(x - R, 0), w - 2 * R)); y0 = int(min(max(y - R, 0), h - 2 * R))
    crop = lambda im: cv2.resize(im[y0:y0 + 2 * R, x0:x0 + 2 * R], None, fx=1.5, fy=1.5, interpolation=cv2.INTER_NEAREST)
    dv = cv2.cvtColor(np.clip(d * 3, 0, 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)
    row = np.hstack([crop(tr), crop(o), crop(dv)])
    cv2.putText(row, '%s %s %s' % (tag, sc, at), (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 255), 2)
    rows.append(row)
cv2.imwrite(sys.argv[1], np.vstack(rows), [cv2.IMWRITE_JPEG_QUALITY, 85])
