/*
 * FrameBoost 웹 보간 스크립트 (애니메이션 특화)
 *
 * 페이지의 <video>에서 새 그림을 받아(WebGL2) 움직임을 계산하고,
 * 화면 전체를 덮는 캔버스에 디스플레이 주사율로 중간 프레임을 그린다.
 * 영상 원본은 그대로 재생(소리 포함)되고, 화면만 캔버스로 대체된다.
 *
 * 애니 특화 처리
 *  1) 타이밍: 영상에 기록된 프레임 시각(mediaTime)으로 구간 길이를 정해 2·3프레임 유지 리듬을 정확히 따른다.
 *  2) 카메라 패닝: CPU에서 화면 전체 이동량을 먼저 구해 움직임 탐색의 출발점으로 쓰고, 배경 떨림을 잡는다.
 *  3) 선화 보호: 윤곽선 부근에서 두 그림이 어긋나면 섞지 않고 한쪽 그림을 써서 겹선을 막는다.
 *  4) 고정 영역 보호: 두 그림에서 같은 자리의 색이 같으면(자막, 로고, 테두리) 일그러뜨리지 않는다.
 *  5) 연출 감지: 장면 전환, 화면 번쩍임은 보간하지 않는다.
 *  6) 품질 설정: 자동/고품질/균형/절전. 자동은 버벅이면 한 단계씩 낮춘다.
 */
(function () {
  'use strict';
  if (window.__FB) return;
  var FB = window.__FB = {};

  // ---------------------------------------------------------------- 설정값

  var MAX_INTERVAL = 260;   // ms. 그림 간격이 이보다 길면(일시정지, 탐색, 긴 정지 컷) 보간 없이 전환
  var DUP = 0.8;            // 썸네일 평균 차이(0~255) 이하면 같은 그림(유지 프레임)
  var THUMB_LEVEL = 3;      // 썸네일 = 밝기 텍스처의 3단계 밉
  var BLACK_FRAMES = 30;
  var SCENE_CUT = 28;       // 화면 이동을 보정한 뒤에도 평균 차이가 이보다 크면 장면 전환
  var FLASH = 18;           // 평균 밝기가 이만큼 바뀌면 번쩍임 연출
  var GLOBAL_SEARCH = 10;   // 썸네일 기준 화면 이동 탐색 반경(픽셀)

  var PRESETS = {
    high:     { name: '고품질', div: 3 },
    balanced: { name: '균형', div: 4 },
    saver:    { name: '절전', div: 6 }
  };
  var ORDER = ['high', 'balanced', 'saver'];
  var LEVELS = [ // 거친 단계부터: 밉 단계, 탐색 반경, 패치 반경, 패치 간격
    { lod: 3, radius: 6, prad: 1, psz: 1.0 },
    { lod: 2, radius: 2, prad: 1, psz: 1.0 },
    { lod: 1, radius: 2, prad: 1, psz: 1.5 },
    { lod: 0, radius: 1, prad: 1, psz: 1.5 }
  ];

  // ---------------------------------------------------------------- 상태

  var running = false, interpOn = true;
  var video = null, canvas = null, ui = null, statsEl = null, interpBtn = null, playBtn = null, qualityBtn = null;
  var gl = null, P = {}, raf = 0, vfc = 0, hideTimer = 0;
  var qualityMode = 'auto', autoLevel = 'balanced';
  var capW = 0, capH = 0, procDiv = 0, lumaW, lumaH, thumbW, thumbH;
  var frameTex = [], lumaTex = [], thumbs = [], thumbMean = [], lumaFbo, thumbBuf;
  var lvTex = [], lvFbo = [], lvW = [], lvH = [];
  var flowABTex, flowABFbo, flowBATex, flowBAFbo, maskTex, maskFbo;
  var cur = -1, next = -1, lastMedia = 0, segStart = 0, segDur = 0, dirty = true, wasSeg = false;
  var gShift = [0, 0];      // 이번 구간의 화면 전체 이동량(uv 단위, A->B)
  var srcCount = 0, outCount = 0, statT0 = 0, blackCount = 0, lastVfc = 0, lastTime = -1;
  var lastRaf = 0, minFrameMs = 1e9, lateCount = 0, rafCount = 0, perfT0 = 0;
  var container = null, containerCss = '', videoCss = '', subEl = null, subTimer = 0, lastSub = '';
  var backdrop = null, osdEl = null, osdOn = true, fillMode = false, fitBtn = null, osdBtn = null;
  var interpCount = 0, cutCount = 0, cutTotal = 0, flowMs = 0, flowN = 0;
  var targetFps = 120, lastDraw = 0, targetBtn = null;
  var TARGETS = [120, 144, 90, 60];

  function bridge() { return window.FBAndroid; }
  function toast(m) { try { if (bridge()) bridge().toast(m); } catch (e) {} }
  function setMode(on) { try { if (bridge()) bridge().onMode(on); } catch (e) {} }
  function loadQuality() {
    try { if (bridge()) { var q = bridge().getPref('quality'); if (q) qualityMode = q; } } catch (e) {}
    if (qualityMode !== 'auto' && !PRESETS[qualityMode]) qualityMode = 'auto';
  }
  function saveQuality() { try { if (bridge()) bridge().setPref('quality', qualityMode); } catch (e) {} }
  function getPref(k) { try { return bridge() ? bridge().getPref(k) : ''; } catch (e) { return ''; } }
  function setPref(k, v) { try { if (bridge()) bridge().setPref(k, v); } catch (e) {} }
  function activePreset() { return qualityMode === 'auto' ? autoLevel : qualityMode; }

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
    '  o = vec4(dot(c / 9.0, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);\n' +
    '}\n';

  // 블록 매칭 + 서브픽셀 보정. 0 근처와 화면 전체 이동량 근처를 모두 탐색한다.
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
    '    s += abs(textureLod(A, uv + off, lod).r - textureLod(B, uv + off + d, lod).r);\n' +
    '  }\n' +
    '  float n = float(2 * prad + 1);\n' +
    '  return s / (n * n);\n' +
    '}\n' +
    'float penalty(vec2 d){\n' +
    '  return lambda * min(length(d / texel), length((d - gbase) / texel));\n' +
    '}\n' +
    'void search(vec2 center, inout float best, inout vec2 bd){\n' +
    '  for (int y = -radius; y <= radius; y++) for (int x = -radius; x <= radius; x++) {\n' +
    '    vec2 d = center + vec2(float(x), float(y)) * texel;\n' +
    '    float c = cost(d) + penalty(d);\n' +
    '    if (c < best) { best = c; bd = d; }\n' +
    '  }\n' +
    '}\n' +
    'void main(){\n' +
    '  float best = 1e9; vec2 bd = vec2(0.0);\n' +
    '  if (usePrev == 1) {\n' +
    '    search(textureLod(prevFlow, uv, 0.0).rg, best, bd);\n' +
    '  } else {\n' +
    '    search(vec2(0.0), best, bd);\n' +
    '    if (length(gbase / texel) > 1.5) search(gbase, best, bd);\n' +
    '  }\n' +
    '  float c0 = cost(bd);\n' +
    '  float cxm = cost(bd - vec2(texel.x, 0.0)), cxp = cost(bd + vec2(texel.x, 0.0));\n' +
    '  float cym = cost(bd - vec2(0.0, texel.y)), cyp = cost(bd + vec2(0.0, texel.y));\n' +
    '  float dx = 0.0, dy = 0.0;\n' +
    '  float denx = cxm - 2.0 * c0 + cxp, deny = cym - 2.0 * c0 + cyp;\n' +
    '  if (denx > 1e-5) dx = clamp(0.5 * (cxm - cxp) / denx, -0.5, 0.5);\n' +
    '  if (deny > 1e-5) dy = clamp(0.5 * (cym - cyp) / deny, -0.5, 0.5);\n' +
    '  o = vec4(bd + vec2(dx, dy) * texel, c0, 1.0);\n' +
    '}\n';

  // 그림 경계를 넘지 않는 가중 평균. 화면 전체 이동과 거의 같으면 정확히 맞춰 배경 떨림 제거.
  var FS_SMOOTH = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D src; uniform sampler2D guide; uniform vec2 texel;\n' +
    'uniform vec2 gflow; uniform vec2 cap;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  float gc = textureLod(guide, uv, 0.0).r;\n' +
    '  vec2 acc = vec2(0.0); float ws = 0.0;\n' +
    '  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {\n' +
    '    vec2 q = uv + vec2(float(i), float(j)) * texel;\n' +
    '    vec4 f = texture(src, q);\n' +
    '    float g = textureLod(guide, q, 0.0).r;\n' +
    '    float w = 1.0 / (1.0 + f.b * 150.0) * exp(-float(i * i + j * j) * 0.15) * exp(-abs(g - gc) * 25.0);\n' +
    '    acc += f.rg * w; ws += w;\n' +
    '  }\n' +
    '  vec2 r = acc / max(ws, 1e-6);\n' +
    '  float near = length((r - gflow) * cap);\n' +
    '  r = mix(gflow, r, smoothstep(0.5, 1.5, near));\n' +
    '  o = vec4(r, 0.0, 1.0);\n' +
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
    'uniform float t; uniform vec2 px;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'float maxc(vec3 v){ return max(v.r, max(v.g, v.b)); }\n' +
    'void main(){\n' +
    '  vec2 f = texture(fab, uv).rg;\n' +
    '  f = texture(fab, uv - t * f).rg;\n' +
    '  vec2 pA = uv - t * f;\n' +
    '  vec2 g = texture(fba, uv).rg;\n' +
    '  g = texture(fba, uv - (1.0 - t) * g).rg;\n' +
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
    // 선화 보호: 선 부근에서 두 그림이 어긋나면 섞지 않고 더 믿을 만한 쪽
    '  col = mix(col, wA >= wB ? a : b, m.g * smoothstep(0.08, 0.25, maxc(abs(a - b))));\n' +
    // 움직임을 믿기 어려운 곳(이펙트, 가려짐)은 억지로 늘이지 않고 가까운 원본 그림
    '  col = mix(col, t < 0.5 ? sa : sb, 1.0 - smoothstep(0.15, 0.5, max(cA, cB)));\n' +
    // 고정 영역 보호
    '  col = mix(col, mix(sa, sb, t), m.r);\n' +
    '  o = vec4(col, 1.0);\n' +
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
  function prog(fs) {
    var p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    p.u = {};
    return p;
  }
  function U(p, n) { if (!(n in p.u)) p.u[n] = gl.getUniformLocation(p, n); return p.u[n]; }
  function newTex(levels, fmt, w, h, minF) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, levels, fmt, w, h);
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
    gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, desynchronized: true });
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
    P.blit = prog(FS_BLIT);
    capW = capH = 0;
  }

  function freeTextures() {
    if (!capW) return;
    var i;
    for (i = 0; i < 3; i++) { gl.deleteTexture(frameTex[i]); gl.deleteTexture(lumaTex[i]); }
    for (i = 0; i < LEVELS.length; i++) { gl.deleteTexture(lvTex[i]); gl.deleteFramebuffer(lvFbo[i]); }
    gl.deleteTexture(flowABTex); gl.deleteTexture(flowBATex);
    gl.deleteFramebuffer(lumaFbo); gl.deleteFramebuffer(flowABFbo); gl.deleteFramebuffer(flowBAFbo);
    gl.deleteTexture(maskTex); gl.deleteFramebuffer(maskFbo);
    capW = capH = 0;
  }

  function alloc(w, h) {
    freeTextures();
    capW = w; capH = h;
    procDiv = PRESETS[activePreset()].div;
    lumaW = Math.max(8, Math.floor(capW / procDiv));
    lumaH = Math.max(8, Math.floor(capH / procDiv));
    var levels = 1 + Math.floor(Math.log(Math.max(lumaW, lumaH)) / Math.LN2);
    thumbW = Math.max(1, lumaW >> THUMB_LEVEL);
    thumbH = Math.max(1, lumaH >> THUMB_LEVEL);
    thumbBuf = new Uint8Array(thumbW * thumbH * 4);
    var i;
    for (i = 0; i < 3; i++) {
      frameTex[i] = newTex(1, gl.RGBA8, capW, capH, gl.LINEAR);
      lumaTex[i] = newTex(levels, gl.R8, lumaW, lumaH, gl.LINEAR_MIPMAP_NEAREST);
      thumbs[i] = new Uint8Array(thumbW * thumbH);
      thumbMean[i] = 0;
    }
    lumaFbo = newFbo(lumaTex[0]);
    for (i = 0; i < LEVELS.length; i++) {
      lvW[i] = Math.max(1, lumaW >> LEVELS[i].lod);
      lvH[i] = Math.max(1, lumaH >> LEVELS[i].lod);
      lvTex[i] = newTex(1, gl.RGBA16F, lvW[i], lvH[i], gl.LINEAR);
      lvFbo[i] = newFbo(lvTex[i]);
    }
    flowABTex = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);
    flowABFbo = newFbo(flowABTex);
    flowBATex = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);
    flowBAFbo = newFbo(flowBATex);
    maskTex = newTex(1, gl.RGBA8, capW, capH, gl.LINEAR);
    maskFbo = newFbo(maskTex);
    cur = -1; next = -1; dirty = true;
    resize();
  }

  // ---------------------------------------------------------------- 화면 전체 이동량(카메라 패닝) - CPU

  /** 썸네일 a를 (dx,dy)만큼 옮겼을 때 b와의 평균 차이. 겹치는 영역만 비교. */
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
    var c0 = shiftCost(a, b, bx, by);
    var fx = bx, fy = by;
    var cxm = shiftCost(a, b, bx - 1, by), cxp = shiftCost(a, b, bx + 1, by);
    var cym = shiftCost(a, b, bx, by - 1), cyp = shiftCost(a, b, bx, by + 1);
    var dnx = cxm - 2 * c0 + cxp, dny = cym - 2 * c0 + cyp;
    if (dnx > 1e-6 && cxm < 1e8 && cxp < 1e8) fx += Math.max(-0.5, Math.min(0.5, 0.5 * (cxm - cxp) / dnx));
    if (dny > 1e-6 && cym < 1e8 && cyp < 1e8) fy += Math.max(-0.5, Math.min(0.5, 0.5 * (cym - cyp) / dny));
    return [fx, fy, c0];
  }

  // ---------------------------------------------------------------- 프레임 입력

  function writeSlot() {
    for (var i = 0; i < 3; i++) if (i !== cur && i !== next) return i;
    return 0;
  }

  function ingest(mediaTime, dispTime) {
    var w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    if (w !== capW || h !== capH || procDiv !== PRESETS[activePreset()].div) alloc(w, h);
    var s = writeSlot();

    bind(0, frameTex[s]);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch (e) {
      toast('이 영상은 사이트 보안 정책 때문에 읽을 수 없어요');
      FB.stop();
      return;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, lumaFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lumaTex[s], 0);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.useProgram(P.luma);
    bind(0, frameTex[s]);
    gl.uniform1i(U(P.luma, 'tex'), 0);
    gl.uniform2f(U(P.luma, 'texel'), 1 / capW, 1 / capH);
    gl.uniform1f(U(P.luma, 'span'), procDiv / 3);
    draw();
    bind(0, lumaTex[s]);
    gl.generateMipmap(gl.TEXTURE_2D);

    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lumaTex[s], THUMB_LEVEL);
    gl.readPixels(0, 0, thumbW, thumbH, gl.RGBA, gl.UNSIGNED_BYTE, thumbBuf);
    var n = thumbW * thumbH, th = thumbs[s], sum = 0, i;
    for (i = 0; i < n; i++) { th[i] = thumbBuf[i * 4]; sum += th[i]; }
    thumbMean[s] = sum / n;

    if (sum < n * 3 && !video.paused) {
      if (++blackCount === BLACK_FRAMES) toast('영상이 검게 읽혀요. DRM으로 보호된 영상이면 보간할 수 없어요.');
    } else {
      blackCount = 0;
    }

    var ref = next >= 0 ? next : cur;
    if (ref >= 0) {
      var r = thumbs[ref], d = 0;
      for (i = 0; i < n; i++) d += Math.abs(th[i] - r[i]);
      if (d <= DUP * n) return; // 같은 그림 유지 프레임
    }
    onDistinct(s, mediaTime, dispTime);
  }

  function onDistinct(s, mediaTime, dispTime) {
    srcCount++;
    dirty = true;
    if (cur < 0) { cur = s; lastMedia = mediaTime; return; }
    if (next >= 0) cur = next;
    next = s;

    var rate = video.playbackRate || 1;
    var md = (mediaTime - lastMedia) * 1000 / rate;   // 영상 기준 그림 간격(ms)
    lastMedia = mediaTime;
    segStart = dispTime;

    var cut = false;
    if (!(md > 0) || md > MAX_INTERVAL) cut = true;
    if (!cut && Math.abs(thumbMean[next] - thumbMean[cur]) > FLASH) cut = true;   // 번쩍임
    var gm = cut ? [0, 0, 0] : globalMotion(thumbs[cur], thumbs[next]);
    if (!cut && gm[2] > SCENE_CUT) cut = true;                                   // 장면 전환

    if (cut) {
      segDur = 0;
      cutCount++;
      cutTotal++;
      return;
    }
    segDur = md;
    gShift = [gm[0] / thumbW, gm[1] / thumbH];
    var t0 = performance.now();
    computeFlow(cur, next, flowABFbo, gShift);
    computeFlow(next, cur, flowBAFbo, [-gShift[0], -gShift[1]]);

    gl.bindFramebuffer(gl.FRAMEBUFFER, maskFbo);
    gl.viewport(0, 0, capW, capH);
    gl.useProgram(P.mask);
    bind(0, frameTex[cur]); bind(1, frameTex[next]);
    gl.uniform1i(U(P.mask, 'FA'), 0);
    gl.uniform1i(U(P.mask, 'FB'), 1);
    gl.uniform2f(U(P.mask, 'tx'), 1 / capW, 1 / capH);
    draw();
    flowMs += performance.now() - t0;
    flowN++;
  }

  function computeFlow(a, b, outFbo, gs) {
    var p = P.flow, i;
    gl.useProgram(p);
    gl.uniform1i(U(p, 'A'), 0);
    gl.uniform1i(U(p, 'B'), 1);
    gl.uniform1i(U(p, 'prevFlow'), 2);
    gl.uniform1f(U(p, 'lambda'), 0.002);
    gl.uniform2f(U(p, 'gbase'), gs[0], gs[1]);
    bind(0, lumaTex[a]);
    bind(1, lumaTex[b]);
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

    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.viewport(0, 0, lumaW, lumaH);
    gl.useProgram(P.smooth);
    bind(0, lvTex[LEVELS.length - 1]);
    bind(1, lumaTex[a]);
    gl.uniform1i(U(P.smooth, 'src'), 0);
    gl.uniform1i(U(P.smooth, 'guide'), 1);
    gl.uniform2f(U(P.smooth, 'texel'), 1 / lumaW, 1 / lumaH);
    gl.uniform2f(U(P.smooth, 'gflow'), gs[0], gs[1]);
    gl.uniform2f(U(P.smooth, 'cap'), capW, capH);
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

    // 프레임 콜백이 오지 않는 환경 대비: 재생 중인데 300ms 넘게 소식이 없으면 직접 읽는다
    if (!video.paused && now - lastVfc > 300 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      ingest(video.currentTime, now);
    }

    var inSeg = interpOn && cur >= 0 && next >= 0 && segDur > 0 && now >= segStart && now - segStart < segDur;
    var waiting = interpOn && cur >= 0 && next >= 0 && segDur > 0 && now < segStart;
    // 목표 fps보다 화면 주사율이 높으면 그만큼 건너뛴다
    var tooSoon = inSeg && !dirty && now - lastDraw < 1000 / targetFps - 2;
    if ((inSeg || waiting || dirty || wasSeg) && !tooSoon) {
      lastDraw = now;
      dirty = false;
      wasSeg = inSeg || waiting;
      render(inSeg, waiting, now);
      outCount++;
      if (inSeg) interpCount++;
    }

    trackPerformance(ts, inSeg);

    if (now - statT0 >= 1000) {
      var line = '원본 ' + srcCount + ' / 출력 ' + outCount + 'fps';
      if (statsEl) statsEl.textContent = line;
      updateOsd();
      srcCount = 0; outCount = 0; interpCount = 0; cutCount = 0; flowMs = 0; flowN = 0; statT0 = now;
    }
  }

  /** 자동 품질: 보간 중 화면 갱신이 자주 밀리면 한 단계 낮춘다. */
  function trackPerformance(ts, inSeg) {
    if (lastRaf) {
      var dtf = ts - lastRaf;
      if (dtf > 0 && dtf < minFrameMs) minFrameMs = dtf;
      if (inSeg) {
        rafCount++;
        if (dtf > minFrameMs * 1.8) lateCount++;
      }
    }
    lastRaf = ts;
    if (!perfT0) perfT0 = ts;
    if (ts - perfT0 > 3000) {
      if (qualityMode === 'auto' && rafCount > 60 && lateCount / rafCount > 0.15) {
        var i = ORDER.indexOf(autoLevel);
        if (i < ORDER.length - 1) {
          autoLevel = ORDER[i + 1];
          updateQualityLabel();
        }
      }
      perfT0 = ts; rafCount = 0; lateCount = 0;
    }
  }

  function render(inSeg, waiting, now) {
    var W = canvas.width, H = canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (cur < 0 || !capW) return;

    var va = capW / capH, oa = W / H, vw, vh;
    if ((va > oa) !== fillMode) { vw = W; vh = Math.round(W / va); } else { vh = H; vw = Math.round(H * va); }
    gl.viewport(Math.floor((W - vw) / 2), Math.floor((H - vh) / 2), vw, vh);

    if (next < 0) {
      blit(cur);
    } else if (waiting) {
      blit(cur);
    } else if (!inSeg) {
      blit(next);
    } else {
      var t = Math.max(0, Math.min(1, (now - segStart) / segDur));
      gl.useProgram(P.interp);
      bind(0, frameTex[cur]); bind(1, frameTex[next]); bind(2, flowABTex); bind(3, flowBATex); bind(4, maskTex);
      gl.uniform1i(U(P.interp, 'FA'), 0);
      gl.uniform1i(U(P.interp, 'FB'), 1);
      gl.uniform1i(U(P.interp, 'fab'), 2);
      gl.uniform1i(U(P.interp, 'fba'), 3);
      gl.uniform1i(U(P.interp, 'mask'), 4);
      gl.uniform1f(U(P.interp, 't'), t);
      gl.uniform2f(U(P.interp, 'px'), capW, capH);
      draw();
    }
  }

  function blit(s) {
    gl.useProgram(P.blit);
    bind(0, frameTex[s]);
    gl.uniform1i(U(P.blit, 'tex'), 0);
    draw();
  }

  /** 캔버스 해상도는 화면 크기 기준이되, 영상 해상도보다 크게 잡지 않는다(확대는 화면 합성기가 처리). */
  function resize() {
    if (!canvas) return;
    var r = canvas.getBoundingClientRect();
    var cw = Math.max(1, r.width || window.innerWidth), ch = Math.max(1, r.height || window.innerHeight);
    var dpr = window.devicePixelRatio || 1;
    var scale = dpr;
    if (capW && capH) scale = Math.min(dpr, Math.max(1, Math.max(capW / cw, capH / ch)));
    var w = Math.round(cw * scale), h = Math.round(ch * scale);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    dirty = true;
  }

  // ---------------------------------------------------------------- 조작 막대

  function button(text, fn) {
    var b = document.createElement('button');
    b.textContent = text;
    b.style.cssText = 'all:initial;font:14px sans-serif;color:#fff;background:#333;border-radius:6px;' +
      'padding:8px 12px;margin:0 4px;cursor:pointer;';
    b.addEventListener('click', function (e) { e.stopPropagation(); fn(); showUi(); });
    return b;
  }

  function updateQualityLabel() {
    if (!qualityBtn) return;
    qualityBtn.textContent = qualityMode === 'auto'
      ? '품질: 자동(' + PRESETS[autoLevel].name + ')'
      : '품질: ' + PRESETS[qualityMode].name;
  }

  function buildUi() {
    ui = document.createElement('div');
    ui.style.cssText = 'all:initial;position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:none;' +
      'align-items:center;flex-wrap:wrap;padding:10px;background:rgba(0,0,0,0.7);font:14px sans-serif;color:#fff;';
    playBtn = button('일시정지', function () { if (video.paused) video.play(); else video.pause(); updatePlay(); });
    ui.appendChild(playBtn);
    ui.appendChild(button('-10초', function () { video.currentTime = Math.max(0, video.currentTime - 10); }));
    ui.appendChild(button('+10초', function () { video.currentTime = video.currentTime + 10; }));
    interpBtn = button('보간 ON', function () {
      interpOn = !interpOn;
      interpBtn.textContent = interpOn ? '보간 ON' : '보간 OFF';
      dirty = true;
    });
    ui.appendChild(interpBtn);
    qualityBtn = button('', function () {
      var modes = ['auto'].concat(ORDER);
      qualityMode = modes[(modes.indexOf(qualityMode) + 1) % modes.length];
      if (qualityMode === 'auto') autoLevel = 'balanced';
      saveQuality();
      updateQualityLabel();
    });
    updateQualityLabel();
    ui.appendChild(qualityBtn);
    fitBtn = button(fillMode ? '화면: 채우기' : '화면: 맞춤', function () {
      fillMode = !fillMode;
      setPref('fill', fillMode ? '1' : '0');
      fitBtn.textContent = fillMode ? '화면: 채우기' : '화면: 맞춤';
      dirty = true;
    });
    ui.appendChild(fitBtn);
    targetBtn = button('목표 ' + targetFps + 'fps', function () {
      targetFps = TARGETS[(TARGETS.indexOf(targetFps) + 1) % TARGETS.length];
      setPref('target', String(targetFps));
      applyRefresh();
      targetBtn.textContent = '목표 ' + targetFps + 'fps';
    });
    ui.appendChild(targetBtn);
    osdBtn = button(osdOn ? '정보 ON' : '정보 OFF', function () {
      osdOn = !osdOn;
      setPref('osd', osdOn ? '1' : '0');
      osdBtn.textContent = osdOn ? '정보 ON' : '정보 OFF';
      updateOsd();
    });
    ui.appendChild(osdBtn);
    ui.appendChild(button('나가기', function () { FB.stop(); }));
    statsEl = document.createElement('span');
    statsEl.style.cssText = 'all:initial;font:13px sans-serif;color:#ccc;margin-left:8px;';
    ui.appendChild(statsEl);
    document.documentElement.appendChild(ui);
  }

  /** 보간 상태를 화면 모서리에 항상 표시 */
  function buildOsd() {
    osdEl = document.createElement('div');
    osdEl.style.cssText = 'all:initial;position:fixed;left:12px;top:12px;z-index:2147483647;pointer-events:none;' +
      'font:12px/1.5 monospace;color:#fff;background:rgba(0,0,0,0.55);padding:6px 10px;border-radius:6px;' +
      'white-space:pre;display:none;';
    document.documentElement.appendChild(osdEl);
  }

  function updateOsd() {
    if (!osdEl) return;
    if (!osdOn) { osdEl.style.display = 'none'; return; }
    var q = qualityMode === 'auto' ? '자동(' + PRESETS[autoLevel].name + ')' : PRESETS[qualityMode].name;
    var state = !interpOn ? '보간 OFF' : (interpCount > 0 ? '보간 동작 중' : '대기(움직임 없음)');
    osdEl.textContent =
      state + '\n' +
      '원본 ' + srcCount + 'fps -> 출력 ' + outCount + 'fps (보간 ' + interpCount + ')\n' +
      '화면 ' + (minFrameMs < 1e8 ? Math.round(1000 / minFrameMs) : '-') + 'Hz | 목표 ' + targetFps + 'fps\n' +
      '품질 ' + q + ' | 계산 ' + (flowN ? (flowMs / flowN).toFixed(1) : '-') + 'ms\n' +
      '장면전환 건너뜀 ' + cutTotal + (capW ? ' | 영상 ' + capW + 'x' + capH : '');
    osdEl.style.display = 'block';
  }

  function applyRefresh() { try { if (bridge()) bridge().setRefresh(targetFps); } catch (e) {} }

  function updatePlay() { if (playBtn) playBtn.textContent = video.paused ? '재생' : '일시정지'; }

  function showUi() {
    if (!ui) return;
    updatePlay();
    ui.style.display = 'flex';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { if (ui) ui.style.display = 'none'; }, 3500);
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

  // ---------------------------------------------------------------- 캔버스 배치 / 자막

  /** 영상을 감싸는 플레이어 상자(자막, 조작 버튼이 들어 있는 곳)를 찾는다. */
  function findContainer(v) {
    var vr = v.getBoundingClientRect(), el = v, best = null;
    for (var k = 0; k < 6 && el.parentElement; k++) {
      var p = el.parentElement;
      if (p === document.body || p === document.documentElement) break;
      var r = p.getBoundingClientRect();
      if (r.width >= vr.width - 4 && r.width <= vr.width * 1.15 + 4 &&
          r.height >= vr.height - 4 && r.height <= vr.height * 1.4 + 4) best = p;
      el = p;
    }
    return best;
  }

  /**
   * 가능하면 플레이어 상자를 화면 전체로 키우고 캔버스를 영상 바로 위에 얹는다.
   * 그러면 사이트가 띄우는 자막이 캔버스 위에 그대로 보인다.
   * 안 되면 페이지 전체를 덮는 방식으로 대신한다.
   */
  function placeCanvas() {
    backdrop = document.createElement('div');
    backdrop.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:100vw;height:100vh;' +
      'z-index:2147483645;background:#000;display:block;';
    document.documentElement.appendChild(backdrop);
    container = findContainer(video);
    if (container) {
      containerCss = container.style.cssText;
      videoCss = video.style.cssText;
      container.style.cssText += ';position:fixed !important;left:0 !important;top:0 !important;' +
        'width:100vw !important;height:100vh !important;max-width:none !important;max-height:none !important;' +
        'z-index:2147483646 !important;margin:0 !important;transform:none !important;background:#000 !important;';
      // 원본 영상이 보간 화면보다 위에 그려지는 사이트가 있어, 원본은 거의 투명하게 만든다.
      // (완전히 0이면 브라우저가 화면에 안 보이는 영상으로 보고 프레임 갱신을 멈출 수 있어 0.01)
      video.style.cssText += ';width:100% !important;height:100% !important;object-fit:contain !important;' +
        'opacity:0.01 !important;';
      canvas.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:100vw;height:100vh;' +
        'background:#000;touch-action:manipulation;display:block;';
      video.insertAdjacentElement('afterend', canvas);
      var r = container.getBoundingClientRect();
      if (r.width >= window.innerWidth * 0.9 && r.height >= window.innerHeight * 0.9) return;
      // 상위 요소 구조 때문에 화면 전체로 못 키우면 되돌린다
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      restoreContainer();
    }
    canvas.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:100vw;height:100vh;' +
      'z-index:2147483646;background:#000;touch-action:manipulation;display:block;';
    document.documentElement.appendChild(canvas);
  }

  function restoreContainer() {
    if (container) {
      container.style.cssText = containerCss;
      if (video) video.style.cssText = videoCss;
      container = null;
    }
  }

  /** 영상에 들어 있는 자막 트랙(track)은 캔버스에 가려지므로 직접 그린다. */
  function buildSubtitles() {
    subEl = document.createElement('div');
    subEl.style.cssText = 'all:initial;position:fixed;left:5%;right:5%;bottom:7%;z-index:2147483647;' +
      'text-align:center;pointer-events:none;font:bold 22px sans-serif;color:#fff;white-space:pre-line;' +
      'text-shadow:0 0 4px #000,0 0 4px #000,0 0 2px #000;display:none;';
    document.documentElement.appendChild(subEl);
    subTimer = setInterval(updateSubtitles, 200);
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

  // ---------------------------------------------------------------- 프레임(iframe) 간 연동
  // 영상이 iframe 안에 있으면: 위에서 아래로 'start'를 전달하고,
  // 영상을 찾은 프레임은 위로 'expand'를 보내 자기 iframe을 화면 전체로 펼치게 한다.

  var isTop = (window.top === window);
  var expanded = null, expandedCss = '', childActive = false, notFoundTimer = 0;

  function iframes() {
    var list = [], f = document.querySelectorAll('iframe, frame');
    for (var i = 0; i < f.length; i++) list.push(f[i]);
    return list;
  }

  function broadcast(msg) {
    var f = iframes();
    for (var i = 0; i < f.length; i++) {
      try { f[i].contentWindow.postMessage(msg, '*'); } catch (e) {}
    }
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
      var el = frameOf(e.source);
      if (el && expanded !== el) {
        collapse();
        expanded = el;
        expandedCss = el.style.cssText;
        el.style.cssText = 'position:fixed !important;left:0 !important;top:0 !important;' +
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

    loadQuality();
    autoLevel = 'balanced';

    canvas = document.createElement('canvas');
    canvas.addEventListener('click', function () {
      if (ui && ui.style.display === 'flex') ui.style.display = 'none'; else showUi();
    });
    placeCanvas();
    try {
      initGl();
    } catch (e) {
      toast(String(e.message || e));
      FB.stop();
      return;
    }
    osdOn = getPref('osd') !== '0';
    fillMode = getPref('fill') === '1';
    targetFps = parseInt(getPref('target'), 10) || 120;
    if (TARGETS.indexOf(targetFps) < 0) targetFps = 120;
    applyRefresh();
    cutTotal = 0;
    buildUi();
    buildSubtitles();
    buildOsd();
    updateOsd();
    resize();
    window.addEventListener('resize', resize);

    running = true;
    cur = next = -1; dirty = true; blackCount = 0; lastVfc = 0; lastTime = -1;
    lastRaf = 0; minFrameMs = 1e9; perfT0 = 0; rafCount = 0; lateCount = 0;
    setMode(true);
    if (video.paused) { try { video.play(); } catch (e) {} }
    if (video.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onVideoFrame);
    ingest(video.currentTime, performance.now());
    raf = requestAnimationFrame(loop);
    showUi();
  };

  FB.stop = function () {
    var wasRunning = running;
    if (childActive) { broadcast({ __fb: 'stop' }); collapse(); }
    if (!wasRunning) { if (isTop) setMode(false); return; }
    if (!isTop) window.parent.postMessage({ __fb: 'collapse' }, '*');
    running = false;
    cancelAnimationFrame(raf);
    if (video && vfc && video.cancelVideoFrameCallback) { try { video.cancelVideoFrameCallback(vfc); } catch (e) {} }
    window.removeEventListener('resize', resize);
    clearTimeout(hideTimer);
    clearInterval(subTimer);
    if (backdrop && backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
    if (osdEl && osdEl.parentNode) osdEl.parentNode.removeChild(osdEl);
    backdrop = null; osdEl = null;
    if (subEl && subEl.parentNode) subEl.parentNode.removeChild(subEl);
    subEl = null;
    restoreContainer();
    if (gl) {
      var ext = gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    }
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    if (ui && ui.parentNode) ui.parentNode.removeChild(ui);
    gl = null; canvas = null; ui = null; statsEl = null; qualityBtn = null; fitBtn = null; osdBtn = null; capW = capH = 0;
    setMode(false);
  };

  FB.toggle = function () { if (running || childActive) FB.stop(); else FB.start(); };
  FB.isOn = function () { return running || childActive; };
})();
