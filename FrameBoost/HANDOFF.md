# FrameBoost 인계 메모

안드로이드 태블릿(Lenovo 小新 Pad Pro, ZUI, 122Hz)에서 웹 애니 영상을 실시간 프레임 보간하는 앱.
사용자는 Lossless Scaling 수준의 애니 특화 보간을 원함. 답변은 한국어, 이모지 금지, 진행 상황을 자주 보고.

## 현재 방향 (build-21~): 신경망 보간
- 기본 엔진(블록 매칭)은 움직이는 부분이 깨져 사용자가 불만족 -> 신경망(RIFE 4.16 lite)으로 전환. 목표: 보면서 전혀 어색하지 않은 수준.
- `assets/rife_gl.js` : RIFE 4.16 lite를 WebGL2 셰이더로 직접 구현(합성곱/전치합성곱/조립/픽셀셔플). 가중치 `assets/rife416l.bin`(float16 5MB)+`rife416l.json`.
  ONNX(vs-mlrt external-models rife_v2/rife_v4.16_lite.onnx, MIT)에서 bench/rife_export.py로 추출. 잔차 블록 beta는 가중치에 미리 곱함.
- 앱: MainActivity가 rife_gl.js+frameboost.js를 같이 주입, 가중치는 브리지 nnMeta/nnParts/nnPart(1MB base64 조각)로 전달(사이트 CSP 회피).
- 엔진: 그림 쌍마다 t=0.5에서 신경망 1회 -> 움직임(중간->A, 중간->B)과 섞는 비율 저장 -> 출력 프레임은 FS_NN이 움직임을 2t, 2(1-t)배로 써서 합성.
  품질 단계별 신경망 가로: 고품질 960 / 균형 640 / 절전 480 (32의 배수). 신경망이 그림 간격을 못 따라가면 자동 품질이 낮춤.
  메뉴 '엔진: 신경망/기본' 전환, 화면 정보에 '쌍당 ms'(fence로 측정) 표시.
- 점수(PC GPU, 앱 엔진 그대로): 신경망 고품질 36.90 / 균형 36.48 / 절전 35.62, 기본 엔진 33.52. 출력마다 신경망을 돌리면 37.40(참고).
- PC 실험 도구: bench/rife_bench.py(ONNX 모델 비교), flowtest.py(쌍당 1회 방식 검증), rifetest.js(WebGL 구현 vs ONNX 오차), riferun.js.
  PC 폴더 C:\Users\1\fbbench\models(RIFE ONNX 여러 버전), \rife(가중치/정답). 큰 파일은 저장소 fbdev 가지(빌드 안 됨)에 올리고 PC에서 pull.ps1 <커밋>으로 받음.
- build-23: 아틀라스(층마다 그리기 1번), 62단계 작업 분할(runJobs), 특징 재사용(slot.serial), 미리 계산 nnBoost(상한 lookCap), 소리 지연(웹 오디오 DelayNode, 다른 서버 영상은 제외), 컨텍스트 손실 시 재시작.
- build-24: 자동 품질은 기기별 마지막 안정 단계(pref autolv, 처음엔 최저)에서 시작해 올라감. 플레이어 상자를 영상 비율 상자로(긴 화면에서 자막이 화면 밖으로 밀리던 문제), 사이트 자막이 가려지거나 화면 밖이면 글자를 읽어 대신 표시(siteSubtitle).
- build-25: 신경망 미완료 구간은 기본 엔진 예비 보간(항상 같이 계산), 합성곱을 계산량 16M MAC 단위로 쪼갬(가위 영역), 프레임 간격 보고 프레임당 단계 수(stepCap) 자동 조절. bench/smoke.js = 실제 재생 경로 시험.
- build-26: build-25의 합성곱 쪼개기가 폰에서 역효과(조각마다 아틀라스 전체 읽기/쓰기, 쌍 1152ms) -> 끔(STEP_MAC 1e12). 단계 수 조절 기준을 프레임 간격 중앙값으로(60Hz 기기 오판 방지). 사이트 자막 대신 그리기가 자막 설정 메뉴를 잡던 문제 -> checkVisibility, 메뉴/버튼/목록 제외, 120자·3줄 이하만.
- build-27: 기기 화면 주사율을 브리지 getHz로 받아 기준(60Hz 묶임을 정상으로 오판하던 문제), 단계 수는 프레임 간격>1.5배면 줄임. 소리 맞춤이면 지연을 lookCap(기본 0.5초)으로 고정, 지연 바꿀 때만 소리를 잠깐 줄였다 키움(늘어짐/깨짐 방지), AudioContext playback 모드, baseLatency 보정. 품질 단계 바뀔 때 신경망 크기 갱신 버그 수정. 사이트 자막 대신 그리기 제거(중복만 생김).
- 실기기(build-26, S25 엣지): 화면 갱신 60Hz로 묶임, 쌍 65~143ms, 대기 6~9, 기본 엔진 예비로 넘어가 깨짐, 소리 밀림/깨짐 -> build-27에서 대응.
- build-27은 실기기에서 최악(다 깨짐): 120Hz 기준인데 실제 60Hz라 단계 수를 거의 0으로 줄임 -> 신경망 미완료 -> 예비 기본 엔진(깨짐). build-28에서 build-23 스케줄로 되돌림(마감 기준 2~80단계, 늦으면 원본 그림, 예비 계산 없음, 시작 균형). 신경망 모드는 칸(set)에 신경망 텍스처만 두고 NSET_NN=16, NSLOT=18(지연 0.5초 고정이라 동시 진행 쌍이 많음).
- 교훈: 폰 GPU는 PC와 동작이 달라 PC 시험만으로 속도 조절 로직을 바꾸지 말 것. 실기기 숫자(화면 정보) 확인 후 바꿀 것.
- build-29: 시뮬레이터(bench/sim.js: REPEAT=n 신경망 n배 무겁게, HZ60=1 60Hz 흉내, 1080p 애니형 영상 mkvid2.py)로 확인. 느린 GPU에서 마감 근처 몰아넣기로 프레임이 수십~백ms 멈추던 문제 -> 백프레셔(앞 묶음 fence가 안 끝났으면 이번 프레임은 안 넣음, 못 끝내면 묶음 크기 절반, 끝나면 +1). 늦음 3회/초면 바로 품질 낮춤. 결과: 8배 느림 95% 간격 32.9->7.3ms, 16배도 매끄러움(최저 품질).
- build-30: 엣지에서 출력 60 고정(최저 품질에서도 59/120) -> 시스템 60Hz 묶임으로 판단. WebView/DecorView에 setRequestedFrameRate(120), Window.setFrameRatePowerSavingsBalanced(false) 리플렉션 호출(API 35+). 화면 정보에 기기 실제 주사율(getCurHz) 표시.
- build-31: 가끔 뚝 멈춤 -> 품질 단계 바꿀 때 전체 재할당+구간 버림이 원인. 신경망 크기만 바꾸는 resizeNet(칸마다 nw/nh 기억, 계산 안 끝난 구간만 다시 계산), 올리기는 12초 여유 필요, 내려간 뒤 60초는 안 올림. 시뮬레이터 최대 멈춤 42~208ms -> 13~22ms.
- build-32: 엣지 사진(기기 120Hz, 화면 61, 최저인데 대기 14) -> 시스템 문제 아님, 엣지 GPU가 WebGL 신경망을 못 따라감(크레딧처럼 원본 20fps 장면). 마감 전에 못 끝낼 작업은 안 넣음(처리 능력=batchCap x 초당 프레임, D.skip). 유니폼 버퍼 가중치 방식(net.mode ubo, 출력 그룹마다 그리기, 결과 동일, PC D3D에선 3.4배 느림) + 메뉴 속도 측정(runBench: 두 방식 x 품질 크기, 빠른 방식을 pref nnmode로 기억). 시뮬레이터 1x/8x/8x_60 모두 제때 100%, 최대 멈춤 13~22ms.
- build-34: 보간 OFF에서도 화면 60/122(기기 120Hz) -> 신경망 원인 아님. 화면 크기의 투명 원본 영상 때문에 안드로이드 브라우저가 영상용 60Hz로 낮추는 것으로 추정 -> 원본 영상을 구석 4px로(smallVideo, 메뉴 "원본 영상: 작게/그대로", pref smallv). 보간 OFF면 신경망도 쉼. 속도 측정은 float readPixels로 GPU 완료 대기 + 화면 그리기 비용 표시(build-33). 오버클럭: 루팅 없이 불가, 성능 프로필/게임 부스터 안내함. 지속 성능 모드는 최고 클럭을 낮추는 기능이라 넣지 않음.
- 실기기: S25 엣지는 build-23에서 크게 개선. 태블릿은 아직 프레임 드랍 심함(숫자 확인 필요).
- 다음 할 일: 실기기(태블릿, S25 엣지) 쌍당 ms 확인 -> 느리면 셰이더 최적화(MRT로 출력 여러 층 동시, 가중치 UBO), 결과 보고 보정(애니 데이터 미세학습 검토).

## 구조
- `app/src/main/java/.../MainActivity.java`: 앱 내 브라우저(WebView). 상단 '보간' 버튼, 사이트 전체화면 버튼을 가로채 보간 모드 진입. JS 브리지 FBAndroid(onMode, toast, getPref/setPref, setRefresh).
- `app/src/main/assets/frameboost.js`: 보간 엔진(WebGL2). 모든 프레임(iframe 포함)에 주입됨.
- `PlayerActivity.java` + `Renderer.java`: 로컬 파일 재생용(구버전 엔진, 아직 웹 엔진 개선 미반영).
- 빌드: 저장소에 push하면 GitHub Actions(.github/workflows/frameboost.yml)가 APK를 만들어 Releases에 올림(frameboost-build-N). 서명 키 고정(app/frameboost-debug.jks)이라 덮어 설치 가능.

## 엔진 동작
1. rVFC로 새 프레임 -> 텍스처 업로드, 축소 YCbCr 특징(RGBA8, 밉맵), 썸네일을 PBO로 비동기 읽기.
2. 썸네일 비교로 같은 그림(유지 프레임) 판정. 다른 그림 A,B가 생기면 'A 표시시각~B 표시시각' 구간을 고정 지연(L, 최대 160ms) 뒤에 재생.
3. CPU에서 화면 전체 이동량(패닝) 추정 -> 움직임 탐색 후보로 사용.
4. 움직임(광학 흐름): 4단계 피라미드 블록 매칭. 각 단계 후보 = 이전 단계 값/정지/전체 이동량. 무늬 없는 단색 면은 탐색 생략, 신뢰도 낮춤. 서브픽셀 보정 -> 3x3 중간값 -> 경계 보존 가중 평균. 양방향(A->B, B->A).
5. 쌍마다: 고정 영역/선 마스크(절반 해상도), 실패 영역 마스크.
6. 움직임 앞으로 투영(build-19~): 쌍마다 A->B, B->A 움직임의 각 점을 중간 시점 8개 위치로 점(POINTS)으로 뿌려 시점별 움직임 지도(TEXTURE_2D_ARRAY)를 만든다. 겹치면 깊이 테스트로 '화면 전체 이동과 더 다르게 움직이는 쪽(앞 물체)'이 이긴다.
7. 출력: 투영 지도가 있으면 그 값으로, 없으면(빈 곳) 기존 역추적으로 A/B 위치를 찾아 가려짐 가중 혼합. 고정 영역 보호는 패닝이 없으면 그대로, 패닝 중이면 움직임이 거의 없는 곳에서만.
   선화 보호와 실패 영역 원본 대체는 투영 방식에서 점수를 떨어뜨려 제거(computeBad는 코드만 남김).
8. 품질: 자동/고품질(1/3)/균형(1/4)/절전(1/6). 자동은 화면 갱신 70% 미만 2초면 하향, 92% 이상 6초면 상향.

## 시험대 (bench/) - PC GPU 사용 (권장)
- 사용자 PC(Windows, RTX 2080 SUPER, 크롬, Python+OpenCV, Node)에 Desktop Commander로 접속해 돌린다. 작업 폴더 C:\Users\1\fbbench
  - bench\ : 시험대, engine\frameboost.js : 기준 엔진 복사본(저장소에서 받아 둠), git 없음(zip으로 받음)
  - `bg.cmd 이름1 이름2 ...` 를 Start-Process로 숨겨 실행 -> log.txt 에 결과(끝나면 DONE). 명령을 끝까지 기다리면 원격 연결이 시간 초과로 끊기므로 반드시 백그라운드 + 로그 확인 방식.
  - `gpurun.js` : 크롬(실제 GPU, ANGLE D3D11)으로 전체 해상도 960x540, 전체 구간 채점. 변형 1개 약 9초. 'base' = FB_ENGINE.
  - `summ.py` : 병렬 PSNR 요약(몇 초). `worst.py 이름` : 장면별 최악 프레임. `sheet.py 이름 장면 A T 파일` : A/B/정답/보간 비교 그림.
  - `mk.py 이름 패치...` : FB_ENGINE 기준으로 변형 생성. 새 패치는 patches/*.py 에 함수로 추가(작은 파일이라 PC로 옮기기 쉬움). 예전 패치(proj, statg 등)는 이미 엔진에 반영되어 지금 엔진에는 적용되지 않음.
  - 파일 옮기기: 작은 파일은 Desktop Commander write_file, 큰 파일은 tar.gz+base64를 python -c로 풀기.
## 시험대 (예전 방식, 클라우드 컨테이너)
- `python3 gen.py` : 애니풍 시험 장면 6종(pan, walk, face, enter, door, effect)과 120fps 정답 생성.
- 빠른 모드: scenes_s(640x360, 구간 절반) 만들기 -> 이전 세션 코드 참고(run.js의 FAST 처리). 
- `python3 mk.py <이름> <패치...>` 로 엔진 변형(var/<이름>.js) 생성, `FAST=1 ./par.sh 이름1 이름2` 로 2개씩 병렬 채점, `python3 score.py <이름>` 장면별 점수.
- 엔진의 `__FB._test.setup/pair/render/flow` 훅으로 두 그림 사이 임의 시점 t를 렌더링.
- 헤드리스 크롬(SwiftShader). GPU가 있는 PC에서는 --use-angle=swiftshader 대신 실제 GPU 사용 가능.

## 점수 기록 (FAST, 평균 PSNR dB, 높을수록 좋음)
- 원본 유지(hold) 25.83
- 초기 엔진(안전장치 과민) 약 27.4(전체 해상도 기준)
- 흐름 후보 탐색 + 단색 면 처리 + 안전장치 끔: 32.24
- + 색 정보(YCbCr) + 탐색 반경 확대(c2): 32.65  <- 최고
- + 약한 안전장치(m1, 현재 배포 build-18): 32.46
- 시도했으나 효과 없음: 경계 맞춤 흐름 확대(32.29~32.44), 가려짐 가중치 강화(32.52), 최세밀 반경 2(32.11)

## 점수 기록 (PC GPU, 전체 해상도, 평균 PSNR dB) - build-18 이후 기준
- build-18 엔진 31.30 (door 43.6 effect 22.2 enter 25.9 face 35.2 pan 33.6 walk 27.3), 원본 유지 24.80
- 넓은 성긴 탐색(lod1/2) 31.0~31.2: 효과 없음. 역추적 3회 반복 31.34: 미미
- + 움직임 앞으로 투영 31.84 / + 실패 영역·선화 보호 제거 33.14 / + 고정 영역 보호 패닝 조건(statg) 33.52 <- build-19
  (door 46.8 effect 24.6 enter 29.5 face 35.9 pan 35.3 walk 29.2)
- 투영 변형: 시점 16개, 점 크기 3, 역추적 보정 혼합, 가려짐 가중 강화, lambda 낮춤 -> 모두 같거나 나쁨

## PC판 (pc/, 2026-12-26~)
- 라프텔은 사용자 바로가기 "크롬 (애니 보간용)"(프로필 ChromeAnimeSmooth, --disable-gpu, HardwareSecureDecryption 끔)으로 재생 -> 창 캡처가 검게 안 나옴(Lossless Scaling과 같은 방식).
  그 크롬은 GPU가 꺼져 있어 보간은 별도 크롬(pc/start.cmd, 프로필 FrameBoostViewer, --app)에서 getDisplayMedia 창 캡처로.
- 함정: 보간 화면이 라프텔 창을 완전히 덮으면 크롬이 가려진 창 그리기를 멈춤 -> 캡처 멈춤/검정 -> 엔진이 "DRM" 안내를 띄움.
  라프텔 크롬에 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling 필요(바로가기에 추가함, 원본 백업 C:\Users\1\fbbench\shortcut_backup.lnk).
  시험할 때 --start-fullscreen은 1920x1023이라 덜 덮여서 문제가 안 드러남 -> KIOSK=1 node captest.js 로 확인.
- 함정: 그림 바뀜을 썸네일 평균 차이로만 보면 입/눈만 움직이는 장면을 같은 그림으로 처리해 멈춰 보임 -> 크게 바뀐 칸 수(LOCAL_DIFF/LOCAL_CELLS)도 봄. 실제 영상 잡음 확인은 pc/probe.js.
- PC 기본: autolv=high(960) 고정 시작, look=300, anch는 끔(시험대 점수는 0.3dB 좋지만 실제 라프텔에서 GPU가 밀려 화질이 min까지 떨어짐. 코드는 남겨 둠: pref anch).
- 자동 실행(pc/launch.js): 라프텔 크롬 원격 조작 포트 9333(사용자 허락)으로 재생 화면 찾기/전체화면, 보간 화면은 playwright-core로 kiosk + --auto-select-desktop-capture-source.
  함정: 한글 제목('라프텔')으로 자동 선택이 안 될 때가 있음 -> 탭 제목에 'FBSRC'를 잠깐 붙여서 고름.
- 함정: 엔진 gapMax는 그림 유지(정지 장면) 동안 그리지 않은 시간도 셈 -> 실제 멈칫은 rAF 간격(launch.log '큰간격')과 late/miss로 판단.
- 실측(2080 SUPER, 라프텔): 960 고정, miss 0, late 0, 화면 갱신 144/144.
- 함정(중요): desynchronized:true 캔버스는 Windows에서 안 그린 프레임이 검게 나와 화면이 깜빡임(장면 바뀔 때 특히). PC는 desync=0 + preserveDrawingBuffer.
  검수(FB_GRAB=초)에서 출력에 완전 검정(평균 0) 프레임이 있으면 이 문제. 원본 캡처에는 검정 없음.
- 함정: GPU 묶음을 1개씩만 맡기고 펜스를 기다리면 GPU가 놀아서 쌍당 50~120ms -> PC는 inflight=2, asap=1(바로 계산)로 쌍당 1프레임.
- 키보드/마우스: 보간 화면을 WS_EX_TRANSPARENT|LAYERED|TOPMOST로 만들어 입력이 아래 창으로 그대로 감(overlay.ps1, 아무 창 모드도 동작).
  Ctrl+Shift+M 통과 토글, Ctrl+Shift+Q 끝(overlay.ps1가 QUIT 출력). 실측: 라프텔에 pointerdown/click/keydown 도착, 전경 창이 라프텔.
  예전 CDP 전달 코드는 남아 있으나 통과 상태에선 보간 화면이 입력을 못 받아 동작 안 함. 화면 클릭으로 메뉴 열기는 PC에서 끔(__FBNOTAP).
- 자막: 라프텔은 영상에 박힌 자막(SubtitlePositioner는 비어 있음). DOM 자막이면 launch.js가 숨기고 따로 띄움.
  박힌 자막 보호(셰이더 subp, 기본 끔)는 시험 장면에서 아직 효과 확인 안 됨.
- 추가 시점(PC): anch=0.33,0.67,0.17,0.83(앞이 우선), anchw=640(추가 시점은 작은 신경망 netA로), 기본 0.5는 960.
  화면은 가까운 두 시점의 움직임을 시점 거리로 섞음(w2) -> 시점이 바뀔 때 튀지 않음. 구간을 처음 그릴 때 쓸 시점을 고정(p.pts).
  추가 시점 수(anchLevel)는 자동: 기본 작업이 늦거나 건너뛰면 2개 줄이고, 3초 여유마다 1개 늘림(화질 단계보다 먼저 줄임).
  사용자 반응: 시점 섞기 넣은 뒤 "갑자기 많이 개선". 실측 miss 0, 960 유지, 추가 시점 4개 모두 사용.
- PC 현재값: anchw=800, anchgap=30(24fps 연속 장면도 추가 시점), inflight=3. GPU 3D 사용률 40~46%, miss 0~1/10초.
  병목은 GPU 성능이 아니라 묶음 넘기기(펜스) 방식이었음.
- 캡처 시각 보정: base=-1이면 24/25/30/60fps 중 최근 간격에 맞는 것을 자동 선택(autoBase). 처음엔 41.708 고정이었는데 일반 영상(30/60fps)에서 박자가 어긋날 수 있어 바꿈.
- 캡처 시각 보정(base=41.708ms): 창 캡처 도착 시각이 ±10ms 흔들려 속도가 들쭉날쭉 -> 24fps 배수에 가까우면 배수로 맞춤(vdisp).
- 원본 보장(orig, 기본 켬): 구간 시작 뒤 첫 화면 갱신 1번은 원본을 그대로 출력. 사용자 원칙: 보간은 원본 사이에 끼워 넣는 것, 원본은 훼손 금지.
  실측: 원본 캡처의 고유 프레임이 출력에 차이 0.00~0.05로 그대로 나옴(약 0.45~0.55초 뒤).
- 그림 바뀜 판정: 입이 작은 장면도 잡도록 LOCAL_DIFF 5 / LOCAL_BIG 8.
- 검수 저장(FB_GRAB)은 desync 끈 상태에서 preserveDrawingBuffer가 필요(pdb, launch.js가 검수 때만 켬). 안 켜면 출력이 전부 검게 저장됨.
- 정지 영역(still=0.35)과 모양 바뀜(snap) 처리: 1080p 시험 36.60 -> 36.77.
  1080p 시험 장면(SCALE=2 python gen.py -> scenes_hd): 960 36.60 / 1440 36.72 / 1920 36.80 / 960+3시점 36.88. 큰 모델(4.22/4.25/4.26)은 애니에서 더 낮음.
- 캡처에 마우스 커서가 같이 찍힘(크롬 창 캡처는 cursor:'never' 무시). 지연 약 0.3초, 소리는 라프텔에서 바로 나옴.

## PC 함정 추가(2026-12-26 밤)
- 실행기 한 개만: launch.pid로 이전 실행기 트리를 끄고 시작. 라프텔 크롬은 cmd start로 띄워 실행기 트리에서 분리(안 그러면 다시 켤 때 라프텔 크롬까지 죽음).
- 라프텔이 탭 제목을 다시 써서 FBSRC 표시가 사라지면 자동 선택이 엉뚱한 창(보간 화면 자신)을 잡음 -> 50ms마다 표시 유지, 클릭 전 700ms 대기.
- 곰플레이어: 본 창은 스킨이라 제목이 크롬 목록에서 안 보임 -> retitle.ps1이 가장 큰 창 제목에 FBSRC 붙임(start-gom.cmd, FB_PROC=GOM).
  그래도 자동 선택은 아직 안 됨(창 목록에서 직접 골라야 함). 곰은 "Gomplayer"라는 레이어드 창(ex 0x90020)도 있음 - 영상이 거기 그려질 수 있음. 미해결.
- 사용자 화면 스크린샷 금지(사적인 영상이 찍힐 수 있음). 확인은 로그 숫자로.

## 화질 개선(enh, 2026-12-26)
- a4k.js: Anime4K v4 Restore CNN (M / Soft_M / S, MIT bloc97) mpv 셰이더를 WebGL2 패스로 변환(bench/a4k_conv.js). y 오프셋은 뒤집음(텍스처가 FLIP_Y).
- cas: AMD CAS 방식 선명화(실사용). 메뉴 "화질:"로 끔/애니 복원/부드럽게/가볍게/선명화 순환. PC 기본 a4k-m.
- 새 그림(onDistinct)에서만 1번 적용, 결과 텍스처를 칸과 맞바꿈(복사 없음). 1080p M 1.4ms, S 0.75ms(2080 SUPER).

## 남은 과제
- 회전하는 팔/손(walk: 팔이 크게 회전하면 블록 매칭 실패, 조각남), 빛줄기 이펙트(effect: 가는 선이 거의 자기 방향으로 이동해 매칭이 모호), 윤곽선 주변 얼룩.
- 실제 애니 영상(압축 잡음)에서 안전장치 제거가 괜찮은지 태블릿 실사용 확인 필요.
- 로컬 플레이어(Renderer.java)에 웹 엔진 개선 반영.
- 장기: 작은 신경망(RIFE류) 학습 후 WebGL 추론 검토.
