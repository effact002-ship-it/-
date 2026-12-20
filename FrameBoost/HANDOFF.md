# FrameBoost 인계 메모

안드로이드 태블릿(Lenovo 小新 Pad Pro, ZUI, 122Hz)에서 웹 애니 영상을 실시간 프레임 보간하는 앱.
사용자는 Lossless Scaling 수준의 애니 특화 보간을 원함. 답변은 한국어, 이모지 금지, 진행 상황을 자주 보고.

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
6. 출력: 양방향 역추적 + 가려짐 가중 혼합, 선화 보호, 극단적 실패 영역만 원본, 고정 영역 보호.
7. 품질: 자동/고품질(1/3)/균형(1/4)/절전(1/6). 자동은 화면 갱신 70% 미만 2초면 하향, 92% 이상 6초면 상향.

## 시험대 (bench/)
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

## 남은 과제
- 회전하는 팔/손(비평행 이동), 빠른 소물체(잔상), 윤곽선 주변 얼룩.
- 로컬 플레이어(Renderer.java)에 웹 엔진 개선 반영.
- 장기: 작은 신경망(RIFE류) 학습 후 WebGL 추론 검토.
