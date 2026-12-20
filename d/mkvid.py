# 시험 장면을 24fps 동영상(webm)으로: python mkvid.py walk
import sys, os, cv2
R = os.path.dirname(os.path.abspath(__file__))
sc = sys.argv[1] if len(sys.argv) > 1 else 'walk'
w = cv2.VideoWriter(os.path.join(R, 'test.webm'), cv2.VideoWriter_fourcc(*'VP80'), 24, (960, 540))
for rep in range(4):
    for i in range(0, 240, 5):
        f = os.path.join(R, 'scenes', sc, 'truth_%04d.png' % i)
        if os.path.exists(f): w.write(cv2.imread(f))
w.release(); print('ok', os.path.getsize(os.path.join(R, 'test.webm')))
