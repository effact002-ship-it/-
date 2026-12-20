# 실제 애니 같은 시험 영상: 1920x1080, 24fps, 그림을 2·3프레임씩 번갈아 유지(초당 약 9.6장), 여러 장면 이어붙임
import os, cv2
R = os.path.dirname(os.path.abspath(__file__))
w = cv2.VideoWriter(os.path.join(R, 'anime.webm'), cv2.VideoWriter_fourcc(*'VP80'), 24, (1920, 1080))
n = 0
for rep in range(2):
    for sc in ('walk', 'pan', 'enter', 'face', 'effect', 'door'):
        cnt = len([f for f in os.listdir(os.path.join(R, 'scenes', sc)) if f.startswith('truth_')])
        f24 = cnt // 5; i = 0; hold = 2
        while i < f24:
            img = cv2.resize(cv2.imread(os.path.join(R, 'scenes', sc, 'truth_%04d.png' % (i * 5))), (1920, 1080), interpolation=cv2.INTER_CUBIC)
            for k in range(hold):
                if i + k < f24: w.write(img); n += 1
            i += hold; hold = 5 - hold
w.release(); print('frames', n, 'sec', n / 24)
