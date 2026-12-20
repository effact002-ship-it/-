/*
 * FrameBoost 웹 보간 스크립트
 * 페이지의 <video>에서 새 프레임을 받아(WebGL2) 움직임을 계산하고,
 * 화면 전체를 덮는 캔버스에 디스플레이 주사율로 중간 프레임을 그린다.
 * 영상 원본은 그대로 재생(소리 포함)되고, 화면만 캔버스로 대체된다.
 */
(function () {
  'use strict';
  if (window.__FB) return;
  var FB = window.__FB = {};

  var MAX_INTERVAL = 150;   // ms. 이보다 길게 멈췄다 바뀌면(일시정지, 탐색) 바로 전환
  var DUP = 0.8;            // 썸네일 평균 차이(0~255) 이하면 같은 그림
  var THUMB_LEVEL = 3;
  var OCCL = 0.15;
  var BLACK_FRAMES = 30;

  var running = false, interpOn = true;
  var video = null, canvas = null, ui = null, statsEl = null, interpBtn = null, playBtn = null;
  var gl = null, P = {}, raf = 0, vfc = 0, hideTimer = 0;
  var capW = 0, capH = 0, lumaW, lumaH, coarseW, coarseH, fineW, fineH, thumbW, thumbH;
  var frameTex = [], lumaTex = [], thumbs = [], lumaFbo;
  var flowCoarseTex, flowCoarseFbo, flowFineTex, flowFineFbo, flowSmoothTex, flowSmoothFbo, thumbBuf;
  var cur = -1, next = -1, lastArrival = 0, segStart = 0, segDur = 0, dirty = true, wasSeg = false;
  var srcCount = 0, outCount = 0, statT0 = 0, blackCount = 0, lastVfc = 0, lastTime = -1;

  function bridge() { return window.FBAndroid; }
  function toast(m) { try { if (bridge()) bridge().toast(m); } catch (e) {} }
  function setMode(on) { try { if (bridge()) bridge().onMode(on); } catch (e) {} }

  // ---------------------------------------------------------------- 셰이더

  var VS = '#version 300 es\n' +
    'out vec2 uv;\n' +
    'void main(){\n' +
    '  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n' +
    '  uv = p;\n' +
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n' +
    '}\n';

  var FS_LUMA = '#version 300 es\n' +
    'precision mediump float;\n' +
    'uniform sampler2D tex; uniform vec2 texel;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec3 c = texture(tex, uv + texel * vec2(-1.0, -1.0)).rgb\n' +
    '         + texture(tex, uv + texel * vec2( 1.0, -1.0)).rgb\n' +
    '         + texture(tex, uv + texel * vec2(-1.0,  1.0)).rgb\n' +
    '         + texture(tex, uv + texel * vec2( 1.0,  1.0)).rgb;\n' +
    '  o = vec4(dot(c * 0.25, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);\n' +
    '}\n';

  var FS_FLOW = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D A; uniform sampler2D B; uniform sampler2D prevFlow;\n' +
    'uniform float lod; uniform vec2 texel; uniform int radius; uniform float psz;\n' +
    'uniform int usePrev; uniform float lambda;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'float cost(vec2 d){\n' +
    '  float s = 0.0;\n' +
    '  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {\n' +
    '    vec2 off = vec2(float(i), float(j)) * texel * psz;\n' +
    '    s += abs(textureLod(A, uv + off, lod).r - textureLod(B, uv + off + d, lod).r);\n' +
    '  }\n' +
    '  return s;\n' +
    '}\n' +
    'void main(){\n' +
    '  vec2 base = usePrev == 1 ? textureLod(prevFlow, uv, 0.0).rg : vec2(0.0);\n' +
    '  float best = 1e9; vec2 bd = base;\n' +
    '  for (int y = -radius; y <= radius; y++) for (int x = -radius; x <= radius; x++) {\n' +
    '    vec2 d = base + vec2(float(x), float(y)) * texel;\n' +
    '    float c = cost(d) + lambda * length(d / texel);\n' +
    '    if (c < best) { best = c; bd = d; }\n' +
    '  }\n' +
    '  o = vec4(bd, best, 1.0);\n' +
    '}\n';

  var FS_SMOOTH = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D src; uniform vec2 texel;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec2 acc = vec2(0.0); float ws = 0.0;\n' +
    '  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {\n' +
    '    vec4 f = texture(src, uv + vec2(float(i), float(j)) * texel);\n' +
    '    float w = 1.0 / (1.0 + f.b * 20.0) / (1.0 + float(i * i + j * j) * 0.3);\n' +
    '    acc += f.rg * w; ws += w;\n' +
    '  }\n' +
    '  o = vec4(acc / ws, 0.0, 1.0);\n' +
    '}\n';

  var FS_INTERP = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D FA; uniform sampler2D FB; uniform sampler2D flow;\n' +
    'uniform float t; uniform float occl;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec2 f = texture(flow, uv).rg;\n' +
    '  vec4 a = texture(FA, uv - t * f);\n' +
    '  vec4 b = texture(FB, uv + (1.0 - t) * f);\n' +
    '  float diff = (abs(a.r - b.r) + abs(a.g - b.g) + abs(a.b - b.b)) / 3.0;\n' +
    '  vec4 m = mix(a, b, t);\n' +
    '  vec4 near = t < 0.5 ? a : b;\n' +
    '  o = vec4(mix(m, near, smoothstep(occl * 0.5, occl, diff)).rgb, 1.0);\n' +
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
    P.blit = prog(FS_BLIT);
    capW = capH = 0;
  }

  function alloc(w, h) {
    var i;
    if (capW) {
      for (i = 0; i < 3; i++) { gl.deleteTexture(frameTex[i]); gl.deleteTexture(lumaTex[i]); }
      gl.deleteTexture(flowCoarseTex); gl.deleteTexture(flowFineTex); gl.deleteTexture(flowSmoothTex);
      gl.deleteFramebuffer(lumaFbo); gl.deleteFramebuffer(flowCoarseFbo);
      gl.deleteFramebuffer(flowFineFbo); gl.deleteFramebuffer(flowSmoothFbo);
    }
    capW = w; capH = h;
    lumaW = Math.max(1, Math.floor(capW / 4));
    lumaH = Math.max(1, Math.floor(capH / 4));
    var levels = 1 + Math.floor(Math.log(Math.max(lumaW, lumaH)) / Math.LN2);
    coarseW = Math.max(1, lumaW >> 2); coarseH = Math.max(1, lumaH >> 2);
    fineW = Math.max(1, lumaW >> 1); fineH = Math.max(1, lumaH >> 1);
    thumbW = Math.max(1, lumaW >> THUMB_LEVEL); thumbH = Math.max(1, lumaH >> THUMB_LEVEL);
    thumbBuf = new Uint8Array(thumbW * thumbH * 4);
    for (i = 0; i < 3; i++) {
      frameTex[i] = newTex(1, gl.RGBA8, capW, capH, gl.LINEAR);
      lumaTex[i] = newTex(levels, gl.R8, lumaW, lumaH, gl.LINEAR_MIPMAP_NEAREST);
      thumbs[i] = new Uint8Array(thumbW * thumbH);
    }
    lumaFbo = newFbo(lumaTex[0]);
    flowCoarseTex = newTex(1, gl.RGBA16F, coarseW, coarseH, gl.LINEAR);
    flowCoarseFbo = newFbo(flowCoarseTex);
    flowFineTex = newTex(1, gl.RGBA16F, fineW, fineH, gl.LINEAR);
    flowFineFbo = newFbo(flowFineTex);
    flowSmoothTex = newTex(1, gl.RGBA16F, fineW, fineH, gl.LINEAR);
    flowSmoothFbo = newFbo(flowSmoothTex);
    cur = -1; next = -1; dirty = true;
  }

  // ---------------------------------------------------------------- 프레임 입력

  function writeSlot() {
    for (var i = 0; i < 3; i++) if (i !== cur && i !== next) return i;
    return 0;
  }

  function ingest() {
    var w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    if (w !== capW || h !== capH) alloc(w, h);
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
    draw();
    bind(0, lumaTex[s]);
    gl.generateMipmap(gl.TEXTURE_2D);

    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, lumaTex[s], THUMB_LEVEL);
    gl.readPixels(0, 0, thumbW, thumbH, gl.RGBA, gl.UNSIGNED_BYTE, thumbBuf);
    var n = thumbW * thumbH, th = thumbs[s], sum = 0, i;
    for (i = 0; i < n; i++) { th[i] = thumbBuf[i * 4]; sum += th[i]; }

    if (sum < n * 3 && !video.paused) {
      if (++blackCount === BLACK_FRAMES) toast('영상이 검게 읽혀요. DRM으로 보호된 영상이면 보간할 수 없어요.');
    } else {
      blackCount = 0;
    }

    var ref = next >= 0 ? next : cur, distinct = true;
    if (ref >= 0) {
      var r = thumbs[ref], d = 0;
      for (i = 0; i < n; i++) d += Math.abs(th[i] - r[i]);
      distinct = d > DUP * n;
    }
    if (distinct) onDistinct(s);
  }

  function onDistinct(s) {
    var now = performance.now();
    srcCount++;
    dirty = true;
    if (cur < 0) { cur = s; lastArrival = now; return; }
    if (next >= 0) cur = next;
    next = s;
    var interval = now - lastArrival;
    lastArrival = now;
    segStart = now;
    if (interval > MAX_INTERVAL) {
      segDur = 0;
    } else {
      segDur = interval;
      computeFlow(cur, next);
    }
  }

  function computeFlow(a, b) {
    var p = P.flow;
    gl.bindFramebuffer(gl.FRAMEBUFFER, flowCoarseFbo);
    gl.viewport(0, 0, coarseW, coarseH);
    gl.useProgram(p);
    bind(0, lumaTex[a]); bind(1, lumaTex[b]); bind(2, flowSmoothTex);
    gl.uniform1i(U(p, 'A'), 0);
    gl.uniform1i(U(p, 'B'), 1);
    gl.uniform1i(U(p, 'prevFlow'), 2);
    gl.uniform1f(U(p, 'lod'), 2);
    gl.uniform2f(U(p, 'texel'), 1 / coarseW, 1 / coarseH);
    gl.uniform1i(U(p, 'radius'), 6);
    gl.uniform1f(U(p, 'psz'), 1.5);
    gl.uniform1i(U(p, 'usePrev'), 0);
    gl.uniform1f(U(p, 'lambda'), 0.01);
    draw();

    gl.bindFramebuffer(gl.FRAMEBUFFER, flowFineFbo);
    gl.viewport(0, 0, fineW, fineH);
    bind(2, flowCoarseTex);
    gl.uniform1f(U(p, 'lod'), 1);
    gl.uniform2f(U(p, 'texel'), 1 / fineW, 1 / fineH);
    gl.uniform1i(U(p, 'radius'), 2);
    gl.uniform1i(U(p, 'usePrev'), 1);
    draw();

    gl.bindFramebuffer(gl.FRAMEBUFFER, flowSmoothFbo);
    gl.viewport(0, 0, fineW, fineH);
    gl.useProgram(P.smooth);
    bind(0, flowFineTex);
    gl.uniform1i(U(P.smooth, 'src'), 0);
    gl.uniform2f(U(P.smooth, 'texel'), 1 / fineW, 1 / fineH);
    draw();
  }

  function onVideoFrame() {
    if (!running) return;
    lastVfc = performance.now();
    vfc = video.requestVideoFrameCallback(onVideoFrame);
    ingest();
  }

  // ---------------------------------------------------------------- 출력

  function loop() {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    var now = performance.now();

    // 프레임 콜백이 오지 않는 환경 대비: 재생 중인데 300ms 넘게 소식이 없으면 직접 읽는다
    if (!video.paused && now - lastVfc > 300 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      ingest();
    }

    var inSeg = interpOn && cur >= 0 && next >= 0 && segDur > 0 && now - segStart < segDur;
    if (inSeg || dirty || wasSeg) {
      dirty = false;
      wasSeg = inSeg;
      render(inSeg, now);
      outCount++;
    }

    if (now - statT0 >= 1000) {
      if (statsEl) statsEl.textContent = '원본 ' + srcCount + ' / 출력 ' + outCount + 'fps';
      srcCount = 0; outCount = 0; statT0 = now;
    }
  }

  function render(inSeg, now) {
    var W = canvas.width, H = canvas.height;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (cur < 0 || !capW) return;

    var va = capW / capH, oa = W / H, vw, vh;
    if (va > oa) { vw = W; vh = Math.round(W / va); } else { vh = H; vw = Math.round(H * va); }
    gl.viewport(Math.floor((W - vw) / 2), Math.floor((H - vh) / 2), vw, vh);

    if (next < 0) {
      blit(cur);
    } else if (!inSeg) {
      blit(next);
    } else {
      var t = Math.max(0, Math.min(1, (now - segStart) / segDur));
      gl.useProgram(P.interp);
      bind(0, frameTex[cur]); bind(1, frameTex[next]); bind(2, flowSmoothTex);
      gl.uniform1i(U(P.interp, 'FA'), 0);
      gl.uniform1i(U(P.interp, 'FB'), 1);
      gl.uniform1i(U(P.interp, 'flow'), 2);
      gl.uniform1f(U(P.interp, 't'), t);
      gl.uniform1f(U(P.interp, 'occl'), OCCL);
      draw();
    }
  }

  function blit(s) {
    gl.useProgram(P.blit);
    bind(0, frameTex[s]);
    gl.uniform1i(U(P.blit, 'tex'), 0);
    draw();
  }

  function resize() {
    if (!canvas) return;
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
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

  function buildUi() {
    ui = document.createElement('div');
    ui.style.cssText = 'all:initial;position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:none;' +
      'align-items:center;padding:10px;background:rgba(0,0,0,0.7);font:14px sans-serif;color:#fff;';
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
    ui.appendChild(button('나가기', function () { FB.stop(); }));
    statsEl = document.createElement('span');
    statsEl.style.cssText = 'all:initial;font:13px sans-serif;color:#ccc;margin-left:8px;';
    ui.appendChild(statsEl);
    document.documentElement.appendChild(ui);
  }

  function updatePlay() { if (playBtn) playBtn.textContent = video.paused ? '재생' : '일시정지'; }

  function showUi() {
    if (!ui) return;
    updatePlay();
    ui.style.display = 'flex';
    clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { if (ui) ui.style.display = 'none'; }, 3500);
  }

  // ---------------------------------------------------------------- 시작 / 종료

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

    canvas = document.createElement('canvas');
    canvas.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:100vw;height:100vh;' +
      'z-index:2147483646;background:#000;touch-action:manipulation;';
    canvas.addEventListener('click', function () {
      if (ui && ui.style.display === 'flex') ui.style.display = 'none'; else showUi();
    });
    document.documentElement.appendChild(canvas);
    try {
      initGl();
    } catch (e) {
      toast(String(e.message || e));
      FB.stop();
      return;
    }
    buildUi();
    resize();
    window.addEventListener('resize', resize);

    running = true;
    cur = next = -1; dirty = true; blackCount = 0; lastVfc = 0; lastTime = -1;
    setMode(true);
    if (video.paused) { try { video.play(); } catch (e) {} }
    if (video.requestVideoFrameCallback) vfc = video.requestVideoFrameCallback(onVideoFrame);
    ingest();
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
    if (gl) {
      var ext = gl.getExtension('WEBGL_lose_context');
      if (ext) ext.loseContext();
    }
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    if (ui && ui.parentNode) ui.parentNode.removeChild(ui);
    gl = null; canvas = null; ui = null; statsEl = null; capW = capH = 0;
    setMode(false);
  };

  FB.toggle = function () { if (running || childActive) FB.stop(); else FB.start(); };
  FB.isOn = function () { return running || childActive; };
})();
