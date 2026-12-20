/*
 * RIFE 4.16 lite 신경망을 WebGL2 셰이더로 직접 실행 (프레임 보간용 움직임 추정)
 *
 * 입력: 두 그림(같은 크기 텍스처), 시점 t
 * 출력: 신경망 해상도의 움직임 텍스처 flow(RGBA16F: 중간->A x,y / 중간->B x,y, 단위=신경망 픽셀)
 *       섞는 비율 mask(RGBA16F .r, 시그모이드 전 값)
 * 구조(ONNX에서 확인): encode(3->16 s2, 16, 16, convT->4) / block0~3(배율 8,4,2,1; 채널 128,96,64,48)
 *   block 입력 = [A, B, fA, fB, t] (block0) / [A', B', fA', fB', t, mask, flow/s] (뒤 블록, '는 움직임으로 당긴 것)
 *   conv0: s2 두 번 -> 잔차 합성곱 8개 -> convT(->24) -> 픽셀셔플(6) -> 확대 -> 움직임 누적
 * 텐서: TEXTURE_2D_ARRAY RGBA16F (채널 4개씩 한 층)
 * 가중치: RGBA16F 2D 텍스처(가로 4096), 출력 4채널 x 입력 4채널 = 텍셀 4개(mat4)
 */
(function () {
  'use strict';
  if (window.FBRife) return;

  var VS = '#version 300 es\n' +
    'void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }\n';

  var HDR = '#version 300 es\n' +
    'precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;\n';

  var WT = 'uniform sampler2D Wt;\n' +
    'vec4 wt(int L){ return texelFetch(Wt, ivec2(L & 4095, L >> 12), 0); }\n' +
    'mat4 wm(int L){ return mat4(wt(L), wt(L + 1), wt(L + 2), wt(L + 3)); }\n';

  // 3x3 합성곱(패딩 1), stride 1/2, 편향, 잔차(선택), LeakyReLU 0.2(선택)
  var FS_CONV = HDR + WT +
    'uniform sampler2DArray X; uniform sampler2DArray Res;\n' +
    'uniform ivec2 inSize; uniform int nIg; uniform int stride; uniform int wBase; uniform int bBase; uniform int og; uniform int act; uniform int useRes;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  ivec2 op = ivec2(gl_FragCoord.xy);\n' +
    '  vec4 acc = wt(bBase + og);\n' +
    '  ivec2 ip0 = op * stride - 1;\n' +
    '  for (int ig = 0; ig < nIg; ig++) {\n' +
    '    int wl = wBase + (og * nIg + ig) * 36;\n' +
    '    for (int k = 0; k < 9; k++) {\n' +
    '      ivec2 ip = ip0 + ivec2(k % 3, k / 3);\n' +
    '      if (ip.x >= 0 && ip.y >= 0 && ip.x < inSize.x && ip.y < inSize.y)\n' +
    '        acc += texelFetch(X, ivec3(ip, ig), 0) * wm(wl + k * 4);\n' +
    '    }\n' +
    '  }\n' +
    '  if (useRes == 1) acc += texelFetch(Res, ivec3(op, og), 0);\n' +
    '  if (act == 1) acc = max(acc, 0.2 * acc);\n' +
    '  o = acc;\n' +
    '}\n';

  // 4x4 전치 합성곱 stride 2, 패딩 1 (출력 = 입력 x2)
  var FS_CONVT = HDR + WT +
    'uniform sampler2DArray X;\n' +
    'uniform ivec2 inSize; uniform int nIg; uniform int wBase; uniform int bBase; uniform int og;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  ivec2 op = ivec2(gl_FragCoord.xy);\n' +
    '  vec4 acc = wt(bBase + og);\n' +
    '  int ky0 = (op.y + 1) & 1, kx0 = (op.x + 1) & 1;\n' +
    '  for (int ig = 0; ig < nIg; ig++) {\n' +
    '    int wl = wBase + (og * nIg + ig) * 64;\n' +
    '    for (int a = 0; a < 2; a++) for (int b = 0; b < 2; b++) {\n' +
    '      int ky = ky0 + 2 * a, kx = kx0 + 2 * b;\n' +
    '      ivec2 ip = ivec2((op.x + 1 - kx) / 2, (op.y + 1 - ky) / 2);\n' +
    '      if (ip.x >= 0 && ip.y >= 0 && ip.x < inSize.x && ip.y < inSize.y)\n' +
    '        acc += texelFetch(X, ivec3(ip, ig), 0) * wm(wl + (ky * 4 + kx) * 4);\n' +
    '    }\n' +
    '  }\n' +
    '  o = acc;\n' +
    '}\n';

  // 블록 입력 만들기(+ 1/s 축소, PyTorch bilinear align_corners=False 와 같은 방식)
  var FS_ASM = HDR +
    'uniform sampler2DArray IA; uniform sampler2DArray IB; uniform sampler2DArray FA; uniform sampler2DArray FB;\n' +
    'uniform sampler2D FL; uniform sampler2D MK;\n' +
    'uniform ivec2 netSize; uniform int s; uniform int layer; uniform int first; uniform float t;\n' +
    'out vec4 o;\n' +
    'vec4 smp(sampler2DArray T, vec2 p){ return texture(T, vec3((p + 0.5) / vec2(netSize), 0.0)); }\n' +
    'vec4 val(ivec2 q){\n' +
    '  vec2 p = vec2(q);\n' +
    '  vec4 f = first == 1 ? vec4(0.0) : texelFetch(FL, q, 0);\n' +
    '  vec2 pa = p + f.xy, pb = p + f.zw;\n' +
    '  if (layer == 0) { vec3 a = smp(IA, pa).rgb; return vec4(a, smp(IB, pb).r); }\n' +
    '  if (layer == 1) { vec3 b = smp(IB, pb).rgb; vec4 fa = smp(FA, pa); return vec4(b.gb, fa.xy); }\n' +
    '  if (layer == 2) { vec4 fa = smp(FA, pa), fb = smp(FB, pb); return vec4(fa.zw, fb.xy); }\n' +
    '  if (layer == 3) { vec4 fb = smp(FB, pb); return vec4(fb.zw, t, first == 1 ? 0.0 : texelFetch(MK, q, 0).r); }\n' +
    '  return f / float(s);\n' +
    '}\n' +
    'void main(){\n' +
    '  ivec2 o2 = ivec2(gl_FragCoord.xy);\n' +
    '  if (s == 1) { o = val(o2); return; }\n' +
    '  vec2 src = max((vec2(o2) + 0.5) * float(s) - 0.5, vec2(0.0));\n' +
    '  ivec2 i0 = ivec2(floor(src)); vec2 fr = src - vec2(i0);\n' +
    '  ivec2 i1 = min(i0 + 1, netSize - 1);\n' +
    '  o = mix(mix(val(i0), val(ivec2(i1.x, i0.y)), fr.x), mix(val(ivec2(i0.x, i1.y)), val(i1), fr.x), fr.y);\n' +
    '}\n';

  // convT 출력(24ch, 넷/2s) -> 픽셀셔플(6ch, 넷/s) -> s배 확대 -> 움직임 누적, 섞는 비율
  var FS_POST = HDR +
    'uniform sampler2DArray CT; uniform sampler2D FL;\n' +
    'uniform ivec2 netSize; uniform ivec2 lowSize; uniform int s; uniform int first;\n' +
    'layout(location = 0) out vec4 oFlow; layout(location = 1) out vec4 oMask;\n' +
    'vec4 ch(int c, ivec2 Y){ int k = c * 4 + (Y.y & 1) * 2 + (Y.x & 1); return vec4(texelFetch(CT, ivec3(Y >> 1, k >> 2), 0)[k & 3]); }\n' +
    'void ps(ivec2 Y, out vec4 f, out float m){ f = vec4(ch(0, Y).x, ch(1, Y).x, ch(2, Y).x, ch(3, Y).x); m = ch(4, Y).x; }\n' +
    'void main(){\n' +
    '  ivec2 p = ivec2(gl_FragCoord.xy);\n' +
    '  vec4 f; float m;\n' +
    '  if (s == 1) { ps(p, f, m); }\n' +
    '  else {\n' +
    '    vec2 src = max((vec2(p) + 0.5) / float(s) - 0.5, vec2(0.0));\n' +
    '    ivec2 i0 = ivec2(floor(src)); vec2 fr = src - vec2(i0); ivec2 i1 = min(i0 + 1, lowSize - 1);\n' +
    '    vec4 f00, f10, f01, f11; float m00, m10, m01, m11;\n' +
    '    ps(i0, f00, m00); ps(ivec2(i1.x, i0.y), f10, m10); ps(ivec2(i0.x, i1.y), f01, m01); ps(i1, f11, m11);\n' +
    '    f = mix(mix(f00, f10, fr.x), mix(f01, f11, fr.x), fr.y);\n' +
    '    m = mix(mix(m00, m10, fr.x), mix(m01, m11, fr.x), fr.y);\n' +
    '  }\n' +
    '  vec4 prev = first == 1 ? vec4(0.0) : texelFetch(FL, p, 0);\n' +
    '  oFlow = prev + f * float(s);\n' +
    '  oMask = vec4(m, 0.0, 0.0, 1.0);\n' +
    '}\n';

  // 원본 텍스처(2D) -> 신경망 해상도 그림(배열 1층), 2x2 평균으로 축소
  var FS_PRE = HDR +
    'uniform sampler2D S; uniform vec2 netSize; uniform vec2 srcTexel; uniform int flipY;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  vec2 uv = gl_FragCoord.xy / netSize; if (flipY == 1) uv.y = 1.0 - uv.y;\n' +
    '  vec2 d = 0.25 / netSize; d = max(d, vec2(0.0));\n' +
    '  vec3 c = texture(S, uv + vec2(-d.x, -d.y)).rgb + texture(S, uv + vec2(d.x, -d.y)).rgb + texture(S, uv + vec2(-d.x, d.y)).rgb + texture(S, uv + vec2(d.x, d.y)).rgb;\n' +
    '  o = vec4(c * 0.25, 0.0);\n' +
    '}\n';

  function Net(gl, layersJson, weightsU16) {
    this.gl = gl;
    var self = this;
    function sh(type, src) {
      var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('RIFE 셰이더: ' + gl.getShaderInfoLog(s));
      return s;
    }
    function prog(fs) {
      var p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('RIFE 링크: ' + gl.getProgramInfoLog(p));
      p.u = {};
      return p;
    }
    this.P = { conv: prog(FS_CONV), convt: prog(FS_CONVT), asm: prog(FS_ASM), post: prog(FS_POST), pre: prog(FS_PRE) };
    this.fbo = gl.createFramebuffer();
    this.vao = gl.createVertexArray();
    this.packWeights(layersJson, weightsU16);
    this.size = null;
  }

  Net.prototype.U = function (p, n) { var gl = this.gl; if (!(n in p.u)) p.u[n] = gl.getUniformLocation(p, n); return p.u[n]; };

  // ONNX 순서 가중치(float16) -> mat4 텍셀 배치
  Net.prototype.packWeights = function (meta, w) {
    var gl = this.gl, L = meta.layers, total = 0, i;
    var info = [];
    for (i = 0; i < L.length; i++) {
      var sh = L[i].shape, isT = L[i].kind.indexOf('ConvTranspose') === 0;
      var cout = isT ? sh[1] : sh[0], cin = isT ? sh[0] : sh[1], taps = sh[2] * sh[3];
      var nOg = Math.ceil(cout / 4), nIg = Math.ceil(cin / 4);
      info.push({ name: L[i].name, isT: isT, cout: cout, cin: cin, taps: taps, nOg: nOg, nIg: nIg, stride: L[i].kind.indexOf('_s2') > 0 ? 2 : 1,
        wBase: total, bBase: total + nOg * nIg * taps * 4, src: L[i] });
      total += nOg * nIg * taps * 4 + nOg;
    }
    var W = 4096, H = Math.ceil(total / W);
    var buf = new Uint16Array(W * H * 4);
    for (i = 0; i < info.length; i++) {
      var I = info[i], wo = I.src.w, bo = I.src.b, og, ig, k, j, c;
      for (og = 0; og < I.nOg; og++) for (ig = 0; ig < I.nIg; ig++) for (k = 0; k < I.taps; k++) for (j = 0; j < 4; j++) {
        var co = og * 4 + j, texel = I.wBase + ((og * I.nIg + ig) * I.taps + k) * 4 + j;
        if (co >= I.cout) continue;
        for (c = 0; c < 4; c++) {
          var ci = ig * 4 + c;
          if (ci >= I.cin) continue;
          var idx = I.isT ? ((ci * I.cout + co) * I.taps + k) : ((co * I.cin + ci) * I.taps + k);
          buf[texel * 4 + c] = w[wo + idx];
        }
      }
      for (og = 0; og < I.nOg; og++) for (j = 0; j < 4; j++) if (og * 4 + j < I.cout) buf[(I.bBase + og) * 4 + j] = w[bo + og * 4 + j];
    }
    this.wTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.wTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.HALF_FLOAT, buf);
    this.L = {};
    for (i = 0; i < info.length; i++) this.L[info[i].name] = info[i];
  };

  Net.prototype.arr = function (w, h, layers, filter) {
    var gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, w, h, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, filter || gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, filter || gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return { tex: t, w: w, h: h, n: layers };
  };
  Net.prototype.tex2 = function (w, h) {
    var gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };

  /** 신경망 해상도 설정(가로, 세로는 32의 배수) */
  Net.prototype.setSize = function (w, h) {
    if (this.size && this.size[0] === w && this.size[1] === h) return;
    var gl = this.gl;
    this.free();
    this.size = [w, h];
    var LIN = gl.LINEAR;
    this.img = [this.arr(w, h, 1, LIN), this.arr(w, h, 1, LIN)];
    this.feat = [this.arr(w, h, 1, LIN), this.arr(w, h, 1, LIN)];
    this.e1 = this.arr(w >> 1, h >> 1, 4); this.e2 = this.arr(w >> 1, h >> 1, 4);
    this.flow = [this.tex2(w, h), this.tex2(w, h)];
    this.mask = [this.tex2(w, h), this.tex2(w, h)];
    this.blocks = [];
    var CH = [128, 96, 64, 48], S = [8, 4, 2, 1];
    for (var b = 0; b < 4; b++) {
      var s = S[b], lw = w / s, lh = h / s, c = CH[b];
      this.blocks.push({ s: s, c: c, lw: lw, lh: lh,
        x: this.arr(lw, lh, 5), h1: this.arr(lw >> 1, lh >> 1, c / 8), r0: this.arr(lw >> 2, lh >> 2, c / 4), r1: this.arr(lw >> 2, lh >> 2, c / 4),
        ct: this.arr(lw >> 1, lh >> 1, 6) });
    }
  };

  Net.prototype.free = function () {
    if (!this.size) return;
    var gl = this.gl, all = [this.img[0], this.img[1], this.feat[0], this.feat[1], this.e1, this.e2], i;
    for (i = 0; i < this.blocks.length; i++) { var B = this.blocks[i]; all.push(B.x, B.h1, B.r0, B.r1, B.ct); }
    for (i = 0; i < all.length; i++) gl.deleteTexture(all[i].tex);
    for (i = 0; i < 2; i++) { gl.deleteTexture(this.flow[i]); gl.deleteTexture(this.mask[i]); }
    this.size = null;
  };

  Net.prototype.target = function (tensor, layer, w, h) {
    var gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tensor.tex, 0, layer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.viewport(0, 0, w, h);
  };
  Net.prototype.bindA = function (unit, tensor) { var gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tensor.tex); };
  Net.prototype.bind2 = function (unit, t) { var gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
  Net.prototype.draw = function () { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); };

  Net.prototype.conv = function (name, X, Y, act, Res) {
    var gl = this.gl, I = this.L[name], p = I.isT ? this.P.convt : this.P.conv, U = this.U.bind(this, p);
    gl.useProgram(p);
    this.bind2(0, this.wTex); gl.uniform1i(U('Wt'), 0);
    this.bindA(1, X); gl.uniform1i(U('X'), 1);
    if (!I.isT) { this.bindA(2, Res || X); gl.uniform1i(U('Res'), 2); gl.uniform1i(U('stride'), I.stride); gl.uniform1i(U('act'), act ? 1 : 0); gl.uniform1i(U('useRes'), Res ? 1 : 0); }
    gl.uniform2i(U('inSize'), X.w, X.h);
    gl.uniform1i(U('nIg'), I.nIg);
    gl.uniform1i(U('wBase'), I.wBase);
    gl.uniform1i(U('bBase'), I.bBase);
    for (var og = 0; og < I.nOg; og++) {
      this.target(Y, og, Y.w, Y.h);
      gl.uniform1i(U('og'), og);
      this.draw();
    }
  };

  /** 원본 2D 텍스처를 신경망 입력 그림으로(k = 0: A, 1: B) */
  Net.prototype.load = function (k, srcTex, srcW, srcH, flipY) {
    var gl = this.gl, p = this.P.pre, U = this.U.bind(this, p);
    gl.useProgram(p);
    this.target(this.img[k], 0, this.size[0], this.size[1]);
    this.bind2(0, srcTex); gl.uniform1i(U('S'), 0);
    gl.uniform2f(U('netSize'), this.size[0], this.size[1]);
    gl.uniform2f(U('srcTexel'), 1 / srcW, 1 / srcH);
    gl.uniform1i(U('flipY'), flipY ? 1 : 0);
    this.draw();
    // 특징(encode)
    this.conv('/encode/cnn0', this.img[k], this.e1, true);
    this.conv('/encode/cnn1', this.e1, this.e2, true);
    this.conv('/encode/cnn2', this.e2, this.e1, true);
    this.conv('/encode/cnn3', this.e1, this.feat[k], false);
  };

  /** 신경망 실행(load(0), load(1) 이후). 결과: this.out = {flow, mask} */
  Net.prototype.run = function (t, dstFlow, dstMask) {
    var gl = this.gl, w = this.size[0], h = this.size[1], cur = 0, b, i;
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    for (b = 0; b < 4; b++) {
      var B = this.blocks[b], first = b === 0 ? 1 : 0, pa = this.P.asm, U = this.U.bind(this, pa);
      // 입력 조립
      gl.useProgram(pa);
      this.bindA(0, this.img[0]); gl.uniform1i(U('IA'), 0);
      this.bindA(1, this.img[1]); gl.uniform1i(U('IB'), 1);
      this.bindA(2, this.feat[0]); gl.uniform1i(U('FA'), 2);
      this.bindA(3, this.feat[1]); gl.uniform1i(U('FB'), 3);
      this.bind2(4, this.flow[cur]); gl.uniform1i(U('FL'), 4);
      this.bind2(5, this.mask[cur]); gl.uniform1i(U('MK'), 5);
      gl.uniform2i(U('netSize'), w, h); gl.uniform1i(U('s'), B.s); gl.uniform1i(U('first'), first); gl.uniform1f(U('t'), t);
      for (i = 0; i < 5; i++) { this.target(B.x, i, B.lw, B.lh); gl.uniform1i(U('layer'), i); this.draw(); }
      // 합성곱
      var pre = '/block' + b;
      this.conv(pre + '/conv0/conv0.0/conv0.0.0', B.x, B.h1, true);
      this.conv(pre + '/conv0/conv0.1/conv0.1.0', B.h1, B.r0, true);
      var a = B.r0, c = B.r1;
      for (i = 0; i < 8; i++) { this.conv(pre + '/convblock/convblock.' + i + '/conv', a, c, true, a); var tmp = a; a = c; c = tmp; }
      this.conv(pre + '/lastconv/lastconv.0', a, B.ct, false);
      // 후처리: 움직임 누적
      var pp = this.P.post, V = this.U.bind(this, pp), nxt = 1 - cur, last = b === 3 && dstFlow;
      gl.useProgram(pp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, last ? dstFlow : this.flow[nxt], 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, last ? dstMask : this.mask[nxt], 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      gl.viewport(0, 0, w, h);
      this.bindA(0, B.ct); gl.uniform1i(V('CT'), 0);
      this.bind2(1, this.flow[cur]); gl.uniform1i(V('FL'), 1);
      gl.uniform2i(V('netSize'), w, h); gl.uniform2i(V('lowSize'), B.lw, B.lh); gl.uniform1i(V('s'), B.s); gl.uniform1i(V('first'), first);
      this.draw();
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      cur = nxt;
    }
    this.out = dstFlow ? { flow: dstFlow, mask: dstMask } : { flow: this.flow[cur], mask: this.mask[cur] };
    return this.out;
  };

  window.FBRife = {
    Net: Net,
    /** 가중치 불러오기: base = 'rife416l' 경로(확장자 제외) */
    loadNet: function (gl, jsonText, buffer) { return new Net(gl, JSON.parse(jsonText), buffer instanceof Uint16Array ? buffer : new Uint16Array(buffer)); },
    /** 32의 배수 신경망 크기(가로 w 기준, 영상 비율 유지) */
    fitSize: function (w, vw, vh) { w = Math.max(64, Math.round(w / 32) * 32); return [w, Math.max(64, Math.round(w * vh / vw / 32) * 32)]; }
  };
})();
