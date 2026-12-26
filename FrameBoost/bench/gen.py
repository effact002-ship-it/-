"""
애니 그림체 시험 장면 생성기.
- 정답(연속 움직임)을 120fps로 그리고, 애니처럼 그림을 몇 프레임씩 유지한 '원본'도 함께 만든다.
- 색면 + 검은 윤곽선 + 그림 같은 배경으로 애니와 비슷한 성질을 흉내 낸다.
출력: scenes/<이름>/truth_XXXX.png (120fps), scenes/<이름>/meta.txt (그림이 바뀌는 프레임 번호 목록)
"""
import os, math, sys
import numpy as np
import cv2

S = int(os.environ.get('SCALE', '1'))  # 2 = 1920x1080 (모든 좌표/선 굵기 배율)
W0 = 960
W, H = 960 * S, 540 * S
FPS = 120
OUT = os.path.join(os.path.dirname(__file__), 'scenes' if S == 1 else 'scenes_hd')
rng = np.random.default_rng(7)


def painted_bg(w, h, seed, c1, c2):
    r = np.random.default_rng(seed)
    n = r.random((h // (8 * S) + 2, w // (8 * S) + 2)).astype(np.float32)
    n = cv2.resize(n, (w, h), interpolation=cv2.INTER_CUBIC)
    n = cv2.GaussianBlur(n, (0, 0), 6 * S)
    g = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    t = np.clip(0.6 * g + 0.4 * n, 0, 1)[..., None]
    img = (np.array(c1, np.float32) * (1 - t) + np.array(c2, np.float32) * t)
    # 붓터치 느낌 줄무늬와 몇 개의 형태(나무/창문)
    for i in range(40):
        x = int(r.integers(0, w)); y = int(r.integers(0, h))
        col = tuple(float(v) for v in (img[y, x] * (0.8 + 0.3 * r.random())))
        cv2.ellipse(img, (x, y), (int(r.integers(10, 60)) * S, int(r.integers(5, 25)) * S), float(r.integers(0, 180)), 0, 360, col, -1, cv2.LINE_AA)
    for i in range(6):
        x = int(r.integers(0, w - 80 * S)); y = int(r.integers(h // 4, h - 120 * S))
        cv2.rectangle(img, (x, y), (x + 70 * S, y + 110 * S), (60, 50, 40), 3 * S, cv2.LINE_AA)
    img = cv2.GaussianBlur(img, (0, 0), 1.2 * S)
    return np.clip(img, 0, 255).astype(np.uint8)


BG_WIDE = painted_bg(W * 3, H, 1, (150, 110, 70), (230, 200, 170))
BG_ROOM = painted_bg(W, H, 2, (90, 120, 160), (200, 220, 235))

OUTLINE = (25, 20, 30)


def poly(img, pts, fill, lw=3):
    pts = np.array(pts, np.float32) * S; lw = int(round(lw * S))
    ip = np.round(pts * 16).astype(np.int32)
    cv2.fillPoly(img, [ip], fill, cv2.LINE_AA, shift=4)
    cv2.polylines(img, [ip], True, OUTLINE, lw, cv2.LINE_AA, shift=4)


def circle(img, c, r, fill, lw=3):
    c = (c[0] * S, c[1] * S); r = r * S; lw = int(round(lw * S)) if lw > 0 else lw
    cc = (int(round(c[0] * 16)), int(round(c[1] * 16)))
    cv2.circle(img, cc, int(r * 16), fill, -1, cv2.LINE_AA, shift=4)
    cv2.circle(img, cc, int(r * 16), OUTLINE, lw, cv2.LINE_AA, shift=4)


def ellipse(img, c, ax, ang, fill, lw=2):
    c = (c[0] * S, c[1] * S); ax = (ax[0] * S, ax[1] * S); lw = int(round(lw * S))
    cc = (int(round(c[0] * 16)), int(round(c[1] * 16)))
    axes = (max(1, int(ax[0] * 16)), max(1, int(ax[1] * 16)))
    cv2.ellipse(img, cc, axes, ang, 0, 360, fill, -1, cv2.LINE_AA, shift=4)
    cv2.ellipse(img, cc, axes, ang, 0, 360, OUTLINE, lw, cv2.LINE_AA, shift=4)


def rot(p, c, a):
    s, co = math.sin(a), math.cos(a)
    x, y = p[0] - c[0], p[1] - c[1]
    return (c[0] + co * x - s * y, c[1] + s * x + co * y)


def character(img, x, y, s=1.0, arm=0.0, blink=0.0, mouth=0.0, tilt=0.0, skin=(190, 210, 245), cloth=(150, 120, 200)):
    """간단한 애니풍 인물: 몸통, 팔(회전), 머리, 머리카락, 눈(깜빡임), 입(벌림)."""
    c = (x, y)
    body = [(x - 70 * s, y + 220 * s), (x + 70 * s, y + 220 * s), (x + 55 * s, y + 60 * s), (x - 55 * s, y + 60 * s)]
    poly(img, [rot(p, c, tilt) for p in body], cloth)
    sh = rot((x + 50 * s, y + 80 * s), c, tilt)
    hand = (sh[0] + math.cos(arm) * 120 * s, sh[1] + math.sin(arm) * 120 * s)
    d = (hand[0] - sh[0], hand[1] - sh[1]); L = math.hypot(*d) or 1; nx, ny = -d[1] / L * 16 * s, d[0] / L * 16 * s
    poly(img, [(sh[0] + nx, sh[1] + ny), (hand[0] + nx, hand[1] + ny), (hand[0] - nx, hand[1] - ny), (sh[0] - nx, sh[1] - ny)], cloth)
    circle(img, hand, 20 * s, skin)
    head = rot((x, y), c, tilt)
    circle(img, head, 62 * s, skin)
    hair = [(-70, -10), (-60, -60), (-10, -85), (50, -70), (72, -15), (40, -45), (0, -40), (-35, -35)]
    poly(img, [rot((x + px * s, y + py * s), c, tilt) for px, py in hair], (60, 90, 200))
    for ex in (-24, 24):
        e = rot((x + ex * s, y + 5 * s), c, tilt)
        h = max(1.5, 14 * s * (1 - blink))
        ellipse(img, e, (9 * s, h), math.degrees(tilt), (80, 40, 30))
        if blink < 0.6:
            circle(img, (e[0] + 2 * s, e[1] - 4 * s * (1 - blink)), 3 * s, (255, 255, 255), 1)
    m = rot((x, y + 35 * s), c, tilt)
    ellipse(img, m, (12 * s, 2 + 12 * s * mouth), math.degrees(tilt), (60, 60, 180))


# ---------------------------------------------------------------- 장면 정의 (time: 초)

def scene_pan(t):
    off = int(round(t * 420 * S))  # 초당 420px 카메라 패닝
    img = BG_WIDE[:, off:off + W].copy()
    character(img, 480, 200, 1.0, arm=0.6, cloth=(120, 160, 120))
    return img


def scene_walk(t):
    img = BG_ROOM.copy()
    x = 150 + t * 260
    character(img, x, 190 + 8 * math.sin(t * 12), 1.0, arm=0.8 + 0.9 * math.sin(t * 6))
    return img


def scene_face(t):
    img = BG_ROOM.copy()
    s = 2.2 + 0.25 * t  # 천천히 확대
    blink = max(0.0, 1 - abs(t - 1.0) * 6)
    character(img, 480, 170, s, arm=1.2, blink=blink, mouth=0.5 + 0.5 * math.sin(t * 9), tilt=0.08 * math.sin(t * 2))
    return img


def scene_enter(t):
    img = BG_ROOM.copy()
    character(img, 600, 200, 1.0, arm=1.3, cloth=(110, 110, 160))
    # 화면 밖에서 빠르게 들어오는 손/막대
    x = -300 + t * 900
    poly(img, [(x, 330), (x + 260, 300), (x + 270, 340), (x, 380)], (210, 220, 240))
    circle(img, (x + 280, 320), 40, (190, 210, 245))
    return img


def scene_door(t):
    img = BG_WIDE[:, 600 * S:600 * S + W].copy()
    # 문이 경첩을 축으로 열림(원근감으로 폭이 줄어듦)
    a = min(1.0, t / 1.8) * 1.2
    hx = 300; w0 = 360
    wx = w0 * math.cos(a); dy = 40 * math.sin(a)
    poly(img, [(hx, 60), (hx + wx, 60 + dy), (hx + wx, 480 - dy), (hx, 480)], (90, 150, 200))
    poly(img, [(hx + wx * 0.15, 110 + dy * 0.2), (hx + wx * 0.85, 110 + dy * 0.8), (hx + wx * 0.85, 250), (hx + wx * 0.15, 250)], (70, 120, 170), 2)
    return img


def scene_effect(t):
    img = (BG_ROOM * 0.35).astype(np.uint8)
    for k in range(5):
        x = (t * 1500 + k * 260) % (W0 + 400) - 200
        y = 120 + k * 70
        cv2.line(img, (int((x - 220) * S), int((y + 40) * S)), (int(x * S), int(y * S)), (60, 200, 255), 10 * S, cv2.LINE_AA)
        cv2.line(img, (int((x - 220) * S), int((y + 40) * S)), (int(x * S), int(y * S)), (220, 250, 255), 3 * S, cv2.LINE_AA)
    character(img, 300, 200, 1.0, arm=-0.3 + t * 2.0)
    return img


SCENES = {
    'pan': (scene_pan, 2.0, 2),
    'walk': (scene_walk, 2.0, 2),
    'face': (scene_face, 2.0, 3),
    'enter': (scene_enter, 1.2, 2),
    'door': (scene_door, 2.0, 2),
    'effect': (scene_effect, 1.5, 2),
}


def main(names):
    for name in names:
        fn, dur, hold = SCENES[name]
        d = os.path.join(OUT, name)
        os.makedirs(d, exist_ok=True)
        step = FPS // 24 * hold  # 24fps 기준 hold 프레임마다 그림이 바뀜
        n = int(dur * FPS)
        draw_idx = []
        for i in range(n):
            cv2.imwrite(os.path.join(d, 'truth_%04d.png' % i), fn(i / FPS))
            if i % step == 0:
                draw_idx.append(i)
        with open(os.path.join(d, 'meta.txt'), 'w') as f:
            f.write(' '.join(map(str, draw_idx)))
        print(name, n, 'frames, drawings', len(draw_idx))


if __name__ == '__main__':
    main(sys.argv[1:] or list(SCENES))
