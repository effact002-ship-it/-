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

## 남은 과제
- 회전하는 팔/손(walk: 팔이 크게 회전하면 블록 매칭 실패, 조각남), 빛줄기 이펙트(effect: 가는 선이 거의 자기 방향으로 이동해 매칭이 모호), 윤곽선 주변 얼룩.
- 실제 애니 영상(압축 잡음)에서 안전장치 제거가 괜찮은지 태블릿 실사용 확인 필요.
- 로컬 플레이어(Renderer.java)에 웹 엔진 개선 반영.
- 장기: 작은 신경망(RIFE류) 학습 후 WebGL 추론 검토.
