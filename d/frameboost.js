/*
 * FrameBoost 웹 보간 스크립트 (애니메이션 특화)
 *
 * 페이지의 <video>에서 새 그림을 받아(WebGL2) 움직임을 계산하고,
 * 화면 전체 캔버스에 디스플레이 주사율로 중간 프레임을 그린다.
 * 영상 원본은 그대로 재생(소리 포함)되고, 화면만 캔버스로 대체된다.
 *
 * 시간 처리
 *  - 새 프레임은 GPU에서 썸네일을 비동기로 읽어(기다리지 않음) 같은 그림 반복인지 판정한다.
 *  - 서로 다른 그림 A, B가 생기면 'A가 보였던 시각 ~ B가 보였던 시각' 구간을 일정한 지연(L)만큼 늦춰
 *    A->B로 보간한다. 구간이 서로 딱 이어지므로 2·3프레임 유지 리듬이 바뀌어도 끊김이 없다.
 *
 * 애니 특화 처리
 *  1) 카메라 패닝: CPU에서 화면 전체 이동량을 구해 움직임 탐색의 출발점으로 쓰고 배경 떨림을 잡는다.
 *  2) 움직임 앞으로 투영: 그림 한 쌍마다 각 점을 중간 시점(8개) 위치로 뿌려 그 시점의 움직임 지도를 만든다.
 *     겹치면 화면 전체 이동과 더 다르게 움직이는 쪽(앞 물체)이 이긴다. 빠르고 가는 물체가 끊기지 않는다.
 *  3) 고정 영역 보호: 같은 자리 색이 두 그림에서 같으면(자막, 로고, 테두리) 그대로 둔다.
 *  4) (선화 보호/실패 영역 원본 대체는 투영 방식에서 오히려 품질을 떨어뜨려 뺐다. 시험대 기준)
 *  5) 장면 전환은 건너뛴다.
 *  6) 품질: 자동/고품질/균형/절전. 자동은 화면 갱신이 밀리면 한 단계씩 낮춘다.
 */
(function () {
  'use strict';
  if (window.__FB) return;
  var FB = window.__FB = {};

  // ---------------------------------------------------------------- 설정값

  var MAX_INTERVAL = 260;   // ms. 그림 간격이 이보다 길면(일시정지, 탐색, 긴 정지 컷) 보간하지 않음
  var LOCAL_DIFF = 5, LOCAL_CELLS = 2, LOCAL_BIG = 8; // 썸네일 칸이 5 넘게 바뀐 칸이 2개 이상, 또는 8 넘게 바뀐 칸이 하나라도 있으면 새 그림
  var DUP = 0.8;            // 썸네일 평균 차이(0~255) 이하면 같은 그림(유지 프레임)
  var THUMB_LEVEL = 3;
  var BLACK_FRAMES = 30;
  var SCENE_CUT = 45;       // 화면 이동 보정 후에도 평균 차이가 이보다 크면 장면 전환
  var GLOBAL_SEARCH = 10;
  var NSLOT = 18, NSET = 10, NSET_NN = 16, PSIZE = 2.0;
  var MAX_LATENCY = 160;
  var LOOK_CAPS = [300, 500, 800]; // 신경망 미리 계산 상한(ms) 선택지
  var TARGETS = [120, 144, 165, 240, 90, 60];

  var PRESETS = {
    high:     { name: '고품질', div: 3, nnW: 960 },
    balanced: { name: '균형', div: 4, nnW: 640 },
    saver:    { name: '절전', div: 6, nnW: 480 },
    min:      { name: '최저', div: 6, nnW: 320 }
  };
  var ORDER = ['high', 'balanced', 'saver', 'min'];
  var LEVELS = [
    { lod: 3, radius: 6, prad: 2, psz: 1.0 },
    { lod: 2, radius: 3, prad: 1, psz: 1.0 },
    { lod: 1, radius: 3, prad: 1, psz: 1.5 },
    { lod: 0, radius: 1, prad: 1, psz: 1.5 }
  ];

  // ---------------------------------------------------------------- 상태

  var running = false, interpOn = true;
  var video = null, canvas = null, gl = null, P = {}, raf = 0, vfc = 0;
  var qualityMode = 'auto', autoLevel = 'balanced', targetFps = 120, fillMode = false, osdOn = true;
  // 신경망(RIFE) 모드: net = 신경망, nnW/nnH = 신경망 해상도, nnMs = 그림 쌍 하나 처리 시간(평균)
  var engineMode = 'nn', net = null, nnW = 0, nnH = 0, nnMs = 0, nnFence = null, nnT0 = 0, nnFail = '';
  // 신경망 작업 대기열(프레임마다 몇 단계씩 실행), 미리 계산 여유(nnBoost), 제때 못 끝난 횟수
  var batchFences = [], NN_INFLIGHT = 1, batchCap = 8, batchSlow = false, MAX_JOBS = 3, benchText = '', benchUntil = 0;
  var allocNnW = 0, stepCap = 4, smoothRun = 0, lastSteps = 0, lastDt = 0, dts = [];
  function dtMedian() { if (dts.length < 10) return 0; var a = dts.slice().sort(function (x, y) { return x - y; }); return a[a.length >> 1]; }
  // 진단(시뮬레이터/화면 정보): 쌍 수, 신경망 제때 완료, 늦음(원본), 칸 부족, 늦게 도착해 버림, 출력 간격
  var D = { pairs: 0, ok: 0, miss: 0, noset: 0, late: 0, cut: 0, skip: 0, gaps: [] };
  var PASSTHRU = false, passLast = -1;
  var anchLevel = 0, anchGood = 0, lastSkip = 0, netA = null, ANCH_W = 0, BASE_MS = 0, KEEP_ORIG = true, NN_SUB = 0, NN_ASAP = false, BATCH_DOWN = 0.5, NN_STILL = 0.35, NN_SNAP = 1, warmUntil = 0, ANCH_MIN_GAP = 70, ANCHORS = [], jobs = [], nnBoost = 0, nnMiss = 0, nnMissSec = 0, nnDone = 0, serial = 0, lookCap = 500;
  // 소리 지연(화면이 늦어진 만큼 소리도 늦춰 입 모양을 맞춤)
  var audioSync = true, audioState = '', smallVideo = true;
  var capW = 0, capH = 0, procDiv = 0, lumaW, lumaH, thumbW, thumbH, maskW, maskH, levels = 1;
  var slots = [], sets = [], pending = [], pairs = [], lastDistinct = -1;
  var lumaFbo = null, thumbBuf = null;
  var lvTex = [], lvFbo = [], lvW = [], lvH = [], medTex = null, medFbo = null, projDepth = null;
  var NPROJ = 8;
  var latency = 110, recentDur = [];
  var dirty = true, lastDraw = 0, lastVfc = 0, lastTime = -1, blackCount = 0;
  // 통계
  var srcCount = 0, outCount = 0, interpCount = 0, rafCount = 0, cutTotal = 0, statT0 = 0;
  var pausedUntil = 0, minFrameMs = 1e9, lastRaf = 0, slowSecs = 0, fastSecs = 0, coolDown = 0, rafPerSec = 0, slowHint = false;

  function bridge() { return window.FBAndroid; }
  /** 기기 화면이 실제로 도는 주사율(앱이 알려줌): 시스템이 60Hz로 묶는지 구분용 */
  function curHzText() { try { var h = bridge() && bridge().getCurHz ? +bridge().getCurHz() : 0; return h ? ' | 기기 ' + Math.round(h) + 'Hz' : ''; } catch (e) { return ''; } }
  /** 기기 화면 주사율(앱이 알려줌). 없으면 지금까지 본 가장 짧은 프레임 간격으로 추정 */
  function displayHz() {
    var h = 0;
    try { if (bridge() && bridge().getHz) h = +bridge().getHz(); } catch (e) {}
    if (!(h > 20)) h = minFrameMs < 1e8 ? 1000 / minFrameMs : 60;
    return Math.min(h, targetFps + 1);
  }
  function toast(m) { try { if (bridge()) bridge().toast(m); } catch (e) {} }
  function setMode(on) { try { if (bridge()) bridge().onMode(on); } catch (e) {} }
  function getPref(k) { try { return bridge() ? (bridge().getPref(k) || '') : ''; } catch (e) { return ''; } }
  function setPref(k, v) { try { if (bridge()) bridge().setPref(k, v); } catch (e) {} }
  function applyRefresh() { try { if (bridge()) bridge().setRefresh(targetFps); } catch (e) {} }
  /** 자동 품질 시작 단계: 이 기기에서 마지막으로 안정적이던 단계(없으면 최저) */
  function startLevel() { var l = getPref('autolv'); return PRESETS[l] ? l : 'balanced'; }
  function activePreset() { return qualityMode === 'auto' ? autoLevel : qualityMode; }

  function loadPrefs() {
    qualityMode = getPref('quality') || 'auto';
    if (qualityMode !== 'auto' && !PRESETS[qualityMode]) qualityMode = 'auto';
    autoLevel = startLevel();
    targetFps = parseInt(getPref('target'), 10) || 120;
    if (TARGETS.indexOf(targetFps) < 0) targetFps = 120;
    fillMode = getPref('fill') === '1';
    osdOn = getPref('osd') !== '0';
    engineMode = getPref('engine') === 'classic' ? 'classic' : 'nn';
    lookCap = parseInt(getPref('look'), 10) || 500; if (LOOK_CAPS.indexOf(lookCap) < 0) lookCap = 500;
    audioSync = getPref('async') !== '0';
    smallVideo = getPref('smallv') !== '0';
    // 정지 판정(신경망 해상도 기준 픽셀), 모양 바뀜 처리(0이면 끔)
    NN_STILL = parseFloat(getPref('still')); if (!(NN_STILL >= 0)) NN_STILL = 0.35;
    NN_SNAP = getPref('snap') === '0' ? 0 : 1;
    NN_ASAP = getPref('asap') === '1';
    KEEP_ORIG = getPref('orig') !== '0';
    PASSTHRU = getPref('pass') === '1';
    if (getPref('interp') === '0') interpOn = false;
    ENH = getPref('enh'); if (ENH_MODES.indexOf(ENH) < 0) ENH = 'off';
    ANCH_MIN_GAP = parseFloat(getPref('anchgap')) || 70; // 이 간격(ms)보다 짧은 그림 쌍은 추가 시점 안 함
    ANCH_W = parseInt(getPref('anchw'), 10) || 0; // 추가 시점용 신경망 가로 크기(0이면 기본 신경망 사용)
    BASE_MS = parseFloat(getPref('base')) || 0; // 원본 프레임 간격(ms) 맞춤, 0이면 끔(휴대폰: 영상 시각이 정확해서 필요 없음)
    NN_SUB = parseFloat(getPref('subp')) || 0; // 자막 보호 영역(화면 아래에서부터 비율, 0이면 끔)
    NN_INFLIGHT = Math.max(1, Math.min(3, parseInt(getPref('inflight'), 10) || 1));
    BATCH_DOWN = parseFloat(getPref('bdown')) || 0.5; // GPU가 밀릴 때 프레임당 계산량을 얼마나 줄일지(PC는 덜 줄임)
    // 추가 계산 시점(예: '0.25,0.75'). 비워 두면 쌍마다 신경망 1회(휴대폰 기본)
    ANCHORS = (getPref('anch') || '').split(',').map(parseFloat).filter(function (x) { return x > 0.02 && x < 0.98 && Math.abs(x - 0.5) > 0.02; });
  }

  // ---------------------------------------------------------------- 셰이더

  var VS = '#version 300 es\n' +
    'out vec2 uv;\n' +
    'void main(){\n' +
    '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n' +
    '  uv = p;\n' +
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n' +
    '}\n';

  // 원본 -> 축소 밝기 (div x div 영역 평균)
  var FS_LUMA = '#version 300 es\n' +
    'precision mediump float;\n' +
    'uniform sampler2D tex; uniform vec2 texel; uniform float span;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec3 c = vec3(0.0);\n' +
    '  for (int j = 0; j < 3; j++) for (int i = 0; i < 3; i++) {\n' +
    '    vec2 off = (vec2(float(i), float(j)) - 1.0) * texel * span;\n' +
    '    c += texture(tex, uv + off).rgb;\n' +
    '  }\n' +
    '  vec3 m = c / 9.0; float y = dot(m, vec3(0.299, 0.587, 0.114));\n' +
    '  o = vec4(y, 0.5 + 0.564 * (m.b - y), 0.5 + 0.713 * (m.r - y), 1.0);\n' +
    '}\n';

  // 블록 매칭 + 서브픽셀 보정.
  // 후보: (이전 단계 값), 정지, 화면 전체 이동량 근처를 모두 탐색해 한 번 틀린 값이 이어지지 않게 한다.
  // 무늬 없는 단색 면은 어느 방향이든 똑같아 보이므로 탐색하지 않고 이전 단계 값을 쓰고, 신뢰도(a)를 낮게 둔다.
  var FS_FLOW = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D A; uniform sampler2D B; uniform sampler2D prevFlow;\n' +
    'uniform float lod; uniform vec2 texel; uniform int radius; uniform int prad; uniform float psz;\n' +
    'uniform int usePrev; uniform float lambda; uniform vec2 gbase;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'float cost(vec2 d){\n' +
    '  float s = 0.0;\n' +
    '  for (int j = -prad; j <= prad; j++) for (int i = -prad; i <= prad; i++) {\n' +
    '    vec2 off = vec2(float(i), float(j)) * texel * psz;\n' +
    '    vec3 q = abs(textureLod(A, uv + off, lod).rgb - textureLod(B, uv + off + d, lod).rgb);\n' +
    '    s += q.r + 0.8 * (q.g + q.b);\n' +
    '  }\n' +
    '  float n = float(2 * prad + 1);\n' +
    '  return s / (n * n);\n' +
    '}\n' +
    'float texture_(){\n' +
    '  vec3 c = textureLod(A, uv, lod).rgb; float s = 0.0;\n' +
    '  for (int j = -prad; j <= prad; j++) for (int i = -prad; i <= prad; i++) {\n' +
    '    vec3 q = abs(textureLod(A, uv + vec2(float(i), float(j)) * texel * psz, lod).rgb - c); s += q.r + 0.8 * (q.g + q.b);\n' +
    '  }\n' +
    '  float n = float(2 * prad + 1);\n' +
    '  return s / (n * n);\n' +
    '}\n' +
    'float penalty(vec2 d, vec2 p){\n' +
    '  return lambda * min(min(length(d / texel), length((d - gbase) / texel)), length((d - p) / texel));\n' +
    '}\n' +
    'void search(vec2 center, vec2 p, inout float best, inout vec2 bd){\n' +
    '  for (int y = -radius; y <= radius; y++) for (int x = -radius; x <= radius; x++) {\n' +
    '    vec2 d = center + vec2(float(x), float(y)) * texel;\n' +
    '    float c = cost(d) + penalty(d, p);\n' +
    '    if (c < best) { best = c; bd = d; }\n' +
    '  }\n' +
    '}\n' +
    'void main(){\n' +
    '  vec2 p = usePrev == 1 ? textureLod(prevFlow, uv, 0.0).rg : gbase;\n' +
    '  float tx = texture_();\n' +
    '  if (usePrev == 1 && tx < 0.012) { o = vec4(p, textureLod(prevFlow, uv, 0.0).b, 0.0); return; }\n' +
    '  float best = 1e9; vec2 bd = p;\n' +
    '  if (usePrev == 1) search(p, p, best, bd);\n' +
    '  search(vec2(0.0), p, best, bd);\n' +
    '  if (length((gbase - p) / texel) > 1.5 || usePrev == 0) search(gbase, p, best, bd);\n' +
    '  float c0 = cost(bd);\n' +
    '  float cxm = cost(bd - vec2(texel.x, 0.0)), cxp = cost(bd + vec2(texel.x, 0.0));\n' +
    '  float cym = cost(bd - vec2(0.0, texel.y)), cyp = cost(bd + vec2(0.0, texel.y));\n' +
    '  float dx = 0.0, dy = 0.0;\n' +
    '  float denx = cxm - 2.0 * c0 + cxp, deny = cym - 2.0 * c0 + cyp;\n' +
    '  if (denx > 1e-5) dx = clamp(0.5 * (cxm - cxp) / denx, -0.5, 0.5);\n' +
    '  if (deny > 1e-5) dy = clamp(0.5 * (cym - cyp) / deny, -0.5, 0.5);\n' +
    '  o = vec4(bd + vec2(dx, dy) * texel, c0, clamp(tx * 20.0, 0.0, 1.0));\n' +
    '}\n';

  // 그림 경계를 넘지 않는 가중 평균. 화면 전체 이동과 거의 같으면 정확히 맞춰 배경 떨림 제거.
  var FS_SMOOTH = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D src; uniform sampler2D guide; uniform vec2 texel;\n' +
    'uniform vec2 gflow; uniform vec2 cap;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec3 gc = textureLod(guide, uv, 0.0).rgb;\n' +
    '  vec2 acc = vec2(0.0); float ws = 0.0;\n' +
    '  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {\n' +
    '    vec2 q = uv + vec2(float(i), float(j)) * texel;\n' +
    '    vec4 f = texture(src, q);\n' +
    '    vec3 g = textureLod(guide, q, 0.0).rgb;\n' +
    '    float w = (0.02 + f.a) / (1.0 + f.b * 150.0) * exp(-float(i * i + j * j) * 0.15) * exp(-dot(abs(g - gc), vec3(1.0, 0.8, 0.8)) * 25.0);\n' +
    '    acc += f.rg * w; ws += w;\n' +
    '  }\n' +
    '  vec2 r = acc / max(ws, 1e-6);\n' +
    '  float near = length((r - gflow) * cap);\n' +
    '  r = mix(gflow, r, smoothstep(0.5, 1.5, near));\n' +
    '  o = vec4(r, 0.0, 1.0);\n' +
    '}\n';

  // 움직임 값 중간값 필터(3x3): 혼자 튀는 값을 없애 선이 찢어지는 것을 막는다
  var FS_MEDIAN = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D src; uniform vec2 texel;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void s2(inout float a, inout float b){ float t = min(a, b); b = max(a, b); a = t; }\n' +
    'float med9(float p0, float p1, float p2, float p3, float p4, float p5, float p6, float p7, float p8){\n' +
    '  s2(p1,p2); s2(p4,p5); s2(p7,p8); s2(p0,p1); s2(p3,p4); s2(p6,p7);\n' +
    '  s2(p1,p2); s2(p4,p5); s2(p7,p8); s2(p0,p3); s2(p5,p8); s2(p4,p7);\n' +
    '  s2(p3,p6); s2(p1,p4); s2(p2,p5); s2(p4,p7); s2(p4,p2); s2(p6,p4);\n' +
    '  s2(p4,p2);\n' +
    '  return p4;\n' +
    '}\n' +
    'void main(){\n' +
    '  vec4 c = texture(src, uv);\n' +
    '  vec2 a0 = texture(src, uv + vec2(-1.0, -1.0) * texel).rg, a1 = texture(src, uv + vec2(0.0, -1.0) * texel).rg;\n' +
    '  vec2 a2 = texture(src, uv + vec2( 1.0, -1.0) * texel).rg, a3 = texture(src, uv + vec2(-1.0, 0.0) * texel).rg;\n' +
    '  vec2 a5 = texture(src, uv + vec2( 1.0,  0.0) * texel).rg, a6 = texture(src, uv + vec2(-1.0, 1.0) * texel).rg;\n' +
    '  vec2 a7 = texture(src, uv + vec2( 0.0,  1.0) * texel).rg, a8 = texture(src, uv + vec2( 1.0, 1.0) * texel).rg;\n' +
    '  float mx = med9(a0.x, a1.x, a2.x, a3.x, c.x, a5.x, a6.x, a7.x, a8.x);\n' +
    '  float my = med9(a0.y, a1.y, a2.y, a3.y, c.y, a5.y, a6.y, a7.y, a8.y);\n' +
    '  o = vec4(mx, my, c.b, c.a);\n' +
    '}\n';

  // 보간 실패 영역 판정(그림 한 쌍마다): 움직임을 적용해도 두 그림이 안 맞거나,
  // 앞뒤 움직임이 서로 모순되는 곳. 주변까지 평균 내어 영역 단위로 판정한다.
  var FS_BAD = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D LA; uniform sampler2D LB; uniform sampler2D fab; uniform sampler2D fba;\n' +
    'uniform vec2 texel; uniform vec2 cap;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'float badAt(vec2 q){\n' +
    '  vec2 f = texture(fab, q).rg, g = texture(fba, q).rg;\n' +
    '  float e1 = abs(textureLod(LA, q, 0.0).r - textureLod(LB, q + f, 0.0).r);\n' +
    '  float e2 = abs(textureLod(LB, q, 0.0).r - textureLod(LA, q + g, 0.0).r);\n' +
    '  float c = length((f + texture(fba, q + f).rg) * cap);\n' +
    '  return max(smoothstep(0.2, 0.4, 0.5 * (e1 + e2)), smoothstep(12.0, 30.0, c));\n' +
    '}\n' +
    'void main(){\n' +
    '  float s = 0.0;\n' +
    '  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) s += badAt(uv + vec2(float(i), float(j)) * texel * 1.5);\n' +
    '  o = vec4(s / 9.0, 0.0, 0.0, 1.0);\n' +
    '}\n';

  // 그림 한 쌍마다 한 번: r = 고정 영역(두 그림의 같은 자리 색이 같음), g = 선(윤곽선) 강도
  var FS_MASK = '#version 300 es\n' +
    'precision mediump float;\n' +
    'uniform sampler2D FA; uniform sampler2D FB; uniform vec2 tx;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'float lum(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }\n' +
    'float maxc(vec3 v){ return max(v.r, max(v.g, v.b)); }\n' +
    'void main(){\n' +
    '  vec3 a0 = texture(FA, uv).rgb, b0 = texture(FB, uv).rgb;\n' +
    '  vec2 dx = vec2(tx.x * 1.5, 0.0), dy = vec2(0.0, tx.y * 1.5);\n' +
    '  vec3 al = texture(FA, uv - dx).rgb, ar = texture(FA, uv + dx).rgb, ad = texture(FA, uv - dy).rgb, au = texture(FA, uv + dy).rgb;\n' +
    '  vec3 bl = texture(FB, uv - dx).rgb, br = texture(FB, uv + dx).rgb, bd = texture(FB, uv - dy).rgb, bu = texture(FB, uv + dy).rgb;\n' +
    '  float sd = max(maxc(abs(a0 - b0)), max(max(maxc(abs(al - bl)), maxc(abs(ar - br))), max(maxc(abs(ad - bd)), maxc(abs(au - bu)))));\n' +
    '  float stat = 1.0 - smoothstep(0.015, 0.045, sd);\n' +
    '  float ea = abs(lum(ar) - lum(al)) + abs(lum(au) - lum(ad));\n' +
    '  float eb = abs(lum(br) - lum(bl)) + abs(lum(bu) - lum(bd));\n' +
    '  o = vec4(stat, smoothstep(0.12, 0.30, max(ea, eb)), 0.0, 1.0);\n' +
    '}\n';

  // 중간 프레임 합성 (출력 프레임마다 실행되므로 최대한 가볍게)
  var FS_INTERP = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D FA; uniform sampler2D FB; uniform sampler2D fab; uniform sampler2D fba; uniform sampler2D mask;\n' +
    'uniform mediump sampler2DArray proj; uniform float layer;\n' +
    'uniform float t; uniform vec2 px; uniform float gpan;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'float maxc(vec3 v){ return max(v.r, max(v.g, v.b)); }\n' +
    'void main(){\n' +
    '  vec2 f = texture(fab, uv).rg;\n' +
    '  f = texture(fab, uv - t * f).rg;\n' +
    '  vec2 g = texture(fba, uv).rg;\n' +
    '  g = texture(fba, uv - (1.0 - t) * g).rg;\n' +
    // 중간 시점으로 투영된 움직임이 있으면 그것을 쓴다(빠르고 가는 물체도 제자리에서 찾음)
    '  vec4 pr = texture(proj, vec3(uv, layer));\n' +
    '  if (pr.a > 0.25) { f = pr.rg / pr.a; g = -f; }\n' +
    '  vec2 pA = uv - t * f;\n' +
    '  vec2 pB = uv - (1.0 - t) * g;\n' +
    '  vec3 a = texture(FA, pA).rgb;\n' +
    '  vec3 b = texture(FB, pB).rgb;\n' +
    '  float eA = length((f + texture(fba, pA + f).rg) * px);\n' +
    '  float eB = length((g + texture(fab, pB + g).rg) * px);\n' +
    '  float cA = exp(-eA * eA * 0.02), cB = exp(-eB * eB * 0.02);\n' +
    '  float wA = (1.0 - t) * cA + 1e-4, wB = t * cB + 1e-4;\n' +
    '  vec3 col = (a * wA + b * wB) / (wA + wB);\n' +
    '  vec2 m = texture(mask, uv).rg;\n' +
    '  vec3 sa = texture(FA, uv).rgb, sb = texture(FB, uv).rgb;\n' +
    // 고정 영역 보호(자막, 로고, 테두리). 화면 전체가 패닝 중이면 움직임이 거의 없는 곳에서만 적용
    '  col = mix(col, mix(sa, sb, t), m.r * mix(1.0, 1.0 - smoothstep(0.5, 2.0, length(mix(f, -g, 0.5) * px)), smoothstep(1.0, 3.0, gpan)));\n' +
    '  o = vec4(col, 1.0);\n' +
    '}\n';

  var VS_SPLAT = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform highp sampler2D flow; uniform ivec2 fsize; uniform float tt; uniform float sgn; uniform vec2 gflow; uniform vec2 cap; uniform float psize;\n' +
    'out vec2 fv;\n' +
    'void main(){\n' +
    '  ivec2 q = ivec2(gl_VertexID % fsize.x, gl_VertexID / fsize.x);\n' +
    '  vec2 f = texelFetch(flow, q, 0).rg;\n' +
    '  vec2 p = (vec2(q) + 0.5) / vec2(fsize) + tt * f;\n' +
    '  fv = sgn * f;\n' +
    '  float rel = length((fv - gflow) * cap);\n' +
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.999 - 1.998 * clamp(rel / 300.0, 0.0, 1.0), 1.0);\n' +
    '  gl_PointSize = psize;\n' +
    '}\n';
  var FS_SPLAT = '#version 300 es\n' +
    'precision highp float;\n' +
    'in vec2 fv; out vec4 o;\n' +
    'void main(){ o = vec4(fv, 0.0, 1.0); }\n';

  // 신경망 모드 합성: 그림 쌍마다 t=0.5에서 구한 움직임(중간->A, 중간->B)을 시점 t에 맞게 비례로 늘이거나 줄여 쓴다
  var FS_NN = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D FA; uniform sampler2D FB; uniform sampler2D NF; uniform sampler2D NM; uniform sampler2D NF2; uniform sampler2D NM2;\n' +
    'uniform float w2; uniform float sa2; uniform float sb2; uniform vec2 nsize2;\n' +
    'uniform float t; uniform vec2 nsize; uniform float sa; uniform float sb; uniform float pure;\n' +
    'uniform float still; uniform float snap; uniform float subp;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec4 f = texture(NF, uv); float lg = texture(NM, uv).r;\n' +
    '  vec2 g0 = sa * f.xy / nsize, g1 = sb * f.zw / nsize;\n' +
    // 두 계산 시점 사이: 움직임을 시점 거리로 섞어서(화면을 두 번 겹치지 않고) 이어지게 -> 시점이 바뀌는 순간 튀지 않음
    '  if (w2 > 0.0) { vec4 h = texture(NF2, uv); g0 = mix(g0, sa2 * h.xy / nsize2, w2); g1 = mix(g1, sb2 * h.zw / nsize2, w2); lg = mix(lg, texture(NM2, uv).r, w2); f = mix(f, h, w2); }\n' +
    '  float m = 1.0 / (1.0 + exp(-lg));\n' +
    '  vec3 a = texture(FA, uv + g0).rgb;\n' +
    '  vec3 b = texture(FB, uv + g1).rgb;\n' +
    '  float wa = mix((1.0 - t) * m, m, pure), wb = mix(t * (1.0 - m), 1.0 - m, pure);\n' +
    '  vec3 c = (a * wa + b * wb) / max(wa + wb, 1e-6);\n' +
    // 모양이 바뀐 곳(두 쪽이 크게 다르고 섞는 비율도 애매한 곳): 반투명 겹침 대신 중간에서 바로 넘어감
    '  float dif = max(max(abs(a.r - b.r), abs(a.g - b.g)), abs(a.b - b.b));\n' +
    '  float unsure = 1.0 - abs(2.0 * m - 1.0);\n' +
    '  float k = snap * smoothstep(0.12, 0.3, dif) * smoothstep(0.35, 0.75, unsure);\n' +
    '  c = mix(c, t < 0.5 ? a : b, k);\n' +
    // 거의 안 움직이는 곳: 미세한 움직임으로 흔들지 않고 원본 두 장을 그 자리에서 섞음(일렁거림 방지)
    // 자막처럼 그 자리에 그대로 있는 글자(흰 글자/검은 테두리, 두 그림에서 같음): 움직임을 무시하고 원본 그대로
    '  if (subp > 0.0 && uv.y < subp) {\n' +
    '    vec2 px = 1.0 / vec2(textureSize(FA, 0));\n' +
    '    float wA = 0.0, dA = 0.0, wB = 0.0, dB = 0.0;\n' +
    '    for (int i = 0; i < 12; i++) {\n' +
    '      float an = float(i) * 0.5236; vec2 q = uv + vec2(cos(an), sin(an)) * px * (i < 6 ? 2.5 : 5.0);\n' +
    '      vec3 qa = texture(FA, q).rgb, qb = texture(FB, q).rgb;\n' +
    '      wA += step(0.93, min(min(qa.r, qa.g), qa.b)); dA += step(max(max(qa.r, qa.g), qa.b), 0.2);\n' +
    '      wB += step(0.93, min(min(qb.r, qb.g), qb.b)); dB += step(max(max(qb.r, qb.g), qb.b), 0.2);\n' +
    '    }\n' +
    // 자막 글자 주변: 다음 그림이 나올 때까지 앞 그림 그대로(자막은 그림이 바뀌는 순간에 바뀜). 같은 자막이면 어차피 같음
    '    float txt = max(step(1.0, wA) * step(1.0, dA), step(1.0, wB) * step(1.0, dB));\n' +
    '    c = mix(c, texture(FA, uv).rgb, txt);\n' +
    '  }\n' +
    '  float mv = max(length(f.xy), length(f.zw));\n' +
    '  float s = 1.0 - smoothstep(still * 0.5, still, mv);\n' +
    '  if (s > 0.0) { vec3 a0 = texture(FA, uv).rgb, b0 = texture(FB, uv).rgb; c = mix(c, mix(a0, b0, t), s); }\n' +
    '  o = vec4(c, 1.0);\n' +
    '}\n';

  var FS_BLIT = '#version 300 es\n' +
    'precision mediump float;\n' +
    'uniform sampler2D tex;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){ o = vec4(texture(tex, uv).rgb, 1.0); }\n';

  // ---------------------------------------------------------------- GL 도우미

  function sh(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function prog(fs, vs) {
    var p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs || VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    p.u = {};
    return p;
  }
  function U(p, n) { if (!(n in p.u)) p.u[n] = gl.getUniformLocation(p, n); return p.u[n]; }
  function newTex(lv, fmt, w, h, minF) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, lv, fmt, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minF);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  function newFbo(t) {
    var f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO 생성 실패');
    return f;
  }
  function bind(unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); }
  function draw() { gl.drawArrays(gl.TRIANGLES, 0, 3); }

  function initGl() {
    // desynchronized(저지연 화면 직접 출력): 휴대폰에서는 지연이 줄지만, PC(Windows)에서는 안 그린 프레임이 검게 나와 깜빡임 -> PC는 끔
    var desync = getPref('desync') !== '0';
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, desynchronized: desync, preserveDrawingBuffer: getPref('pdb') === '1' }); // pdb: 검수용 화면 저장에 필요
    if (!gl) throw new Error('이 브라우저에서 WebGL2를 쓸 수 없어요');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
      throw new Error('GPU가 필요한 기능(half float 렌더링)을 지원하지 않아요');
    }
    gl.bindVertexArray(gl.createVertexArray());
    P.luma = prog(FS_LUMA);
    P.flow = prog(FS_FLOW);
    P.smooth = prog(FS_SMOOTH);
    P.interp = prog(FS_INTERP);
    P.mask = prog(FS_MASK);
    P.median = prog(FS_MEDIAN);
    P.bad = prog(FS_BAD);
    P.blit = prog(FS_BLIT);
    P.nn = prog(FS_NN);
    if (netA) { try { netA.free(); } catch (e) {} } netA = null;
    net = null; nnW = nnH = 0; nnMs = 0; nnFence = null; jobs = []; nnBoost = 0; batchFences = []; batchCap = 8; batchSlow = false;
    if (engineMode === 'nn') initNet();
    P.splat = prog(FS_SPLAT, VS_SPLAT);
    capW = capH = 0;
  }

  // ---------------------------------------------------------------- 화질 개선(새 그림이 들어올 때 한 번)
  // a4k-*: Anime4K 복원 신경망(MIT, bloc97) - 압축 번짐/얼룩 제거(애니용). cas: 가벼운 선명화(실사용, AMD CAS 방식)
  var ENH_MODES = ['off', 'a4k-m', 'a4k-soft', 'a4k-s', 'cas'];
  var ENH_NAMES = { off: '끔', 'a4k-m': '애니 복원', 'a4k-soft': '애니 복원(부드럽게)', 'a4k-s': '애니 복원(가볍게)', cas: '선명화(실사)' };
  var ENH = 'off', enh = null, enhBtn = null;
  var FS_CAS = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D MAIN; uniform vec2 pt; uniform float sharp;\n' +
    'in vec2 uv; out vec4 fragColor;\n' +
    'vec3 T(float x, float y){ return texture(MAIN, uv + vec2(x, y) * pt).rgb; }\n' +
    'void main(){\n' +
    '  vec3 a = T(-1.,1.), b = T(0.,1.), c = T(1.,1.), d = T(-1.,0.), e = T(0.,0.), f = T(1.,0.), g = T(-1.,-1.), h = T(0.,-1.), i = T(1.,-1.);\n' +
    '  vec3 mn = min(min(min(d, e), min(f, b)), h); mn += min(mn, min(min(a, c), min(g, i)));\n' +
    '  vec3 mx = max(max(max(d, e), max(f, b)), h); mx += max(mx, max(max(a, c), max(g, i)));\n' +
    '  vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, 1e-4), 0.0, 1.0));\n' +
    '  vec3 w = amp * (-1.0 / mix(8.0, 5.0, sharp));\n' +
    '  vec3 o = (b * w + d * w + f * w + h * w + e) / (1.0 + 4.0 * w);\n' +
    '  fragColor = vec4(clamp(o, 0.0, 1.0), 1.0);\n' +
    '}\n';
  function enhInit() {
    enhFree();
    if (ENH === 'off' || !capW || !gl) return;
    try {
      var key = { 'a4k-m': 'M', 'a4k-soft': 'SoftM', 'a4k-s': 'S' }[ENH], passes;
      if (ENH === 'cas') passes = [{ binds: ['MAIN'], save: 'MAIN', src: FS_CAS }];
      else {
        if (!window.FBA4K || !window.FBA4K[key]) throw new Error('복원 신경망 파일이 없어요');
        passes = window.FBA4K[key];
      }
      var e = { passes: [], tex: {}, fbo: gl.createFramebuffer(), out: newTex(1, gl.RGBA8, capW, capH, gl.LINEAR), ms: 0 };
      for (var i = 0; i < passes.length; i++) {
        var ps = passes[i];
        if (ps.save !== 'MAIN' && !e.tex[ps.save]) e.tex[ps.save] = newTex(1, gl.RGBA16F, capW, capH, gl.NEAREST);
        e.passes.push({ p: prog(ps.src), binds: ps.binds, save: ps.save });
      }
      enh = e;
    } catch (err) { enh = null; toast('화질 개선을 쓸 수 없어요: ' + (err.message || err)); }
  }
  function enhFree() {
    if (!enh) return;
    for (var k in enh.tex) gl.deleteTexture(enh.tex[k]);
    for (var i = 0; i < enh.passes.length; i++) gl.deleteProgram(enh.passes[i].p);
    gl.deleteTexture(enh.out); gl.deleteFramebuffer(enh.fbo);
    enh = null;
  }
  /** 칸 s의 그림을 개선해서 바꿔 넣는다(결과 텍스처와 맞바꿈: 복사 없음) */
  function enhance(s) {
    if (!enh) return;
    var sl = slots[s], src = sl.tex, i, j;
    gl.bindFramebuffer(gl.FRAMEBUFFER, enh.fbo);
    gl.viewport(0, 0, capW, capH);
    for (i = 0; i < enh.passes.length; i++) {
      var P0 = enh.passes[i];
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, P0.save === 'MAIN' ? enh.out : enh.tex[P0.save], 0);
      gl.useProgram(P0.p);
      for (j = 0; j < P0.binds.length; j++) {
        bind(j, P0.binds[j] === 'MAIN' ? src : enh.tex[P0.binds[j]]);
        gl.uniform1i(U(P0.p, P0.binds[j]), j);
      }
      gl.uniform2f(U(P0.p, 'pt'), 1 / capW, 1 / capH);
      gl.uniform1f(U(P0.p, 'sharp'), 0.6);
      draw();
    }
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    sl.tex = enh.out; enh.out = src;
    D.enh = (D.enh || 0) + 1;
  }

  // ---------------------------------------------------------------- 작업용 텍스처

  function freeTextures() {
    enhFree();
    if (!capW) return;
    var i;
    for (i = 0; i < slots.length; i++) {
      var sl = slots[i];
      gl.deleteTexture(sl.tex); gl.deleteTexture(sl.luma); gl.deleteBuffer(sl.pbo);
      if (sl.fence) gl.deleteSync(sl.fence);
    }
    for (i = 0; i < sets.length; i++) {
      var st = sets[i];
      if (st.ab) {
        gl.deleteTexture(st.ab); gl.deleteTexture(st.ba); gl.deleteTexture(st.mask);
        gl.deleteFramebuffer(st.abFbo); gl.deleteFramebuffer(st.baFbo); gl.deleteFramebuffer(st.maskFbo);
        gl.deleteTexture(st.bad); gl.deleteFramebuffer(st.badFbo); gl.deleteTexture(st.proj);
      }
      if (st.nflow) { gl.deleteTexture(st.nflow); gl.deleteTexture(st.nmask); }
      freeAnchors(st);
      for (var k = 0; k < st.projFbo.length; k++) gl.deleteFramebuffer(st.projFbo[k]);
    }
    gl.deleteRenderbuffer(projDepth);
    for (i = 0; i < lvTex.length; i++) { gl.deleteTexture(lvTex[i]); gl.deleteFramebuffer(lvFbo[i]); }
    gl.deleteFramebuffer(lumaFbo);
    gl.deleteTexture(medTex); gl.deleteFramebuffer(medFbo);
    slots = []; sets = []; lvTex = []; lvFbo = [];
    capW = capH = 0;
  }

  function resetTimeline() {
    pending = []; pairs = []; lastDistinct = -1; passLast = -1; dirty = true;
    for (var i = 0; i < slots.length; i++) {
      if (slots[i].fence) { gl.deleteSync(slots[i].fence); slots[i].fence = null; }
      slots[i].state = 'free';
    }
  }

  function alloc(w, h) {
    freeTextures();
    capW = w; capH = h;
    procDiv = PRESETS[activePreset()].div;
    allocNnW = PRESETS[activePreset()].nnW;
    if (net) {
      var ns = FBRife.fitSize(PRESETS[activePreset()].nnW, capW, capH);
      nnW = ns[0]; nnH = ns[1];
      try { net.setSize(nnW, nnH); } catch (e) { netFail(e); }
    }
    lumaW = Math.max(8, Math.floor(capW / procDiv));
    lumaH = Math.max(8, Math.floor(capH / procDiv));
    levels = 1 + Math.floor(Math.log(Math.max(lumaW, lumaH)) / Math.LN2);
    thumbW = Math.max(1, lumaW >> THUMB_LEVEL);
    thumbH = Math.max(1, lumaH >> THUMB_LEVEL);
    thumbBuf = new Uint8Array(thumbW * thumbH * 4);
    maskW = Math.max(1, capW >> 1);
    maskH = Math.max(1, capH >> 1);
    var i;
    for (i = 0; i < NSLOT; i++) {
      var pbo = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, thumbW * thumbH * 4, gl.STREAM_READ);
      slots.push({
        tex: newTex(1, gl.RGBA8, capW, capH, gl.LINEAR),
        luma: newTex(levels, gl.RGBA8, lumaW, lumaH, gl.LINEAR_MIPMAP_NEAREST),
        thumb: new Uint8Array(thumbW * thumbH),
        pbo: pbo, fence: null, state: 'free', mean: 0, media: 0, disp: 0
      });
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    enhInit();
    lumaFbo = newFbo(slots[0].luma);
    for (i = 0; i < LEVELS.length; i++) {
      lvW[i] = Math.max(1, lumaW >> LEVELS[i].lod);
      lvH[i] = Math.max(1, lumaH >> LEVELS[i].lod);
      lvTex[i] = newTex(1, gl.RGBA16F, lvW[i], lvH[i], gl.LINEAR);
      lvFbo[i] = newFbo(lvTex[i]);
    }
    projDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, projDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, lumaW, lumaH);
    medTex = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);
    medFbo = newFbo(medTex);
    for (i = 0; i < (net ? NSET_NN : NSET); i++) {
      if (net) {
        // 신경망 모드: 움직임/섞는 비율(신경망 해상도)만 있으면 된다(기본 엔진용 큰 텍스처 생략 -> 칸을 더 많이)
        sets.push({ projFbo: [], nn: false, nw: nnW, nh: nnH, nflow: newTex(1, gl.RGBA16F, nnW, nnH, gl.LINEAR), nmask: newTex(1, gl.RGBA16F, nnW, nnH, gl.LINEAR) });
        continue;
      }
      var ab = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);
      var ba = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);
      var mk = newTex(1, gl.RGBA8, maskW, maskH, gl.LINEAR);
      var bd = newTex(1, gl.R8, lumaW, lumaH, gl.LINEAR);
      var pj = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, pj);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, lumaW, lumaH, NPROJ);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      var pf = [];
      for (var k = 0; k < NPROJ; k++) {
        var fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, pj, 0, k);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, projDepth);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('FBO 생성 실패(투영)');
        pf.push(fb);
      }
      sets.push({ ab: ab, abFbo: newFbo(ab), ba: ba, baFbo: newFbo(ba), mask: mk, maskFbo: newFbo(mk),
        bad: bd, badFbo: newFbo(bd), proj: pj, projFbo: pf, nflow: null, nmask: null, nn: false });
    }
    resetTimeline();
    resize();
  }

  function slotUsed(i) {
    if (i === lastDistinct || slots[i].state === 'pending') return true;
    for (var k = 0; k < pairs.length; k++) if (pairs[k].a === i || pairs[k].b === i) return true;
    return false;
  }
  function freeSlot() {
    for (var i = 0; i < slots.length; i++) if (!slotUsed(i)) return i;
    return -1;
  }
  function freeSet() {
    for (var i = 0; i < sets.length; i++) {
      var used = false;
      for (var k = 0; k < pairs.length; k++) if (pairs[k].set === i) used = true;
      if (!used) return i;
    }
    return -1;
  }

  // ---------------------------------------------------------------- 화면 전체 이동량(카메라 패닝) - CPU

  function shiftCost(a, b, dx, dy) {
    var w = thumbW, h = thumbH, s = 0, n = 0;
    var x0 = Math.max(0, -dx), x1 = Math.min(w, w - dx), y0 = Math.max(0, -dy), y1 = Math.min(h, h - dy);
    for (var y = y0; y < y1; y++) {
      var ra = y * w, rb = (y + dy) * w + dx;
      for (var x = x0; x < x1; x++) { s += Math.abs(a[ra + x] - b[rb + x]); n++; }
    }
    return n > (w * h) / 4 ? s / n : 1e9;
  }

  /** 반환: [이동량x(썸네일 px), 이동량y, 보정 후 평균 차이] */
  function globalMotion(a, b) {
    var R = Math.min(GLOBAL_SEARCH, Math.floor(Math.min(thumbW, thumbH) / 3));
    var best = 1e9, bx = 0, by = 0, x, y;
    for (y = -R; y <= R; y++) for (x = -R; x <= R; x++) {
      var c = shiftCost(a, b, x, y) + 0.03 * Math.sqrt(x * x + y * y);
      if (c < best) { best = c; bx = x; by = y; }
    }
    var c0 = shiftCost(a, b, bx, by), fx = bx, fy = by;
    var cxm = shiftCost(a, b, bx - 1, by), cxp = shiftCost(a, b, bx + 1, by);
    var cym = shiftCost(a, b, bx, by - 1), cyp = shiftCost(a, b, bx, by + 1);
    var dnx = cxm - 2 * c0 + cxp, dny = cym - 2 * c0 + cyp;
    if (dnx > 1e-6 && cxm < 1e8 && cxp < 1e8) fx += Math.max(-0.5, Math.min(0.5, 0.5 * (cxm - cxp) / dnx));
    if (dny > 1e-6 && cym < 1e8 && cyp < 1e8) fy += Math.max(-0.5, Math.min(0.5, 0.5 * (cym - cyp) / dny));
    return [fx, fy, c0];
  }

  // ---------------------------------------------------------------- 프레임 입력 (기다리지 않는 구조)

  function ingest(media, disp) {
    var w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    if (w !== capW || h !== capH || (!net && procDiv !== PRESETS[activePreset()].div)) alloc(w, h);
    else if (net && allocNnW !== PRESETS[activePreset()].nnW) resizeNet();
    pollPending();
    var s = freeSlot();
    if (s < 0) return; // 처리가 밀리면 이번 프레임은 건너뜀
    var sl = slots[s];

    bind(0, sl.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch (e) {
      toast('이 영상은 사이트 보안 정책 때문에 읽을 수 없어요');
      FB.stop();
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, lumaFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sl.luma, 0);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.useProgram(P.luma);
    bind(0, sl.tex);
    gl.uniform1i(U(P.luma, 'tex'), 0);
    gl.uniform2f(U(P.luma, 'texel'), 1 / capW, 1 / capH);
    gl.uniform1f(U(P.luma, 'span'), procDiv / 3);
    draw();
    bind(0, sl.luma);
    gl.generateMipmap(gl.TEXTURE_2D);

    // 썸네일을 PBO로 비동기 복사 -> 나중에 완료되면 읽는다(GPU를 기다리지 않음)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sl.luma, THUMB_LEVEL);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, sl.pbo);
    gl.readPixels(0, 0, thumbW, thumbH, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    sl.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    sl.state = 'pending';
    sl.media = media;
    sl.disp = disp;
    sl.vdisp = 0;
    sl.serial = ++serial;
    pending.push(s);
  }

  function pollPending() {
    while (pending.length) {
      var s = pending[0], sl = slots[s];
      if (gl.getSyncParameter(sl.fence, gl.SYNC_STATUS) !== gl.SIGNALED) break;
      gl.deleteSync(sl.fence);
      sl.fence = null;
      pending.shift();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, sl.pbo);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, thumbBuf);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      var n = thumbW * thumbH, th = sl.thumb, sum = 0, i;
      for (i = 0; i < n; i++) { th[i] = thumbBuf[i * 4]; sum += th[i]; }
      sl.mean = sum / n;
      sl.state = 'free';

      if (sum < n * 3 && !video.paused) {
        if (++blackCount === BLACK_FRAMES) toast('영상이 검게 읽혀요. DRM으로 보호된 영상이면 보간할 수 없어요.');
      } else {
        blackCount = 0;
      }

      if (lastDistinct >= 0) {
        // 같은 그림인지: 전체 평균 차이가 작고, 눈에 띄게 바뀐 칸도 없어야 같은 그림.
        // (입이나 눈만 움직이는 장면은 평균 차이가 거의 0이라 평균만 보면 새 그림을 놓친다)
        // 라프텔 실측: 그림 유지 프레임의 칸 차이는 최대 7 정도, 입 움직임은 2칸이 12~37 정도 바뀜
        var r = slots[lastDistinct].thumb, d = 0, loc = 0, big = 0, e;
        for (i = 0; i < n; i++) { e = Math.abs(th[i] - r[i]); d += e; if (e > LOCAL_DIFF) { loc++; if (e > LOCAL_BIG) big++; } }
        if (d <= DUP * n && loc < LOCAL_CELLS && big === 0) continue; // 같은 그림 유지 프레임
      }
      onDistinct(s);
    }
  }

  /** 원본 프레임 간격 자동 추정(BASE_MS<0): 최근 그림 간격들이 24/25/30/60fps 중 어느 간격의 배수에 가장 잘 맞는지 */
  var baseGaps = [], baseCur = 0, baseN = 0;
  function autoBase(g) {
    if (g > 5 && g < 400) { baseGaps.push(g); if (baseGaps.length > 60) baseGaps.shift(); }
    if (++baseN % 15 !== 0 || baseGaps.length < 20) return baseCur;
    var C = [41.708, 40, 33.367, 16.683], best = 0, bestE = 1e9;
    for (var c = 0; c < C.length; c++) {
      var e = 0;
      for (var i = 0; i < baseGaps.length; i++) { var k = Math.max(1, Math.round(baseGaps[i] / C[c])); e += Math.abs(baseGaps[i] - k * C[c]) / C[c]; }
      e /= baseGaps.length;
      if (e < bestE - 0.01) { bestE = e; best = C[c]; }
    }
    baseCur = bestE < 0.12 ? best : 0; // 잘 안 맞으면(가변 프레임 등) 보정 안 함
    return baseCur;
  }
  function onDistinct(b) {
    enhance(b);
    srcCount++;
    dirty = true;
    var a = lastDistinct;
    lastDistinct = b;
    if (a < 0) return;
    var A = slots[a], B = slots[b];
    // 캡처 시각 흔들림 보정(PC 창 캡처는 그림이 도착하는 시각이 ±10ms 흔들려 움직임 속도가 들쭉날쭉 -> 끊겨 보임).
    // 원본 프레임 간격(BASE_MS, 24fps)의 배수에 가까우면 그 배수로 맞추고, 실제 시각과 너무 벌어지면 다시 실제 시각으로
    B.vdisp = B.disp;
    var base = BASE_MS < 0 ? autoBase(B.disp - A.disp) : BASE_MS;
    if (base > 0) {
      var BASE = base, av = A.vdisp || A.disp, gap = B.disp - av, k = Math.round(gap / BASE);
      if (k >= 1 && Math.abs(gap - k * BASE) < BASE * 0.35) {
        var v = av + k * BASE;
        if (Math.abs(v - B.disp) < 25) B.vdisp = v;
      }
    }
    var rate = video.playbackRate || 1;
    var dur = (B.media - A.media) * 1000 / rate;

    var cut = !(dur > 0) || dur > MAX_INTERVAL;
    var gm = [0, 0, 0];
    if (!cut) {
      gm = globalMotion(A.thumb, B.thumb);
      if (gm[2] > SCENE_CUT) { cut = true; cutTotal++; }
    }

    if (!(dur > 0) || dur > MAX_INTERVAL) {
      // 일시정지/탐색 뒤: 시간축을 새로 시작
      pairs = [];
      return;
    }

    // 지연(L): 최근 그림 간격 중 가장 긴 것 + 여유. 늘어날 땐 바로, 줄어들 땐 천천히.
    recentDur.push(dur);
    if (recentDur.length > 16) recentDur.shift();
    if (audioOn()) {
      // 소리 맞춤: 지연을 고정(움직이면 소리가 늘어지거나 깨짐). 고정 지연 전체가 미리 계산 여유가 된다
      latency = lookCap;
    } else {
      var cap = net ? 300 : MAX_LATENCY;
      var want = Math.min(cap, Math.max(60, Math.max.apply(null, recentDur) + 30 + (net ? nnBoost : 0)));
      latency = want > latency ? want : latency * 0.97 + want * 0.03;
    }

    var set = cut ? -1 : freeSet();
    if (cut) D.cut++; else if (set < 0) D.noset++;
    if (!cut && set >= 0) {
      if (net) { if (interpOn) runNet(a, b, sets[set], set, (A.vdisp || A.disp) + latency); else sets[set].nn = false; }
      else {
      sets[set].nn = false;
      var gs = [gm[0] / thumbW, gm[1] / thumbH];
      computeFlow(a, b, sets[set].abFbo, gs);
      computeFlow(b, a, sets[set].baFbo, [-gs[0], -gs[1]]);
      computeMask(a, b, sets[set]);
      computeProj(sets[set], gs);
      }
    }
    var start = (A.vdisp || A.disp) + latency, end = B.vdisp + latency;
    var now = performance.now();
    if (pairs.length) start = Math.max(start, pairs[pairs.length - 1].end);
    if (end <= now) { D.late++; pairs = []; return; } // 너무 늦게 도착: 건너뜀
    pairs.push({ a: a, b: b, set: set, start: start, end: end });
    if (set >= 0) D.pairs++;
  }

  // ---------------------------------------------------------------- 신경망(RIFE 4.16 lite) 모드

  function b64ToU16(parts) {
    var total = 0, i, bins = [];
    for (i = 0; i < parts.length; i++) { var s = atob(parts[i]); bins.push(s); total += s.length; }
    var u8 = new Uint8Array(total), o = 0;
    for (i = 0; i < bins.length; i++) { var s2 = bins[i]; for (var k = 0; k < s2.length; k++) u8[o++] = s2.charCodeAt(k); }
    return new Uint16Array(u8.buffer);
  }

  /** 가중치는 앱에서 받아 페이지에 한 번만 보관(window.__FBW) */
  function netWeights() {
    if (window.__FBW) return window.__FBW;
    var br = bridge();
    if (!br || !br.nnMeta) throw new Error('신경망 가중치를 받을 수 없어요(앱 업데이트 필요)');
    var meta = br.nnMeta(), n = br.nnParts(), parts = [];
    for (var i = 0; i < n; i++) parts.push(br.nnPart(i));
    window.__FBW = { meta: meta, w: b64ToU16(parts) };
    return window.__FBW;
  }

  /** 메뉴 '속도 측정': 두 신경망 방식(텍스처/유니폼 버퍼)을 품질 단계 크기별로 재고, 빠른 방식을 이 기기에 기억 */
  function runBench() {
    if (!net || !capW || lastDistinct < 0) { toast('영상을 재생한 뒤 측정해 주세요'); return; }
    toast('측정 중(몇 초 멈춰요)');
    setTimeout(function () {
      try {
        jobs = [];
        var sizes = [], lv = ['high', 'balanced', 'saver', 'min'];
        for (var i = 0; i < lv.length; i++) sizes.push(FBRife.fitSize(PRESETS[lv[i]].nnW, capW, capH));
        var src = slots[lastDistinct].tex, r = net.bench(src, src, sizes, ['tex', 'ubo']);
        var cur = nnW + 'x' + nnH, t = r['tex ' + cur], u = r['ubo ' + cur], best = (u && t && u < t) ? 'ubo' : 'tex';
        net.mode = best; setPref('nnmode', best);
        var lines = ['속도 측정(신경망 1회 ms, 낮을수록 빠름)'];
        for (var j = 0; j < sizes.length; j++) {
          var k = sizes[j][0] + 'x' + sizes[j][1];
          lines.push(PRESETS[lv[j]].name + ' ' + k + ': 텍스처 ' + r['tex ' + k] + ' / 버퍼 ' + (r['ubo ' + k] !== undefined ? r['ubo ' + k] : '불가' + (net.uboErr ? '(' + net.uboErr + ')' : '')));
        }
        lines.push('선택: ' + (best === 'ubo' ? '버퍼' : '텍스처'));
        // 화면 그리기 1회 비용(보간 합성 + 화면 출력): 이게 크면 신경망과 무관하게 화면 갱신이 떨어짐
        var px = new Uint8Array(4), t0 = performance.now(), n = 20;
        for (var d = 0; d < n; d++) { render(pairs.length ? pairs[0] : null, pairs.length ? (pairs[0].start + pairs[0].end) / 2 : 0); }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        lines.push('화면 그리기 1회 ' + ((performance.now() - t0) / n).toFixed(1) + 'ms (캔버스 ' + canvas.width + 'x' + canvas.height + ')');
        benchText = lines.join('\n'); benchUntil = performance.now() + 30000;
        net.key = [null, null];
        for (var q = 0; q < pairs.length; q++) { var p = pairs[q]; if (p.set >= 0 && !sets[p.set].nn) runNet(p.a, p.b, sets[p.set], p.set, p.start); }
        updateOsd();
      } catch (e) { toast('측정 실패: ' + (e.message || e)); }
    }, 50);
  }

  function initNet() {
    try {
      if (!window.FBRife) throw new Error('신경망 코드가 없어요');
      var W = netWeights();
      net = FBRife.loadNet(gl, W.meta, W.w);
      if (getPref('nnmode') === 'ubo' && net.uboOk) net.mode = 'ubo';
      nnFail = '';
    } catch (e) { netFail(e); }
  }

  function netFail(e) {
    net = null; nnFail = String(e && e.message || e);
    toast('신경망 모드를 쓸 수 없어 기본 엔진으로 동작해요: ' + nnFail);
  }

  /** 신경망 작업을 대기열에 넣는다(실제 계산은 runJobs가 프레임마다 나눠서) */
  function runNet(a, b, st, setIdx, deadline) {
    st.nn = false;
    // 마감 전에 못 끝낼 작업은 넣지 않는다(어차피 버려질 계산이 GPU를 잡아먹어 화면이 느려짐).
    // 처리 능력 = 프레임당 단계 수(batchCap) x 초당 프레임
    if (deadline && rafPerSec > 0 && jobs.length) {
      var remain = 0;
      for (var q = 0; q < jobs.length; q++) if (jobs[q].extra < 0) remain += jobs[q].job.steps.length - jobs[q].job.i;
      var cap = batchCap * rafPerSec / 1000, need = remain + 62;
      if (need > cap * (deadline - performance.now()) * 0.9) { D.skip++; return; }
    }
    if (st.nw !== nnW || st.nh !== nnH) {
      // 품질 단계가 바뀐 뒤 처음 쓰는 칸: 새 크기로 다시 만든다(이미 계산된 다른 칸은 옛 크기 그대로 써도 됨)
      gl.deleteTexture(st.nflow); gl.deleteTexture(st.nmask);
      st.nflow = newTex(1, gl.RGBA16F, nnW, nnH, gl.LINEAR); st.nmask = newTex(1, gl.RGBA16F, nnW, nnH, gl.LINEAR);
      st.nw = nnW; st.nh = nnH;
    }
    for (var q = jobs.length - 1; q >= 0; q--) if (jobs[q].set === setIdx) jobs.splice(q, 1);
    st.ad = [];
    for (q = 0; q < pairs.length; q++) if (pairs[q].set === setIdx) pairs[q].pts = null;
    try {
      // 기본 작업(t=0.5)은 추가 시점 작업보다 앞에 둔다: 추가 작업은 남는 힘으로만
      var main = { set: setIdx, st: st, extra: -1, job: net.job(slots[a].tex, slots[a].serial, slots[b].tex, slots[b].serial, 0.5, st.nflow, st.nmask), t0: 0 };
      var at = jobs.length;
      // 추가 시점 작업이 계산 중이면 중단하고 처음부터 다시 하게 한다(기본 작업이 늦지 않게).
      // 신경망 안 중간 결과는 버리고, 그림 칸도 다시 읽게 한다(읽던 중 끊겼을 수 있음)
      // 추가 작업이 따로 둔 신경망(netA)에서 돌고 있으면 서로 섞이지 않으므로 끊지 않고 기본 작업을 맨 앞에 넣는다
      var sepA = jobs.length && jobs[0].extra >= 0 && jobs[0].net && jobs[0].net !== net;
      if (!sepA && jobs.length && jobs[0].extra >= 0 && jobs[0].job.i > 0 && jobs[0].job.i < jobs[0].job.steps.length * 0.6) { jobs[0].job.i = 0; (jobs[0].net || net).key = [null, null]; D.preempt = (D.preempt || 0) + 1; }
      // 계산 중인 작업(맨 앞, 중단하지 않은 것)은 끊지 않고 그 뒤에
      for (q = jobs.length && jobs[0].job.i > 0 && !sepA ? 1 : 0; q < jobs.length; q++) if (jobs[q].extra >= 0) { at = q; break; }
      jobs.splice(at, 0, main);
      // 추가 시점(PC 등 여유 있는 GPU): 그 시점에서 신경망을 따로 돌려 비례 추정보다 정확하게
      // 그림 간격이 짧으면(초당 그림이 많은 장면) 한 번 계산으로 충분하고 GPU도 모자라므로 추가 계산은 하지 않는다
      var gapMs = slots[b].disp - slots[a].disp;
      if (ANCHORS.length && gapMs >= ANCH_MIN_GAP) {
        // 추가 시점은 따로 둔 작은 신경망(ANCH_W)으로: GPU 부담을 줄여 시점을 더 촘촘하게
        var AN = anchorNet(), aw = AN.size[0], ah = AN.size[1];
        if (!st.af || st.aw !== aw || st.ah !== ah || st.af.length !== ANCHORS.length) {
          freeAnchors(st); st.af = []; st.am = [];
          for (q = 0; q < ANCHORS.length; q++) { st.af.push(newTex(1, gl.RGBA16F, aw, ah, gl.LINEAR)); st.am.push(newTex(1, gl.RGBA16F, aw, ah, gl.LINEAR)); }
          st.aw = aw; st.ah = ah;
        }
        for (q = 0; q < Math.min(anchLevel, ANCHORS.length); q++) // 설정 순서가 우선순위
          jobs.push({ set: setIdx, st: st, extra: q, net: AN, job: AN.job(slots[a].tex, slots[a].serial, slots[b].tex, slots[b].serial, ANCHORS[q], st.af[q], st.am[q]), t0: 0 });
      }
    } catch (e) { netFail(e); }
  }
  /** 추가 시점용 신경망: ANCH_W가 기본보다 작으면 따로 하나 더 만든다(가중치는 같음) */
  function anchorNet() {
    if (!(ANCH_W > 0) || ANCH_W > allocNnW) return net; // 같은 크기여도 따로 둔다(기본 작업이 끼어들 때 추가 작업을 다시 시작하지 않아도 됨)
    var ns = FBRife.fitSize(ANCH_W, capW, capH);
    if (!netA) { var W = netWeights(); netA = FBRife.loadNet(gl, W.meta, W.w); netA.mode = net.mode; }
    if (!netA.size || netA.size[0] !== ns[0] || netA.size[1] !== ns[1]) {
      // 크기가 바뀌면 계산 중이던 추가 작업은 버림(작은 신경망 안의 중간 결과가 무효)
      for (var q = jobs.length - 1; q >= 0; q--) if (jobs[q].net === netA) jobs.splice(q, 1);
      netA.setSize(ns[0], ns[1]);
    }
    return netA;
  }
  function freeAnchors(st) {
    if (!st.af) return;
    for (var i = 0; i < st.af.length; i++) { gl.deleteTexture(st.af[i]); gl.deleteTexture(st.am[i]); }
    st.af = null; st.am = null; st.ad = [];
  }

  /** 프레임마다: 마감(해당 구간이 화면에 나올 시각)까지 남은 프레임 수에 맞춰 단계를 나눠 실행 */
  /** 품질 단계 변경: 영상 프레임과 진행 중인 구간은 그대로 두고 신경망 크기만 바꾼다(멈춤 없이) */
  function resizeNet() {
    allocNnW = PRESETS[activePreset()].nnW;
    var ns = FBRife.fitSize(allocNnW, capW, capH);
    nnW = ns[0]; nnH = ns[1];
    jobs = [];
    for (var s2 = 0; s2 < sets.length; s2++) sets[s2].ad = [];
    for (s2 = 0; s2 < pairs.length; s2++) pairs[s2].pts = null; // 고정해 둔 계산 결과(텍스처)가 바뀔 수 있음
    try { net.setSize(nnW, nnH); } catch (e) { netFail(e); return; }
    // 아직 계산이 안 끝난 구간은 새 크기로 다시 계산
    for (var i = 0; i < pairs.length; i++) {
      var p = pairs[i];
      if (p.set >= 0 && !sets[p.set].nn) runNet(p.a, p.b, sets[p.set], p.set, p.start);
    }
  }

  function runJobs(now) {
    var frameMs = minFrameMs < 1e8 ? minFrameMs : 16.7, budget = 0, k;
    // 이미 사라진 구간의 작업은 버린다
    while (jobs.length && !pairUsesSet(jobs[0].set)) jobs.shift();
    if (!jobs.length) return;
    var remain = 0;
    for (k = 0; k < jobs.length; k++) {
      var J = jobs[k], pr = pairOfSet(J.set);
      if (J.extra >= 0) continue;
      remain += J.job.steps.length - J.job.i;
      var frames = pr ? Math.max(1, (pr.start - now) / frameMs - 1) : 1;
      budget = Math.max(budget, Math.ceil(remain / frames));
    }
    // GPU가 앞 묶음을 아직 못 끝냈으면 이번 프레임은 넣지 않는다(쌓이면 화면 출력이 그 뒤에 밀려 멈칫함).
    // 다음 프레임까지 못 끝낼 만큼 무거우면 묶음 크기를 줄이고, 제때 끝나면 조금씩 늘린다.
    // 끝난 묶음 정리. 아직 안 끝난 묶음이 허용 개수(PC는 2: GPU가 쉬지 않게)만큼 있으면 이번 프레임은 쉼
    while (batchFences.length && gl.getSyncParameter(batchFences[0], gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(batchFences.shift());
      if (!batchSlow) batchCap = Math.min(80, batchCap + 1);
      batchSlow = false;
    }
    if (batchFences.length >= NN_INFLIGHT) {
      if (!batchSlow) { batchCap = Math.max(1, Math.floor(batchCap * BATCH_DOWN)); batchSlow = true; D.slow = (D.slow || 0) + 1; }
      return;
    }
    // PC처럼 GPU가 넉넉하면 마감에 맞춰 나누지 않고 바로 계산(마감 직전에 끝나게 나누면 조금만 밀려도 놓침)
    budget = ANCHORS.length || NN_ASAP ? batchCap : Math.max(1, Math.min(budget, batchCap));
    try {
      while (budget > 0 && jobs.length) {
        var j = jobs[0];
        if (!j.t0) j.t0 = now;
        j.job.steps[j.job.i++]();
        budget--;
        if (j.job.done()) {
          jobs.shift();
          if (j.extra >= 0) { j.st.ad[j.extra] = true; D.anch = (D.anch || 0) + 1; }
          else {
            j.st.nn = true;
            nnDone++;
            var ms = performance.now() - j.t0;
            nnMs = nnMs ? nnMs * 0.8 + ms * 0.2 : ms;
          }
          while (jobs.length && !pairUsesSet(jobs[0].set)) jobs.shift();
        }
      }
      batchFences.push(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
      gl.flush();
    } catch (e) { jobs = []; netFail(e); }
  }

  function pairUsesSet(s) { for (var i = 0; i < pairs.length; i++) if (pairs[i].set === s) return true; return false; }
  function pairOfSet(s) { for (var i = 0; i < pairs.length; i++) if (pairs[i].set === s) return pairs[i]; return null; }

  /** 신경망 처리 시간 측정(기다리지 않고 완료 여부만 확인) */
  function pollNet() {
    if (!nnFence) return;
    if (gl.getSyncParameter(nnFence, gl.SYNC_STATUS) !== gl.SIGNALED) return;
    var ms = performance.now() - nnT0;
    nnMs = nnMs ? nnMs * 0.8 + ms * 0.2 : ms;
    gl.deleteSync(nnFence); nnFence = null;
  }

  function computeFlow(a, b, outFbo, gs) {
    var p = P.flow, i;
    gl.useProgram(p);
    gl.uniform1i(U(p, 'A'), 0);
    gl.uniform1i(U(p, 'B'), 1);
    gl.uniform1i(U(p, 'prevFlow'), 2);
    gl.uniform1f(U(p, 'lambda'), 0.002);
    gl.uniform2f(U(p, 'gbase'), gs[0], gs[1]);
    bind(0, slots[a].luma);
    bind(1, slots[b].luma);
    for (i = 0; i < LEVELS.length; i++) {
      var L = LEVELS[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, lvFbo[i]);
      gl.viewport(0, 0, lvW[i], lvH[i]);
      bind(2, i > 0 ? lvTex[i - 1] : lvTex[LEVELS.length - 1]);
      gl.uniform1f(U(p, 'lod'), L.lod);
      gl.uniform2f(U(p, 'texel'), 1 / lvW[i], 1 / lvH[i]);
      gl.uniform1i(U(p, 'radius'), L.radius);
      gl.uniform1i(U(p, 'prad'), L.prad);
      gl.uniform1f(U(p, 'psz'), L.psz);
      gl.uniform1i(U(p, 'usePrev'), i > 0 ? 1 : 0);
      draw();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, medFbo);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.useProgram(P.median);
    bind(0, lvTex[LEVELS.length - 1]);
    gl.uniform1i(U(P.median, 'src'), 0);
    gl.uniform2f(U(P.median, 'texel'), 1 / lumaW, 1 / lumaH);
    draw();

    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.useProgram(P.smooth);
    bind(0, medTex);
    bind(1, slots[a].luma);
    gl.uniform1i(U(P.smooth, 'src'), 0);
    gl.uniform1i(U(P.smooth, 'guide'), 1);
    gl.uniform2f(U(P.smooth, 'texel'), 1 / lumaW, 1 / lumaH);
    gl.uniform2f(U(P.smooth, 'gflow'), gs[0], gs[1]);
    gl.uniform2f(U(P.smooth, 'cap'), capW, capH);
    draw();
  }

  function computeMask(a, b, st) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.maskFbo);
    gl.viewport(0, 0, maskW, maskH);
    gl.useProgram(P.mask);
    bind(0, slots[a].tex); bind(1, slots[b].tex);
    gl.uniform1i(U(P.mask, 'FA'), 0);
    gl.uniform1i(U(P.mask, 'FB'), 1);
    gl.uniform2f(U(P.mask, 'tx'), 1 / capW, 1 / capH);
    draw();
  }

  // 움직임 앞으로 투영(시점 NPROJ개). 겹치면 화면 전체 이동과 더 다르게 움직이는 쪽(앞에 있는 물체)이 이긴다.
  function computeProj(st, gs) {
    st.gpan = Math.sqrt(gs[0] * gs[0] * capW * capW + gs[1] * gs[1] * capH * capH);
    var p = P.splat;
    gl.useProgram(p);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS);
    gl.uniform1i(U(p, 'flow'), 0);
    gl.uniform2i(U(p, 'fsize'), lumaW, lumaH);
    gl.uniform2f(U(p, 'gflow'), gs[0], gs[1]);
    gl.uniform2f(U(p, 'cap'), capW, capH);
    gl.uniform1f(U(p, 'psize'), PSIZE);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
    for (var k = 0; k < NPROJ; k++) {
      var tt = (k + 0.5) / NPROJ;
      gl.bindFramebuffer(gl.FRAMEBUFFER, st.projFbo[k]);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      bind(0, st.ab); gl.uniform1f(U(p, 'tt'), tt); gl.uniform1f(U(p, 'sgn'), 1);
      gl.drawArrays(gl.POINTS, 0, lumaW * lumaH);
      bind(0, st.ba); gl.uniform1f(U(p, 'tt'), 1 - tt); gl.uniform1f(U(p, 'sgn'), -1);
      gl.drawArrays(gl.POINTS, 0, lumaW * lumaH);
    }
    gl.disable(gl.DEPTH_TEST);
  }

  function computeBad(a, b, st) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, st.badFbo);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.useProgram(P.bad);
    bind(0, slots[a].luma); bind(1, slots[b].luma); bind(2, st.ab); bind(3, st.ba);
    gl.uniform1i(U(P.bad, 'LA'), 0);
    gl.uniform1i(U(P.bad, 'LB'), 1);
    gl.uniform1i(U(P.bad, 'fab'), 2);
    gl.uniform1i(U(P.bad, 'fba'), 3);
    gl.uniform2f(U(P.bad, 'texel'), 1 / lumaW, 1 / lumaH);
    gl.uniform2f(U(P.bad, 'cap'), capW, capH);
    draw();
  }

  function onVideoFrame(now, meta) {
    if (!running) return;
    lastVfc = performance.now();
    vfc = video.requestVideoFrameCallback(onVideoFrame);
    var mt = meta && typeof meta.mediaTime === 'number' ? meta.mediaTime : video.currentTime;
    var dt = meta && typeof meta.expectedDisplayTime === 'number' ? meta.expectedDisplayTime : now;
    ingest(mt, dt);
  }

  // ---------------------------------------------------------------- 출력

  function loop(ts) {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    var now = performance.now();
    rafCount++;
    if (lastRaf) { var dtf = ts - lastRaf; if (dtf > 2 && dtf < minFrameMs) minFrameMs = dtf; }
    lastDt = lastRaf ? ts - lastRaf : 0;
    if (lastDt > 250) pausedUntil = ts + 3000; // 창이 가려지거나 화면 설정이 바뀌어 잠깐 멈춤: GPU 탓이 아니므로 화질 판단에서 뺌
    if (lastDt > 0 && lastDt < 200) { dts.push(lastDt); if (dts.length > 60) dts.shift(); }
    lastRaf = ts;

    if (!video.paused && now - lastVfc > 300 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      ingest(video.currentTime, now);
    }
    if (capW) pollPending();
    if (net && jobs.length) runJobs(now);

    // 끝난 구간 정리
    while (pairs.length > 1 && pairs[0].end <= now) pairs.shift();
    var p = pairs.length ? pairs[0] : null;
    var animating = !!p && interpOn && p.set >= 0 && now >= p.start && now < p.end;
    var busy = !!p && now < pairs[pairs.length - 1].end + 20;

    var tooSoon = !dirty && now - lastDraw < 1000 / targetFps - 2;
    if ((busy || dirty) && !tooSoon) {
      if (lastDraw && busy) { D.gaps.push(now - lastDraw); if (D.gaps.length > 2000) D.gaps.shift(); }
      lastDraw = now;
      dirty = false;
      render(p, now);
      outCount++;
      if (animating) interpCount++;
    }

    if (now - statT0 >= 1000) secondTick(now);
  }

  function render(p, now) {
    // 다른 보간기(Lossless Scaling)에 넘기는 모드: 반복 그림은 걸러 내고 원래 시간 간격(24장 등)에 맞춰
    // 새 그림일 때만 화면을 갱신한다(같은 그림을 다시 그리지 않아야 LS가 반복 프레임을 받지 않음)
    var passSlot = -1;
    if (PASSTHRU) {
      if (!capW || lastDistinct < 0) return;
      passSlot = !p ? lastDistinct : (now < p.end ? p.a : p.b);
      var pk = slots[passSlot].disp; // 자리 번호는 다시 쓰이므로 그림 시각으로 같은 그림인지 판단
      if (pk === passLast) return;
      passLast = pk;
    }
    var W = canvas.width, H = canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!capW || lastDistinct < 0) return;

    var va = capW / capH, oa = W / H, vw, vh;
    if ((va > oa) !== fillMode) { vw = W; vh = Math.round(W / va); } else { vh = H; vw = Math.round(H * va); }
    gl.viewport(Math.floor((W - vw) / 2), Math.floor((H - vh) / 2), vw, vh);

    if (passSlot >= 0) { blit(passSlot); return; }
    if (!p) { blit(lastDistinct); return; }
    if (now < p.start) { blit(p.a); return; }
    if (now >= p.end) { blit(p.b); return; }
    if (!interpOn || p.set < 0) { blit(p.a); return; } // 보간 OFF / 장면 전환: 원래 타이밍대로
    var t = (now - p.start) / (p.end - p.start);
    // 원본 그림 보장: 구간이 시작된 뒤 첫 화면 갱신(한 프레임 안)은 보간하지 않고 원본 그대로 보여 준다.
    // (화면 갱신 시각이 원본 시각과 딱 맞지 않아도 원본이 매번 한 번은 그대로 나오게)
    if (KEEP_ORIG && now - p.start < (minFrameMs < 1e8 ? minFrameMs : 16.7)) { blit(p.a); return; }
    var st = sets[p.set];
    if (net && st.nflow && !st.nn) {
      // 신경망 계산이 제때 못 끝남: 깨지는 기본 엔진 대신 원본 그림
      if (!p.missed) { p.missed = true; D.miss++; if (now > warmUntil) { nnMiss++; nnMissSec++; } }
      blit(t < 0.5 ? p.a : p.b);
      return;
    }
    if (st.nn) {
      if (!p.counted) { p.counted = true; D.ok++; }
      gl.useProgram(P.nn);
      t = Math.max(0, Math.min(1, t));
      // 계산 시점들(0.5 + 미리 끝난 추가 시점). 구간을 처음 그릴 때 정해 두고 그 구간 동안은 바꾸지 않음(중간에 바뀌면 튐)
      if (!p.pts) {
        p.pts = [{ tk: 0.5, fl: st.nflow, mk: st.nmask, nw: st.nw, nh: st.nh }];
        if (st.ad && st.af) for (var ai = 0; ai < ANCHORS.length; ai++)
          if (st.ad[ai]) p.pts.push({ tk: ANCHORS[ai], fl: st.af[ai], mk: st.am[ai], nw: st.aw, nh: st.ah });
        p.pts.sort(function (x, y) { return x.tk - y.tk; });
      }
      var P1 = p.pts[0], P2 = null, w = 0, pure = p.pts.length > 1 ? 1 : 0;
      for (var pi = 0; pi < p.pts.length; pi++) if (p.pts[pi].tk <= t) P1 = p.pts[pi];
      for (pi = 0; pi < p.pts.length; pi++) if (p.pts[pi].tk > t) { P2 = p.pts[pi]; break; }
      if (P1.tk > t) { P2 = null; } // 첫 시점보다 앞: 첫 시점 하나로
      else if (P2) w = (t - P1.tk) / (P2.tk - P1.tk);
      bind(0, slots[p.a].tex); bind(1, slots[p.b].tex); bind(2, P1.fl); bind(3, P1.mk);
      bind(4, P2 ? P2.fl : P1.fl); bind(5, P2 ? P2.mk : P1.mk);
      gl.uniform1i(U(P.nn, 'FA'), 0); gl.uniform1i(U(P.nn, 'FB'), 1); gl.uniform1i(U(P.nn, 'NF'), 2); gl.uniform1i(U(P.nn, 'NM'), 3);
      gl.uniform1i(U(P.nn, 'NF2'), 4); gl.uniform1i(U(P.nn, 'NM2'), 5);
      gl.uniform1f(U(P.nn, 't'), t);
      var tk = P1.tk;
      gl.uniform1f(U(P.nn, 'sa'), pure ? t / tk : 2 * t); gl.uniform1f(U(P.nn, 'sb'), pure ? (1 - t) / (1 - tk) : 2 * (1 - t));
      gl.uniform1f(U(P.nn, 'w2'), P2 ? w : 0);
      if (P2) { gl.uniform1f(U(P.nn, 'sa2'), t / P2.tk); gl.uniform1f(U(P.nn, 'sb2'), (1 - t) / (1 - P2.tk)); gl.uniform2f(U(P.nn, 'nsize2'), P2.nw, P2.nh); }
      var nw = P1.nw, nh = P1.nh;
      gl.uniform1f(U(P.nn, 'pure'), pure);
      gl.uniform1f(U(P.nn, 'still'), NN_STILL); gl.uniform1f(U(P.nn, 'snap'), NN_SNAP); gl.uniform1f(U(P.nn, 'subp'), NN_SUB);
      gl.uniform2f(U(P.nn, 'nsize'), nw, nh);
      draw();
      return;
    }
    gl.useProgram(P.interp);
    bind(0, slots[p.a].tex); bind(1, slots[p.b].tex); bind(2, st.ab); bind(3, st.ba); bind(4, st.mask);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D_ARRAY, st.proj);
    gl.uniform1i(U(P.interp, 'proj'), 6);
    gl.uniform1f(U(P.interp, 'gpan'), st.gpan || 0);
    gl.uniform1f(U(P.interp, 'layer'), Math.min(NPROJ - 1, Math.floor(Math.max(0, Math.min(1, t)) * NPROJ)));
    gl.uniform1i(U(P.interp, 'FA'), 0);
    gl.uniform1i(U(P.interp, 'FB'), 1);
    gl.uniform1i(U(P.interp, 'fab'), 2);
    gl.uniform1i(U(P.interp, 'fba'), 3);
    gl.uniform1i(U(P.interp, 'mask'), 4);
    gl.uniform1f(U(P.interp, 't'), Math.max(0, Math.min(1, t)));
    gl.uniform2f(U(P.interp, 'px'), capW, capH);
    draw();
  }

  function blit(s) {
    gl.useProgram(P.blit);
    bind(0, slots[s].tex);
    gl.uniform1i(U(P.blit, 'tex'), 0);
    draw();
  }

  /** 1초마다: 통계 표시, 자동 품질 조절 */
  function secondTick(now) {
    rafPerSec = rafCount;
    var hz = minFrameMs < 1e8 ? 1000 / minFrameMs : 60;
    var playingAnim = !video.paused && pairs.length > 0;
    // 신경망: 제때 못 끝나면 먼저 미리 계산 여유를 늘리고, 상한에 닿았는데도 못 끝나면 품질을 낮춘다
    var nnBusy = false;
    // 추가 시점 수 자동 조절: 기본 작업이 늦거나 건너뛰어지면 추가 시점부터 줄이고(화질 단계는 그대로), 3초 여유가 있으면 하나씩 늘림
    if (net && ANCHORS.length) {
      var bad = nnMissSec > 0 || D.skip > lastSkip;
      lastSkip = D.skip;
      if (bad && anchLevel > 0) { anchLevel = Math.max(0, anchLevel - 2); anchGood = 0; nnMissSec = 0; }
      else if (!bad) { if (++anchGood >= 3 && anchLevel < ANCHORS.length) { anchLevel++; anchGood = 0; } }
      else anchGood = 0;
    }
    if (net) {
      var capNow = audioOn() ? 0 : 300; // 소리 맞춤이면 지연은 고정(lookCap)이라 여유를 더 늘릴 수 없음
      if (nnMissSec > 1) { if (nnBoost < capNow) nnBoost = Math.min(capNow, nnBoost + 60); else nnBusy = true; }
      else if (nnBoost > 0) nnBoost = Math.max(0, nnBoost - 15);
      if (nnMissSec >= 3 && qualityMode === 'auto') { slowSecs = 1; nnBusy = true; } // 늦음이 잦으면 바로 낮춤
      nnMissSec = 0;
    }
    updateAudioDelay();
    if (performance.now() < pausedUntil) { slowSecs = 0; fastSecs = 0; nnMissSec = 0; }
    else if (playingAnim && (rafPerSec < hz * 0.7 || nnBusy)) slowSecs++; else slowSecs = 0;
    if (playingAnim && rafPerSec >= hz * 0.92 && !(net && (nnBoost > 120 || nnMiss > 0))) fastSecs++; else fastSecs = 0;
    nnMiss = 0;
    if (coolDown > 0) coolDown--;
    slowHint = false;
    var i = ORDER.indexOf(autoLevel);
    if (slowSecs >= 2) {
      if (qualityMode === 'auto') {
        if (i < ORDER.length - 1) { autoLevel = ORDER[i + 1]; setPref('autolv', autoLevel); updateLabels(); coolDown = 60; }
        slowSecs = 0;
      } else {
        slowHint = true;
      }
    } else if (qualityMode === 'auto' && fastSecs >= 12 && coolDown === 0 && i > 0) {
      // 여유가 있으면 한 단계 올려 본다(다시 버벅이면 내려가고 20초간 유지)
      autoLevel = ORDER[i - 1];
      updateLabels();
      fastSecs = 0;
      coolDown = 10;
      setPref('autolv', autoLevel);
    }
    updateOsd(hz);
    if (timeLabel && !seeking) updateSeek();
    srcCount = 0; outCount = 0; interpCount = 0; rafCount = 0; statT0 = now;
  }

  function resize() {
    if (!canvas) return;
    fitContainer();
    var r = canvas.getBoundingClientRect();
    var cw = Math.max(1, r.width || window.innerWidth), ch = Math.max(1, r.height || window.innerHeight);
    var dpr = window.devicePixelRatio || 1, scale = dpr;
    if (capW && capH) scale = Math.min(dpr, Math.max(1, Math.max(capW / cw, capH / ch)));
    var w = Math.round(cw * scale), h = Math.round(ch * scale);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    dirty = true;
  }

  // ---------------------------------------------------------------- 조작 화면

  var fab = null, panel = null, osdEl = null, subEl = null, backdrop = null;
  var playBtn = null, interpBtn = null, qualityBtn = null, targetBtn = null, fitBtn = null, osdBtn = null, engineBtn = null, lookBtn = null, audioBtn = null, videoBtn = null;
  var seekBar = null, timeLabel = null, seeking = false, hideTimer = 0, subTimer = 0, lastSub = '';

  var BTN_CSS = 'all:initial;font:15px sans-serif;color:#fff;background:#3a3a3a;border-radius:8px;' +
    'padding:10px 14px;margin:4px;cursor:pointer;white-space:nowrap;';

  function el(tag, css) { var e = document.createElement(tag); e.style.cssText = css; return e; }

  function btn(text, fn) {
    var b = el('button', BTN_CSS);
    b.textContent = text;
    b.addEventListener('click', function (e) { e.stopPropagation(); fn(); updateLabels(); keepPanel(); });
    return b;
  }

  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    var s = Math.floor(sec), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (x < 10 ? '0' : '') + x;
  }

  function buildUi() {
    // 항상 보이는 메뉴 버튼 (사이트 플레이어가 화면 탭을 가로채도 열 수 있게)
    fab = el('div', 'all:initial;position:fixed;right:14px;top:14px;z-index:2147483647;' +
      'font:bold 14px sans-serif;color:#fff;background:rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.4);' +
      'border-radius:22px;padding:10px 16px;cursor:pointer;user-select:none;');
    fab.textContent = '메뉴';
    fab.addEventListener('click', function (e) { e.stopPropagation(); togglePanel(); });
    document.documentElement.appendChild(fab);

    panel = el('div', 'all:initial;position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:none;' +
      'flex-direction:column;padding:8px 12px 12px;background:rgba(0,0,0,0.78);font:15px sans-serif;color:#fff;');
    panel.addEventListener('click', function (e) { e.stopPropagation(); keepPanel(); });

    var row1 = el('div', 'all:initial;display:flex;align-items:center;width:100%;');
    playBtn = btn('일시정지', function () { if (video.paused) video.play(); else video.pause(); });
    row1.appendChild(playBtn);
    row1.appendChild(btn('-10초', function () { video.currentTime = Math.max(0, video.currentTime - 10); }));
    seekBar = el('input', 'flex:1;margin:0 10px;height:28px;accent-color:#4da3ff;');
    seekBar.type = 'range'; seekBar.min = '0'; seekBar.max = '1000'; seekBar.value = '0';
    seekBar.addEventListener('input', function () {
      seeking = true; keepPanel();
      var d = video.duration;
      if (isFinite(d)) timeLabel.textContent = fmt(seekBar.value / 1000 * d) + ' / ' + fmt(d);
    });
    seekBar.addEventListener('change', function () {
      var d = video.duration;
      if (isFinite(d)) video.currentTime = seekBar.value / 1000 * d;
      seeking = false; keepPanel();
    });
    row1.appendChild(seekBar);
    timeLabel = el('span', 'all:initial;font:14px monospace;color:#ddd;margin-right:6px;white-space:nowrap;');
    row1.appendChild(timeLabel);
    row1.appendChild(btn('+10초', function () { video.currentTime = video.currentTime + 10; }));
    panel.appendChild(row1);

    var row2 = el('div', 'all:initial;display:flex;align-items:center;flex-wrap:wrap;width:100%;');
    interpBtn = btn('', function () { interpOn = !interpOn; dirty = true; });
    row2.appendChild(interpBtn);
    qualityBtn = btn('', function () {
      var modes = ['auto'].concat(ORDER);
      qualityMode = modes[(modes.indexOf(qualityMode) + 1) % modes.length];
      if (qualityMode === 'auto') autoLevel = startLevel();
      setPref('quality', qualityMode);
    });
    row2.appendChild(qualityBtn);
    engineBtn = btn('', function () {
      engineMode = engineMode === 'nn' ? 'classic' : 'nn';
      setPref('engine', engineMode);
      if (engineMode === 'nn') { initNet(); } else { net = null; nnFail = ''; }
      if (capW) alloc(capW, capH);
    });
    row2.appendChild(engineBtn);
    lookBtn = btn('', function () {
      lookCap = LOOK_CAPS[(LOOK_CAPS.indexOf(lookCap) + 1) % LOOK_CAPS.length];
      setPref('look', String(lookCap));
    });
    row2.appendChild(lookBtn);
    audioBtn = btn('', function () {
      audioSync = !audioSync; setPref('async', audioSync ? '1' : '0');
      if (audioSync) setupAudio(); updateAudioDelay();
    });
    row2.appendChild(audioBtn);
    row2.appendChild(btn('속도 측정', runBench));
    videoBtn = btn('', function () { smallVideo = !smallVideo; setPref('smallv', smallVideo ? '1' : '0'); hideVideo(); });
    row2.appendChild(videoBtn);
    targetBtn = btn('', function () {
      targetFps = TARGETS[(TARGETS.indexOf(targetFps) + 1) % TARGETS.length];
      setPref('target', String(targetFps));
      applyRefresh();
    });
    row2.appendChild(targetBtn);
    fitBtn = btn('', function () { fillMode = !fillMode; setPref('fill', fillMode ? '1' : '0'); dirty = true; fitContainer(); });
    row2.appendChild(fitBtn);
    osdBtn = btn('', function () { osdOn = !osdOn; setPref('osd', osdOn ? '1' : '0'); updateOsd(); });
    row2.appendChild(osdBtn);
    enhBtn = btn('', function () { ENH = ENH_MODES[(ENH_MODES.indexOf(ENH) + 1) % ENH_MODES.length]; setPref('enh', ENH); enhInit(); });
    row2.appendChild(enhBtn);
    row2.appendChild(btn('나가기', function () { FB.stop(); }));
    panel.appendChild(row2);
    document.documentElement.appendChild(panel);

    osdEl = el('div', 'all:initial;position:fixed;left:12px;top:12px;z-index:2147483647;pointer-events:none;' +
      'font:12px/1.5 monospace;color:#fff;background:rgba(0,0,0,0.55);padding:6px 10px;border-radius:6px;' +
      'white-space:pre;display:none;');
    document.documentElement.appendChild(osdEl);

    video.addEventListener('play', updateLabels);
    video.addEventListener('pause', updateLabels);
    updateLabels();
  }

  function updateLabels() {
    if (!panel) return;
    playBtn.textContent = video.paused ? '재생' : '일시정지';
    interpBtn.textContent = interpOn ? '보간 ON' : '보간 OFF';
    qualityBtn.textContent = qualityMode === 'auto'
      ? '품질: 자동(' + PRESETS[autoLevel].name + ')' : '품질: ' + PRESETS[qualityMode].name;
    targetBtn.textContent = '목표 ' + targetFps + 'fps';
    engineBtn.textContent = engineMode === 'nn' ? '엔진: 신경망' : '엔진: 기본';
    lookBtn.textContent = '미리 계산 최대 ' + (lookCap / 1000) + '초';
    audioBtn.textContent = audioSync ? '소리 맞춤 ON' : '소리 맞춤 OFF';
    videoBtn.textContent = smallVideo ? '원본 영상: 작게' : '원본 영상: 그대로';
    fitBtn.textContent = fillMode ? '화면: 채우기' : '화면: 맞춤';
    osdBtn.textContent = osdOn ? '정보 ON' : '정보 OFF';
    if (enhBtn) enhBtn.textContent = '화질: ' + ENH_NAMES[ENH];
  }

  function updateSeek() {
    var d = video.duration;
    if (!isFinite(d) || d <= 0) { timeLabel.textContent = fmt(video.currentTime); return; }
    seekBar.value = String(Math.round(video.currentTime / d * 1000));
    timeLabel.textContent = fmt(video.currentTime) + ' / ' + fmt(d);
  }

  function togglePanel() {
    if (panel.style.display === 'flex') { panel.style.display = 'none'; return; }
    updateLabels();
    updateSeek();
    panel.style.display = 'flex';
    keepPanel();
  }

  function keepPanel() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { if (panel && !seeking) panel.style.display = 'none'; }, 5000);
  }

  function updateOsd(hz) {
    if (!osdEl) return;
    if (!osdOn) { osdEl.style.display = 'none'; return; }
    var q = qualityMode === 'auto' ? '자동(' + PRESETS[autoLevel].name + ')' : PRESETS[qualityMode].name;
    var state = !interpOn ? '보간 OFF' : (interpCount > 0 ? '보간 동작 중' : '대기(움직임 없음)');
    osdEl.textContent =
      state + '\n' +
      '원본 ' + srcCount + 'fps -> 출력 ' + outCount + 'fps (보간 ' + interpCount + ')\n' +
      '화면 갱신 ' + rafPerSec + '/' + Math.round(hz || 0) + 'Hz | 목표 ' + targetFps + 'fps' + curHzText() + '\n' +
      '품질 ' + q + ' | 지연 ' + Math.round(latency) + 'ms\n' +
      (net ? '엔진 신경망(' + (net.mode === 'ubo' ? '버퍼' : '텍스처') + ') ' + nnW + 'x' + nnH + ' | 쌍 완료 ' + Math.round(nnMs) + 'ms | 대기 ' + jobs.length + '\n' +
        '미리 계산 +' + Math.round(nnBoost) + 'ms | 소리 ' + (audioOn() ? '맞춤 ' + Math.round(latency) + 'ms' : (audioState || '그대로')) + '\n'
        : '엔진 기본' + (nnFail ? '(' + nnFail + ')' : '') + '\n') +
      '장면전환 ' + cutTotal + (capW ? ' | 영상 ' + capW + 'x' + capH : '') +
      (slowHint ? '\n화면 갱신이 밀려요. 품질을 낮춰 보세요.' : '') +
      (benchText && performance.now() < benchUntil ? '\n' + benchText : '');
    osdEl.style.display = 'block';
  }

  // ---------------------------------------------------------------- 캔버스 배치 / 자막

  var container = null, containerCss = '', videoCss = '';

  function findContainer(v) {
    var vr = v.getBoundingClientRect(), e = v, best = null;
    for (var k = 0; k < 6 && e.parentElement; k++) {
      var p = e.parentElement;
      if (p === document.body || p === document.documentElement) break;
      var r = p.getBoundingClientRect();
      if (r.width >= vr.width - 4 && r.width <= vr.width * 1.15 + 4 &&
          r.height >= vr.height - 4 && r.height <= vr.height * 1.4 + 4) best = p;
      e = p;
    }
    return best;
  }

  /** 플레이어 상자를 화면 전체로 키우고 캔버스를 영상 바로 위에 얹어, 사이트 자막이 그 위에 보이게 한다. */
  function placeCanvas() {
    backdrop = el('div', 'all:initial;position:fixed;left:0;top:0;width:100vw;height:100vh;' +
      'z-index:2147483645;background:#000;display:block;');
    document.documentElement.appendChild(backdrop);
    var CANVAS_CSS = 'all:initial;position:fixed;left:0;top:0;width:100vw;height:100vh;' +
      'background:#000;touch-action:manipulation;display:block;';
    container = findContainer(video);
    videoCss = video.style.cssText;
    if (container) {
      containerCss = container.style.cssText;
      fitContainer();
      hideVideo();
      canvas.style.cssText = CANVAS_CSS;
      video.insertAdjacentElement('afterend', canvas);
      var r = container.getBoundingClientRect(), bx = videoBox();
      if (r.width >= bx[2] * 0.9 && r.height >= bx[3] * 0.9) return;
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      restoreContainer();
    }
    canvas.style.cssText = CANVAS_CSS + 'z-index:2147483646;';
    document.documentElement.appendChild(canvas);
    if (smallVideo) hideVideo();
  }

  /** 영상 비율에 맞춘 화면 안 상자 [left, top, width, height] (맞춤: 화면 안에 다 보이게, 채우기: 화면을 덮게) */
  function videoBox() {
    var W = window.innerWidth, H = window.innerHeight;
    var ar = video && video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
    var w = W, h = W / ar;
    if ((h > H) !== fillMode) { h = H; w = H * ar; }
    return [Math.round((W - w) / 2), Math.round((H - h) / 2), Math.round(w), Math.round(h)];
  }

  /**
   * 플레이어 상자를 영상 비율 그대로 화면 가운데에 둔다. 화면 전체(100vw x 100vh)로 키우면
   * 화면이 16:9보다 길쭉한 폰에서 사이트 내부 상자가 화면보다 커져 자막이 화면 밖으로 밀려난다.
   */
  function fitContainer() {
    if (!container) return;
    var b = videoBox();
    container.style.cssText = containerCss + ';position:fixed !important;left:' + b[0] + 'px !important;top:' + b[1] + 'px !important;' +
      'width:' + b[2] + 'px !important;height:' + b[3] + 'px !important;max-width:none !important;max-height:none !important;' +
      'min-width:0 !important;min-height:0 !important;padding:0 !important;' +
      'z-index:2147483646 !important;margin:0 !important;transform:none !important;background:transparent !important;';
  }

  /**
   * 원본 영상 숨기기. 화면에 큰 영상이 있으면 안드로이드 브라우저가 화면을 영상용(60Hz)으로 낮추는 경우가 있어
   * 기본은 화면 구석 4픽셀 크기로 줄인다(재생과 소리는 그대로). '그대로'는 전처럼 화면 크기에 거의 투명하게.
   * (완전히 투명하거나 숨기면 프레임 갱신이 멈추는 사이트가 있어 아주 작게만 보이게 둔다)
   */
  function hideVideo() {
    if (!video) return;
    if (smallVideo) {
      video.style.cssText = videoCss + ';position:fixed !important;left:0 !important;top:0 !important;width:4px !important;height:4px !important;' +
        'min-width:0 !important;min-height:0 !important;max-width:4px !important;max-height:4px !important;transform:none !important;opacity:0.01 !important;';
    } else {
      video.style.cssText = videoCss + ';width:100% !important;height:100% !important;object-fit:contain !important;opacity:0.01 !important;';
    }
  }

  function restoreContainer() {
    if (container) {
      container.style.cssText = containerCss;
      if (video) video.style.cssText = videoCss;
      container = null;
    }
  }

  function buildSubtitles() {
    subEl = el('div', 'all:initial;position:fixed;left:5%;right:5%;bottom:7%;z-index:2147483647;' +
      'text-align:center;pointer-events:none;font:bold 22px sans-serif;color:#fff;white-space:pre-line;' +
      'text-shadow:0 0 4px #000,0 0 4px #000,0 0 2px #000;display:none;');
    document.documentElement.appendChild(subEl);
    subTimer = setInterval(updateSubtitles, 200);
  }

  var SUB_SEL = '[class*="subtitle" i],[class*="caption" i],[class*="cue" i],[id*="subtitle" i],[id*="caption" i],' +
    '[class*="srt" i],[class*="smi" i],[class*="jamak" i],.vjs-text-track-display,.jw-captions,.shaka-text-container';

  /**
   * 사이트가 직접 그리는 자막: 화면 밖으로 밀려났거나 내 화면(캔버스)에 가려졌을 때만 글자를 읽어 대신 보여준다.
   * 제대로 보이고 있으면 겹치지 않게 빈 문자열.
   */
  function siteSubtitle() {
    var root = container || document, els;
    try { els = root.querySelectorAll(SUB_SEL); } catch (e) { return ''; }
    var best = '', W = window.innerWidth, H = window.innerHeight;
    for (var i = 0; i < els.length && i < 40; i++) {
      var e = els[i];
      if (e === subEl || (panel && panel.contains(e))) continue;
      var t = (e.innerText || '').trim();
      // 자막은 짧다(3줄, 120자 이하). 메뉴/목록/버튼이 든 요소나 설정 화면은 제외
      if (!t || t.length > 120 || t.split('\n').length > 3 || t.length <= best.length) continue;
      if (e.checkVisibility && !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      if (e.querySelector('button,input,select,li,a,[role]')) continue;
      if (e.closest('[role*="menu" i],[role="listbox"],[role="dialog"],[class*="setting" i],[class*="menu" i],[class*="option" i],[class*="popup" i],[class*="panel" i]')) continue;
      var cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) continue;
      var r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      var shown = r.top >= 0 && r.bottom <= H && r.left >= 0 && r.right <= W;
      if (shown) {
        var top = document.elementFromPoint(Math.min(W - 1, Math.max(0, r.left + r.width / 2)), Math.min(H - 1, Math.max(0, r.top + r.height / 2)));
        if (top && (e === top || e.contains(top))) continue; // 사이트 자막이 잘 보이는 중
      }
      best = t;
    }
    return best;
  }

  function updateSubtitles() {
    if (!subEl || !video) return;
    var text = '', tracks = video.textTracks;
    for (var i = 0; tracks && i < tracks.length; i++) {
      var tr = tracks[i];
      if (tr.mode !== 'showing' || !tr.activeCues) continue;
      for (var j = 0; j < tr.activeCues.length; j++) {
        var c = tr.activeCues[j];
        var tt = c.text ? c.text.replace(/<[^>]+>/g, '') : '';
        if (tt) text += (text ? '\n' : '') + tt;
      }
    }
    if (text === lastSub) return;
    lastSub = text;
    subEl.textContent = text;
    subEl.style.display = text ? 'block' : 'none';
  }

  // ---------------------------------------------------------------- 영상 찾기

  function collectVideos(root, out) {
    var vs = root.querySelectorAll('video'), i;
    for (i = 0; i < vs.length; i++) out.push(vs[i]);
    var all = root.querySelectorAll('*');
    for (i = 0; i < all.length; i++) if (all[i].shadowRoot) collectVideos(all[i].shadowRoot, out);
    return out;
  }

  function findVideo() {
    var vs = collectVideos(document, []), best = null, bestScore = -1;
    for (var i = 0; i < vs.length; i++) {
      var v = vs[i], r = v.getBoundingClientRect();
      var score = r.width * r.height + (v.paused ? 0 : 1e9) + (v.readyState >= 2 ? 1e8 : 0);
      if (score > bestScore) { bestScore = score; best = v; }
    }
    return best;
  }

  // ---------------------------------------------------------------- 프레임(iframe) 간 연동

  var isTop = (window.top === window);
  var expanded = null, expandedCss = '', childActive = false, notFoundTimer = 0;

  function iframes() {
    var list = [], f = document.querySelectorAll('iframe, frame');
    for (var i = 0; i < f.length; i++) list.push(f[i]);
    return list;
  }
  function broadcast(msg) {
    var f = iframes();
    for (var i = 0; i < f.length; i++) { try { f[i].contentWindow.postMessage(msg, '*'); } catch (e) {} }
    return f.length;
  }
  function frameOf(source) {
    var f = iframes();
    for (var i = 0; i < f.length; i++) if (f[i].contentWindow === source) return f[i];
    return null;
  }
  function collapse() {
    if (expanded) { expanded.style.cssText = expandedCss; expanded = null; }
    childActive = false;
  }

  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || typeof d !== 'object' || !d.__fb) return;
    if (d.__fb === 'start') {
      FB.start(true);
    } else if (d.__fb === 'stop') {
      FB.stop();
    } else if (d.__fb === 'expand') {
      var f = frameOf(e.source);
      if (f && expanded !== f) {
        collapse();
        expanded = f;
        expandedCss = f.style.cssText;
        f.style.cssText = 'position:fixed !important;left:0 !important;top:0 !important;' +
          'width:100vw !important;height:100vh !important;max-width:none !important;max-height:none !important;' +
          'z-index:2147483647 !important;border:0 !important;margin:0 !important;transform:none !important;';
      }
      childActive = true;
      clearTimeout(notFoundTimer);
      if (!isTop) window.parent.postMessage({ __fb: 'expand' }, '*');
    } else if (d.__fb === 'collapse') {
      collapse();
      if (!isTop) window.parent.postMessage({ __fb: 'collapse' }, '*');
    }
  });

  // ---------------------------------------------------------------- 시작 / 종료

  function onSeeked() { if (gl) resetTimeline(); jobs = []; }

  // ---------------------------------------------------------------- 소리 지연(웹 오디오)

  /** 다른 서버의 영상(접근 허용 없음)은 웹 오디오로 돌리면 소리가 사라지므로 쓰지 않는다 */
  function audioAllowed(v) {
    var src = v.currentSrc || v.src || '';
    if (!src || src.indexOf('blob:') === 0 || src.indexOf('data:') === 0) return true;
    try { if (new URL(src, location.href).origin === location.origin) return true; } catch (e) { return false; }
    return v.crossOrigin === 'anonymous' || v.crossOrigin === 'use-credentials';
  }

  function setupAudio() {
    if (!audioSync || !video || video.__fbAudio) return;
    if (!audioAllowed(video)) { audioState = '맞춤 불가(다른 서버 영상)'; return; }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { audioState = '맞춤 불가'; return; }
    var ctx;
    try { ctx = new AC({ latencyHint: 'playback' }); } catch (e) { ctx = new AC(); }
    var connect = function () {
      if (video.__fbAudio || ctx.state !== 'running') return;
      try {
        var src = ctx.createMediaElementSource(video), dl = ctx.createDelay(1.5), gn = ctx.createGain();
        src.connect(dl); dl.connect(gn); gn.connect(ctx.destination);
        video.__fbAudio = { ctx: ctx, delay: dl, gain: gn, cur: 0 };
        audioState = '';
        updateAudioDelay();
      } catch (e) { audioState = '맞춤 불가'; }
    };
    if (ctx.state === 'running') connect();
    else {
      audioState = '화면을 한 번 누르면 맞춤';
      ctx.resume().then(connect, function () {});
      var once = function () { ctx.resume().then(connect, function () {}); };
      document.addEventListener('pointerdown', once, { once: true, capture: true });
    }
  }

  function audioOn() { return audioSync && video && video.__fbAudio && running; }

  /** 소리 지연 = 화면 지연(latency). 꺼져 있거나 종료되면 0 */
  function updateAudioDelay() {
    var A = video && video.__fbAudio;
    if (!A) return;
    // 웹 오디오 자체 지연(baseLatency)만큼은 덜 늦춘다
    var d = audioOn() && interpOn ? Math.max(0, latency / 1000 - (A.ctx.baseLatency || 0)) : 0;
    if (Math.abs(d - A.cur) < 0.005) return;
    A.cur = d;
    try {
      var t = A.ctx.currentTime;
      A.gain.gain.cancelScheduledValues(t);
      A.gain.gain.setTargetAtTime(0, t, 0.02);
      A.delay.delayTime.setValueAtTime(d, t + 0.1);
      A.gain.gain.setTargetAtTime(1, t + 0.12, 0.03);
    } catch (e) {}
  }

  function onContextLost(e) {
    e.preventDefault();
    // GPU가 초기화됨: 잠시 뒤 처음부터 다시 시작
    var v = video;
    toast('GPU가 초기화되어 다시 시작해요');
    setTimeout(function () { FB.stop(); if (v) setTimeout(function () { FB.start(); }, 300); }, 0);
  }

  FB.start = function (fromParent) {
    if (running || childActive) return;
    video = findVideo();
    if (!video) {
      var n = broadcast({ __fb: 'start' });
      if (!fromParent) {
        clearTimeout(notFoundTimer);
        notFoundTimer = setTimeout(function () {
          if (!childActive) toast('이 페이지에서 동영상을 찾지 못했어요. 영상을 먼저 재생해 주세요.');
        }, n ? 1500 : 0);
      }
      return;
    }
    if (!isTop) window.parent.postMessage({ __fb: 'expand' }, '*');
    if (document.fullscreenElement && document.exitFullscreen) { try { document.exitFullscreen(); } catch (e) {} }

    loadPrefs();
    canvas = document.createElement('canvas');
    canvas.addEventListener('click', function () { if (panel && !window.__FBNOTAP) togglePanel(); }); // PC판은 클릭을 라프텔로 넘기므로 화면 클릭으로 메뉴를 열지 않음
    canvas.addEventListener('webglcontextlost', onContextLost);
    placeCanvas();
    try {
      initGl();
    } catch (e) {
      toast(String(e.message || e));
      FB.stop();
      return;
    }
    buildUi();
    buildSubtitles();
    resize();
    window.addEventListener('resize', resize);
    video.addEventListener('seeked', onSeeked);

    running = true;
    dirty = true; blackCount = 0; lastVfc = 0; lastTime = -1; cutTotal = 0;
    latency = 110; recentDur = []; minFrameMs = 1e9; lastRaf = 0; slowSecs = 0; statT0 = performance.now();
    setMode(true);
    applyRefresh();
    if (video.paused) { try { video.play(); } catch (e) {} }
    if (video.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onVideoFrame);
    ingest(video.currentTime, performance.now());
    raf = requestAnimationFrame(loop);
    updateOsd(0);
    togglePanel();
    jobs = []; nnBoost = net ? 100 : 0; nnMiss = nnMissSec = 0;
    warmUntil = performance.now() + 4000; // 처음 몇 초는 셰이더 준비 등으로 늦을 수 있어 화질 판단에서 뺀다
    setupAudio();
  };

  FB.stop = function () {
    var wasRunning = running;
    if (childActive) { broadcast({ __fb: 'stop' }); collapse(); }
    if (!wasRunning) { if (isTop) setMode(false); return; }
    if (!isTop) window.parent.postMessage({ __fb: 'collapse' }, '*');
    running = false;
    jobs = [];
    updateAudioDelay();
    cancelAnimationFrame(raf);
    if (video && vfc && video.cancelVideoFrameCallback) { try { video.cancelVideoFrameCallback(vfc); } catch (e) {} }
    if (video) {
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('play', updateLabels);
      video.removeEventListener('pause', updateLabels);
    }
    window.removeEventListener('resize', resize);
    clearTimeout(hideTimer);
    clearInterval(subTimer);
    if (gl) {
      var ext = gl.getExtension('WEBGL_lose_context');
      if (canvas) canvas.removeEventListener('webglcontextlost', onContextLost);
      if (ext) ext.loseContext();
    }
    [canvas, fab, panel, osdEl, subEl, backdrop].forEach(function (e) {
      if (e && e.parentNode) e.parentNode.removeChild(e);
    });
    restoreContainer();
    if (video) video.style.cssText = videoCss;
    gl = null; canvas = null; fab = null; panel = null; osdEl = null; subEl = null; backdrop = null;
    timeLabel = null; seekBar = null;
    slots = []; sets = []; pending = []; pairs = []; lastDistinct = -1; capW = capH = 0;
    setMode(false);
  };

  // ---------------------------------------------------------------- 시험대용(앱 동작에는 사용 안 함)
  // 그림 두 장을 넣고 원하는 시점 t의 보간 결과를 받아 품질을 측정할 때 쓴다.
  /** 시뮬레이터용 진단: 수치를 돌려주고 초기화 */
  FB._debug = {
    stats: function () {
      var g = D.gaps.slice().sort(function (a, b) { return a - b; }), n = g.length;
      var r = { pairs: D.pairs, ok: D.ok, miss: D.miss, skip: D.skip, noset: D.noset, late: D.late, cut: D.cut, jobs: jobs.length,
        gapMed: n ? g[n >> 1] : 0, gap95: n ? g[Math.floor(n * 0.95)] : 0, gapMax: n ? g[n - 1] : 0,
        level: activePreset(), nn: net ? nnW + 'x' + nnH : 'off', anch: D.anch || 0, alv: anchLevel, enh: (enh ? ENH : 'off') + ':' + (D.enh || 0), preempt: D.preempt || 0, cap: batchCap, slow: D.slow || 0, pairMs: Math.round(nnMs), latency: Math.round(latency), raf: rafPerSec };
      D = { pairs: 0, ok: 0, miss: 0, noset: 0, late: 0, cut: 0, skip: 0, gaps: [] };
      return r;
    },
    net: function () { return net; },
    /** 현재 화면 지연(ms): PC판 자막을 화면에 맞춰 늦게 띄울 때 씀 */
    lat: function () { return running && interpOn ? latency : 0; }
  };

  FB._test = {
    setup: function (w, h, preset) {
      canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      document.body.appendChild(canvas);
      initGl();
      qualityMode = preset || 'balanced';
      alloc(w, h);
      canvas.width = w; canvas.height = h;
      return true;
    },
    /** 시험대에서 신경망 모드 켜기(가중치 직접 전달) */
    nn: function (metaText, buffer) {
      window.__FBW = { meta: metaText, w: new Uint16Array(buffer) };
      engineMode = 'nn'; initNet(); alloc(capW, capH);
      return !!net;
    },
    pair: function (imgA, imgB) {
      var ids = [0, 1], imgs = [imgA, imgB], k;
      for (k = 0; k < 2; k++) {
        var sl = slots[ids[k]];
        bind(0, sl.tex);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, imgs[k]);
        gl.bindFramebuffer(gl.FRAMEBUFFER, lumaFbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sl.luma, 0);
        gl.viewport(0, 0, lumaW, lumaH);
        gl.useProgram(P.luma);
        bind(0, sl.tex);
        gl.uniform1i(U(P.luma, 'tex'), 0);
        gl.uniform2f(U(P.luma, 'texel'), 1 / capW, 1 / capH);
        gl.uniform1f(U(P.luma, 'span'), procDiv / 3);
        draw();
        bind(0, sl.luma);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sl.luma, THUMB_LEVEL);
        gl.readPixels(0, 0, thumbW, thumbH, gl.RGBA, gl.UNSIGNED_BYTE, thumbBuf);
        for (var i = 0; i < thumbW * thumbH; i++) sl.thumb[i] = thumbBuf[i * 4];
      }
      var gm = globalMotion(slots[0].thumb, slots[1].thumb);
      var gs = [gm[0] / thumbW, gm[1] / thumbH];
      if (net) { net.runAll(slots[0].tex, slots[1].tex, 0.5, sets[0].nflow, sets[0].nmask); sets[0].nn = true; return { gx: gm[0], gy: gm[1], resid: gm[2], cut: false }; }
      sets[0].nn = false;
      computeFlow(0, 1, sets[0].abFbo, gs);
      computeFlow(1, 0, sets[0].baFbo, [-gs[0], -gs[1]]);
      computeMask(0, 1, sets[0]);
      computeProj(sets[0], gs);
      return { gx: gm[0], gy: gm[1], resid: gm[2], cut: gm[2] > SCENE_CUT };
    },
    flow: function (which, level) {
      var tex = which === 'ba' ? sets[0].ba : which === 'lv' ? lvTex[level] : sets[0].ab;
      var w = which === 'lv' ? lvW[level] : lumaW, h = which === 'lv' ? lvH[level] : lumaH;
      var fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      var buf = new Float32Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, buf);
      gl.deleteFramebuffer(fb);
      return { w: w, h: h, data: Array.from(buf) };
    },
    render: function (t) {
      lastDistinct = 1;
      render({ a: 0, b: 1, set: 0, start: 0, end: 1 }, t);
      return canvas.toDataURL('image/png');
    }
  };

  FB.toggle = function () { if (running || childActive) FB.stop(); else FB.start(); };
  FB.isOn = function () { return running || childActive; };
})();
