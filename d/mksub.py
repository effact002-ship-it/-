"""자막 시험 장면: scenes_hd의 장면에 고정 자막(흰 글자 + 검은 테두리)을 얹어 scenes_sub로 만든다.
자막은 1초마다 바뀌고(나타남/사라짐 포함), 그 사이에는 그대로 있다."""
import os, sys, cv2, numpy as np
ROOT = os.path.dirname(os.path.abspath(__file__))
SRC, DST = os.path.join(ROOT, 'scenes_hd'), os.path.join(ROOT, 'scenes_sub')
LINES = ['THE STUDENT COUNCIL MEETING', '', 'WE HAVE TO ANNOUNCE IT TOO', 'Hmm... really?']
for sc in (sys.argv[1:] or ['pan', 'walk', 'enter']):
    os.makedirs(os.path.join(DST, sc), exist_ok=True)
    meta = open(os.path.join(SRC, sc, 'meta.txt')).read()
    open(os.path.join(DST, sc, 'meta.txt'), 'w').write(meta)
    i = 0
    while True:
        f = os.path.join(SRC, sc, 'truth_%04d.png' % i)
        if not os.path.exists(f): break
        im = cv2.imread(f)
        txt = LINES[(i // 120) % len(LINES)]
        if txt:
            (w, h), _ = cv2.getTextSize(txt, cv2.FONT_HERSHEY_DUPLEX, 2.2, 5)
            org = ((im.shape[1] - w) // 2, im.shape[0] - 110)
            cv2.putText(im, txt, org, cv2.FONT_HERSHEY_DUPLEX, 2.2, (10, 10, 10), 14, cv2.LINE_AA)
            cv2.putText(im, txt, org, cv2.FONT_HERSHEY_DUPLEX, 2.2, (250, 250, 250), 5, cv2.LINE_AA)
        cv2.imwrite(os.path.join(DST, sc, 'truth_%04d.png' % i), im)
        i += 1
    print(sc, i)
