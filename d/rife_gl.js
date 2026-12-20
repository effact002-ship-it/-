/*
 * RIFE 4.16 lite 신경망을 WebGL2 셰이더로 직접 실행 (프레임 보간용 움직임 추정)
 *
 * 입력: 두 그림(텍스처), 출력: 신경망 해상도의 움직임 flow(RGBA16F: 중간->A x,y / 중간->B x,y, 단위=신경망 픽셀)
 *       섞는 비율 mask(RGBA16F .r, 시그모이드 전 값)
 * 구조(ONNX에서 확인): encode(3->16 s2, 16, 16, convT->4) / block0~3(배율 8,4,2,1; 채널 128,96,64,48)
 *   block 입력 = [A, B, fA, fB, t] (block0) / [A', B', fA', fB', t, mask, flow/s] (뒤 블록, '는 움직임으로 당긴 것)
 *   conv0: s2 두 번 -> 잔차 합성곱 8개 -> convT(->24) -> 픽셀셔플(6) -> 확대 -> 움직임 누적
 *
 * 텐서 배치: 채널 4개 묶음(그룹)을 한 장의 2D 텍스처에 바둑판처럼 늘어놓는다(아틀라스).
 *   합성곱 한 층 = 그리기 1번(모바일 GPU는 그리기 대상 전환 비용이 커서 층마다 1번이 중요).
 * 가중치: RGBA16F 2D 텍스처(가로 4096), 출력 4채널 x 입력 4채널 = 텍셀 4개(mat4)
 * 실행: job()이 작은 단계 목록을 돌려주고, 엔진이 화면 프레임마다 몇 단계씩 실행한다(GPU 몰림 방지).
 */
(function () {
  'use strict';
  if (window.FBRife) return;

  var VS = '#version 300 es\n' +
    'void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }\n';

  var HDR = '#version 300 es\n' +
    'precision highp float; precision highp int; precision highp sampler2D;\n' +
    // 아틀라스에서 그룹 g의 (x,y) 읽기. d = (가로, 세로, 열 수)
    'vec4 at(sampler2D T, ivec3 d, int g, ivec2 p){ return texelFetch(T, ivec2((g % d.z) * d.x + p.x, (g / d.z) * d.y + p.y), 0); }\n';

  var WT = 'uniform sampler2D Wt;\n' +
    'vec4 wt(int L){ return texelFetch(Wt, ivec2(L & 4095, L >> 12), 0); }\n' +
    'mat4 wm(int L){ return mat4(wt(L), wt(L + 1), wt(L + 2), wt(L + 3)); }\n';

  // 출력 아틀라스의 내 위치 -> (그룹, 그룹 안 좌표)
  var OUTPOS = 'uniform ivec3 yd; uniform int nOg;\n' +
    'bool outPos(out int og, out ivec2 op){ ivec2 fc = ivec2(gl_FragCoord.xy); ivec2 gp = fc / yd.xy; og = gp.y * yd.z + gp.x; op = fc - gp * yd.xy; return og < nOg; }\n';

  // 3x3 합성곱(패딩 1), stride 1/2, 편향, 잔차(선택), LeakyReLU 0.2(선택)
  var FS_CONV = HDR + WT + OUTPOS +
    'uniform sampler2D X; uniform sampler2D Res; uniform ivec3 xd;\n' +
    'uniform int nIg; uniform int stride; uniform int wBase; uniform int bBase; uniform int act; uniform int useRes;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  int og; ivec2 op; if (!outPos(og, op)) { o = vec4(0.0); return; }\n' +
    '  vec4 acc = wt(bBase + og);\n' +
    '  ivec2 ip0 = op * stride - 1;\n' +
    '  for (int ig = 0; ig < nIg; ig++) {\n' +
    '    int wl = wBase + (og * nIg + ig) * 36;\n' +
    '    ivec2 base = ivec2((ig % xd.z) * xd.x, (ig / xd.z) * xd.y);\n' +
    '    for (int k = 0; k < 9; k++) {\n' +
    '      ivec2 ip = ip0 + ivec2(k % 3, k / 3);\n' +
    '      if (ip.x >= 0 && ip.y >= 0 && ip.x < xd.x && ip.y < xd.y)\n' +
    '        acc += texelFetch(X, base + ip, 0) * wm(wl + k * 4);\n' +
    '    }\n' +
    '  }\n' +
    '  if (useRes == 1) acc += at(Res, yd, og, op);\n' +
    '  if (act == 1) acc = max(acc, 0.2 * acc);\n' +
    '  o = acc;\n' +
    '}\n';

  // 4x4 전치 합성곱 stride 2, 패딩 1 (출력 = 입력 x2)
  var FS_CONVT = HDR + WT + OUTPOS +
    'uniform sampler2D X; uniform ivec3 xd;\n' +
    'uniform int nIg; uniform int wBase; uniform int bBase;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  int og; ivec2 op; if (!outPos(og, op)) { o = vec4(0.0); return; }\n' +
    '  vec4 acc = wt(bBase + og);\n' +
    '  int ky0 = (op.y + 1) & 1, kx0 = (op.x + 1) & 1;\n' +
    '  for (int ig = 0; ig < nIg; ig++) {\n' +
    '    int wl = wBase + (og * nIg + ig) * 64;\n' +
    '    ivec2 base = ivec2((ig % xd.z) * xd.x, (ig / xd.z) * xd.y);\n' +
    '    for (int a = 0; a < 2; a++) for (int b = 0; b < 2; b++) {\n' +
    '      int ky = ky0 + 2 * a, kx = kx0 + 2 * b;\n' +
    '      ivec2 ip = ivec2((op.x + 1 - kx) / 2, (op.y + 1 - ky) / 2);\n' +
    '      if (ip.x >= 0 && ip.y >= 0 && ip.x < xd.x && ip.y < xd.y)\n' +
    '        acc += texelFetch(X, base + ip, 0) * wm(wl + (ky * 4 + kx) * 4);\n' +
    '    }\n' +
    '  }\n' +
    '  o = acc;\n' +
    '}\n';

  // 가중치를 유니폼 버퍼(상수 메모리)에서 읽는 판(출력 그룹마다 그리기 1번, 같은 텍스처 안에서 영역만 바꿔 그림)
  function convU(maxv) {
    return HDR + 'layout(std140) uniform Wb { vec4 w[' + maxv + ']; };\n' +
      'uniform sampler2D X; uniform sampler2D Res; uniform ivec3 xd; uniform ivec3 yd; uniform ivec2 cell; uniform int og;\n' +
      'uniform int nIg; uniform int stride; uniform int act; uniform int useRes; uniform int bIdx;\n' +
      'out vec4 o;\n' +
      'void main(){\n' +
      '  ivec2 op = ivec2(gl_FragCoord.xy) - cell;\n' +
      '  vec4 acc = w[bIdx];\n' +
      '  ivec2 ip0 = op * stride - 1;\n' +
      '  for (int ig = 0; ig < nIg; ig++) {\n' +
      '    ivec2 base = ivec2((ig % xd.z) * xd.x, (ig / xd.z) * xd.y);\n' +
      '    for (int k = 0; k < 9; k++) {\n' +
      '      ivec2 ip = ip0 + ivec2(k % 3, k / 3);\n' +
      '      if (ip.x >= 0 && ip.y >= 0 && ip.x < xd.x && ip.y < xd.y) {\n' +
      '        int L = (ig * 9 + k) * 4;\n' +
      '        acc += texelFetch(X, base + ip, 0) * mat4(w[L], w[L + 1], w[L + 2], w[L + 3]);\n' +
      '      }\n' +
      '    }\n' +
      '  }\n' +
      '  if (useRes == 1) acc += at(Res, yd, og, op);\n' +
      '  if (act == 1) acc = max(acc, 0.2 * acc);\n' +
      '  o = acc;\n' +
      '}\n';
  }
  function convTU(maxv) {
    return HDR + 'layout(std140) uniform Wb { vec4 w[' + maxv + ']; };\n' +
      'uniform sampler2D X; uniform ivec3 xd; uniform ivec2 cell; uniform int nIg; uniform int bIdx;\n' +
      'out vec4 o;\n' +
      'void main(){\n' +
      '  ivec2 op = ivec2(gl_FragCoord.xy) - cell;\n' +
      '  vec4 acc = w[bIdx];\n' +
      '  int ky0 = (op.y + 1) & 1, kx0 = (op.x + 1) & 1;\n' +
      '  for (int ig = 0; ig < nIg; ig++) {\n' +
      '    ivec2 base = ivec2((ig % xd.z) * xd.x, (ig / xd.z) * xd.y);\n' +
      '    for (int a = 0; a < 2; a++) for (int b = 0; b < 2; b++) {\n' +
      '      int ky = ky0 + 2 * a, kx = kx0 + 2 * b;\n' +
      '      ivec2 ip = ivec2((op.x + 1 - kx) / 2, (op.y + 1 - ky) / 2);\n' +
      '      if (ip.x >= 0 && ip.y >= 0 && ip.x < xd.x && ip.y < xd.y) {\n' +
      '        int L = (ig * 16 + ky * 4 + kx) * 4;\n' +
      '        acc += texelFetch(X, base + ip, 0) * mat4(w[L], w[L + 1], w[L + 2], w[L + 3]);\n' +
      '      }\n' +
      '    }\n' +
      '  }\n' +
      '  o = acc;\n' +
      '}\n';
  }

  // 블록 입력 만들기(+ 1/s 축소, PyTorch bilinear align_corners=False 와 같은 방식). 출력 그룹 5개.
  var FS_ASM = HDR + OUTPOS +
    'uniform sampler2D IA; uniform sampler2D IB; uniform sampler2D FA; uniform sampler2D FB;\n' +
    'uniform sampler2D FL; uniform sampler2D MK;\n' +
    'uniform ivec2 netSize; uniform int s; uniform int first; uniform float t;\n' +
    'out vec4 o;\n' +
    'vec4 smp(sampler2D T, vec2 p){ return texture(T, (p + 0.5) / vec2(netSize)); }\n' +
    'vec4 val(ivec2 q, int layer){\n' +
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
    '  int g; ivec2 o2; if (!outPos(g, o2)) { o = vec4(0.0); return; }\n' +
    '  if (s == 1) { o = val(o2, g); return; }\n' +
    '  vec2 src = max((vec2(o2) + 0.5) * float(s) - 0.5, vec2(0.0));\n' +
    '  ivec2 i0 = ivec2(floor(src)); vec2 fr = src - vec2(i0);\n' +
    '  ivec2 i1 = min(i0 + 1, netSize - 1);\n' +
    '  o = mix(mix(val(i0, g), val(ivec2(i1.x, i0.y), g), fr.x), mix(val(ivec2(i0.x, i1.y), g), val(i1, g), fr.x), fr.y);\n' +
    '}\n';

  // convT 출력(24ch, 넷/2s) -> 픽셀셔플(6ch, 넷/s) -> s배 확대 -> 움직임 누적, 섞는 비율
  var FS_POST = HDR +
    'uniform sampler2D CT; uniform ivec3 cd; uniform sampler2D FL;\n' +
    'uniform ivec2 netSize; uniform ivec2 lowSize; uniform int s; uniform int first;\n' +
    'layout(location = 0) out vec4 oFlow; layout(location = 1) out vec4 oMask;\n' +
    'float ch(int c, ivec2 Y){ int k = c * 4 + (Y.y & 1) * 2 + (Y.x & 1); return at(CT, cd, k >> 2, Y >> 1)[k & 3]; }\n' +
    'void ps(ivec2 Y, out vec4 f, out float m){ f = vec4(ch(0, Y), ch(1, Y), ch(2, Y), ch(3, Y)); m = ch(4, Y); }\n' +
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

  // 원본 텍스처(2D) -> 신경망 해상도 그림, 2x2 평균으로 축소
  var FS_PRE = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D S; uniform vec2 netSize;\n' +
    'out vec4 o;\n' +
    'void main(){\n' +
    '  vec2 uv = gl_FragCoord.xy / netSize, d = 0.25 / netSize;\n' +
    '  vec3 c = texture(S, uv + vec2(-d.x, -d.y)).rgb + texture(S, uv + vec2(d.x, -d.y)).rgb + texture(S, uv + vec2(-d.x, d.y)).rgb + texture(S, uv + vec2(d.x, d.y)).rgb;\n' +
    '  o = vec4(c * 0.25, 0.0);\n' +
    '}\n';

  function Net(gl, layersJson, weightsU16) {
    this.gl = gl;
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
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.packWeights(layersJson, weightsU16);
    this.mode = 'tex';
    try { this.packUbo(layersJson, weightsU16, prog); } catch (e) { this.uboErr = String(e.message || e); }
    this.size = null;
    this.key = [null, null];
  }

  Net.prototype.U = function (p, n) { if (!(n in p.u)) p.u[n] = this.gl.getUniformLocation(p, n); return p.u[n]; };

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

  function h2f(h) {
    var s = (h & 0x8000) ? -1 : 1, e = (h >> 10) & 0x1f, m = h & 0x3ff;
    if (e === 0) return s * m * Math.pow(2, -24);
    if (e === 31) return m ? NaN : s * Infinity;
    return s * (1 + m / 1024) * Math.pow(2, e - 15);
  }

  /** 유니폼 버퍼용 가중치: (층, 출력 그룹)마다 [가중치 mat4들..., 편향] 을 정렬 간격에 맞춰 놓는다 */
  Net.prototype.packUbo = function (meta, w, prog) {
    var gl = this.gl, names = Object.keys(this.L), i, maxv = 0;
    for (i = 0; i < names.length; i++) { var I0 = this.L[names[i]]; maxv = Math.max(maxv, I0.nIg * I0.taps * 4 + 1); }
    var limit = gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE);
    if (maxv * 16 > limit) throw new Error('유니폼 버퍼 한도 부족 ' + limit);
    var align = Math.max(16, gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT)) / 4, total = 0;
    for (i = 0; i < names.length; i++) {
      var I = this.L[names[i]], cv = I.nIg * I.taps * 4 + 1;
      I.ubo = [];
      for (var og = 0; og < I.nOg; og++) { I.ubo.push(total); total += Math.ceil(cv * 4 / align) * align; }
    }
    total += maxv * 4; // 마지막 칸도 블록 크기만큼 묶을 수 있게
    var f = new Float32Array(total), wi = 0;
    for (i = 0; i < names.length; i++) {
      var J = this.L[names[i]], src = J.src;
      for (var g = 0; g < J.nOg; g++) {
        var base = J.ubo[g];
        for (var ig = 0; ig < J.nIg; ig++) for (var k = 0; k < J.taps; k++) for (var j = 0; j < 4; j++) {
          var co = g * 4 + j; if (co >= J.cout) continue;
          for (var c = 0; c < 4; c++) {
            var ci = ig * 4 + c; if (ci >= J.cin) continue;
            var idx = J.isT ? ((ci * J.cout + co) * J.taps + k) : ((co * J.cin + ci) * J.taps + k);
            f[base + ((ig * J.taps + k) * 4 + j) * 4 + c] = h2f(w[src.w + idx]);
          }
        }
        var bo = base + (J.nIg * J.taps * 4) * 4;
        for (var jj = 0; jj < 4; jj++) if (g * 4 + jj < J.cout) f[bo + jj] = h2f(w[src.b + g * 4 + jj]);
      }
    }
    this.ubo = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, f, gl.STATIC_DRAW);
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    this.maxv = maxv;
    this.P.convU = prog(convU(maxv)); this.P.convTU = prog(convTU(maxv));
    var ps = [this.P.convU, this.P.convTU];
    for (i = 0; i < 2; i++) gl.uniformBlockBinding(ps[i], gl.getUniformBlockIndex(ps[i], 'Wb'), 0);
    this.uboOk = true;
  };

  Net.prototype.tex2 = function (w, h, filter) {
    var gl = this.gl, t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter || gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter || gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };

  /** 채널 c개 텐서(아틀라스) */
  Net.prototype.tensor = function (w, h, c, filter) {
    var G = Math.ceil(c / 4), cols = Math.max(1, Math.min(G, Math.ceil(Math.sqrt(G * h / w))));
    while (cols * w > this.maxTex && cols > 1) cols--;
    var rows = Math.ceil(G / cols);
    return { tex: this.tex2(w * cols, h * rows, filter), w: w, h: h, G: G, cols: cols, W: w * cols, H: h * rows };
  };

  /** 신경망 해상도 설정(가로, 세로는 32의 배수) */
  Net.prototype.setSize = function (w, h) {
    if (this.size && this.size[0] === w && this.size[1] === h) return;
    this.free();
    this.size = [w, h];
    var gl = this.gl, LIN = gl.LINEAR;
    this.img = [this.tensor(w, h, 3, LIN), this.tensor(w, h, 3, LIN)];
    this.feat = [this.tensor(w, h, 4, LIN), this.tensor(w, h, 4, LIN)];
    this.e1 = this.tensor(w >> 1, h >> 1, 16); this.e2 = this.tensor(w >> 1, h >> 1, 16);
    this.flow = [this.tex2(w, h, LIN), this.tex2(w, h, LIN)];
    this.mask = [this.tex2(w, h, LIN), this.tex2(w, h, LIN)];
    this.blocks = [];
    var CH = [128, 96, 64, 48], S = [8, 4, 2, 1];
    for (var b = 0; b < 4; b++) {
      var s = S[b], lw = w / s, lh = h / s, c = CH[b];
      this.blocks.push({ s: s, c: c, lw: lw, lh: lh,
        x: this.tensor(lw, lh, 20), h1: this.tensor(lw >> 1, lh >> 1, c / 2),
        r0: this.tensor(lw >> 2, lh >> 2, c), r1: this.tensor(lw >> 2, lh >> 2, c),
        ct: this.tensor(lw >> 1, lh >> 1, 24) });
    }
    this.key = [null, null];
  };

  Net.prototype.free = function () {
    if (!this.size) return;
    var gl = this.gl, all = [this.img[0], this.img[1], this.feat[0], this.feat[1], this.e1, this.e2], i;
    for (i = 0; i < this.blocks.length; i++) { var B = this.blocks[i]; all.push(B.x, B.h1, B.r0, B.r1, B.ct); }
    for (i = 0; i < all.length; i++) gl.deleteTexture(all[i].tex);
    for (i = 0; i < 2; i++) { gl.deleteTexture(this.flow[i]); gl.deleteTexture(this.mask[i]); }
    this.size = null;
  };

  Net.prototype.target = function (tex, w, h) {
    var gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.viewport(0, 0, w, h);
  };
  Net.prototype.bind = function (unit, t) { var gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
  // repeat: 시뮬레이터용(느린 GPU 흉내로 같은 그리기를 여러 번)
  Net.prototype.repeat = 1;
  Net.prototype.draw = function () { for (var r = 0; r < this.repeat; r++) this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); };
  Net.prototype.dims = function (p, name, T) { this.gl.uniform3i(this.U(p, name), T.w, T.h, T.cols); };

  Net.prototype.conv = function (name, X, Y, act, Res, part, nparts) {
    if (this.mode === 'ubo' && this.uboOk) return this.convUbo(name, X, Y, act, Res);
    var gl = this.gl, I = this.L[name], p = I.isT ? this.P.convt : this.P.conv, U = this.U.bind(this, p);
    gl.useProgram(p);
    this.target(Y.tex, Y.W, Y.H);
    if (nparts > 1) {
      var y0 = Math.floor(Y.H * part / nparts), y1 = Math.floor(Y.H * (part + 1) / nparts);
      gl.enable(gl.SCISSOR_TEST); gl.scissor(0, y0, Y.W, y1 - y0);
    }
    this.bind(0, this.wTex); gl.uniform1i(U('Wt'), 0);
    this.bind(1, X.tex); gl.uniform1i(U('X'), 1);
    if (!I.isT) {
      this.bind(2, Res ? Res.tex : X.tex); gl.uniform1i(U('Res'), 2);
      gl.uniform1i(U('stride'), I.stride); gl.uniform1i(U('act'), act ? 1 : 0); gl.uniform1i(U('useRes'), Res ? 1 : 0);
    }
    this.dims(p, 'xd', X); this.dims(p, 'yd', Y);
    gl.uniform1i(U('nOg'), I.nOg);
    gl.uniform1i(U('nIg'), I.nIg);
    gl.uniform1i(U('wBase'), I.wBase);
    gl.uniform1i(U('bBase'), I.bBase);
    this.draw();
    if (nparts > 1) gl.disable(gl.SCISSOR_TEST);
  };

  Net.prototype.convUbo = function (name, X, Y, act, Res) {
    var gl = this.gl, I = this.L[name], p = I.isT ? this.P.convTU : this.P.convU, U = this.U.bind(this, p);
    gl.useProgram(p);
    this.target(Y.tex, Y.W, Y.H);
    this.bind(1, X.tex); gl.uniform1i(U('X'), 1);
    if (!I.isT) {
      this.bind(2, Res ? Res.tex : X.tex); gl.uniform1i(U('Res'), 2);
      gl.uniform1i(U('stride'), I.stride); gl.uniform1i(U('act'), act ? 1 : 0); gl.uniform1i(U('useRes'), Res ? 1 : 0);
      this.dims(p, 'yd', Y);
    }
    this.dims(p, 'xd', X);
    gl.uniform1i(U('nIg'), I.nIg);
    gl.uniform1i(U('bIdx'), I.nIg * I.taps * 4);
    for (var og = 0; og < I.nOg; og++) {
      var cx = (og % Y.cols) * Y.w, cy = Math.floor(og / Y.cols) * Y.h;
      gl.bindBufferRange(gl.UNIFORM_BUFFER, 0, this.ubo, I.ubo[og] * 4, this.maxv * 16);
      gl.viewport(cx, cy, Y.w, Y.h);
      gl.uniform2i(U('cell'), cx, cy);
      if (!I.isT) gl.uniform1i(U('og'), og);
      this.draw();
    }
  };

  /** 속도 측정: 크기별로 신경망 1회(두 그림 특징 포함) 시간(ms). 각 모드 3회 중 최솟값 */
  Net.prototype.bench = function (srcA, srcB, sizes, modes) {
    var gl = this.gl, out = {}, keep = this.size ? this.size.slice() : null, keepMode = this.mode, px = new Float32Array(4), self = this;
    // GPU가 끝날 때까지 기다림: 결과(움직임, RGBA16F)를 float로 1픽셀 읽는다(형식이 맞아야 실제로 기다림)
    var sync = function () {
      gl.bindFramebuffer(gl.FRAMEBUFFER, self.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, self.out.flow, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, px);
      var err = gl.getError(); if (err) throw new Error('측정 동기화 실패 ' + err);
    };
    for (var m = 0; m < modes.length; m++) {
      if (modes[m] === 'ubo' && !this.uboOk) continue;
      this.mode = modes[m];
      for (var i = 0; i < sizes.length; i++) {
        this.setSize(sizes[i][0], sizes[i][1]);
        this.runAll(srcA, srcB, 0.5); sync();
        var best = 1e9;
        for (var r = 0; r < 3; r++) {
          var t0 = performance.now();
          this.runAll(srcA, srcB, 0.5); sync();
          best = Math.min(best, performance.now() - t0);
        }
        out[modes[m] + ' ' + sizes[i][0] + 'x' + sizes[i][1]] = Math.round(best);
      }
    }
    this.mode = keepMode;
    if (keep) this.setSize(keep[0], keep[1]);
    return out;
  };

  /** 합성곱 한 층을 계산량에 맞춰 여러 단계로 쪼갠다(한 단계가 한 화면 프레임을 넘지 않게) */
  // 쪼개기는 휴대폰 GPU에서 조각마다 큰 텍스처 전체를 다시 읽고 써서 역효과(build-25) -> 사실상 끔
  Net.prototype.STEP_MAC = 1e12;
  Net.prototype.convSteps = function (name, X, Y, act, Res) {
    var self = this, I = this.L[name], macs = Y.W * Y.H * I.nIg * (I.isT ? 4 : 9) * 16;
    var n = Math.max(1, Math.min(32, Math.ceil(macs / this.STEP_MAC))), out = [];
    for (var k = 0; k < n; k++) (function (k) { out.push(function () { self.conv(name, X, Y, act, Res, k, n); }); })(k);
    return out;
  };

  /** 그림 k(0/1)에 원본 텍스처를 넣는 단계들(축소, 특징 4층). kf()는 실행 시점의 칸 번호 */
  Net.prototype.loadSteps = function (kf, srcTex) {
    var self = this, out = [function () {
      var gl = self.gl, p = self.P.pre, k = kf();
      gl.useProgram(p);
      self.target(self.img[k].tex, self.size[0], self.size[1]);
      self.bind(0, srcTex); gl.uniform1i(self.U(p, 'S'), 0);
      gl.uniform2f(self.U(p, 'netSize'), self.size[0], self.size[1]);
      self.draw();
    }];
    var lazy = function (name, Xf, Yf, act) {
      // 칸 번호가 실행 시점에 정해지므로 텐서도 그때 고른다(쪼갠 수는 크기가 같아 미리 계산)
      var I = self.L[name], Y0 = Yf(0), macs = Y0.W * Y0.H * I.nIg * (I.isT ? 4 : 9) * 16;
      var n = Math.max(1, Math.min(32, Math.ceil(macs / self.STEP_MAC)));
      for (var q = 0; q < n; q++) (function (q) { out.push(function () { var k = kf(); self.conv(name, Xf(k), Yf(k), act, null, q, n); }); })(q);
    };
    lazy('/encode/cnn0', function (k) { return self.img[k]; }, function () { return self.e1; }, true);
    lazy('/encode/cnn1', function () { return self.e1; }, function () { return self.e2; }, true);
    lazy('/encode/cnn2', function () { return self.e2; }, function () { return self.e1; }, true);
    lazy('/encode/cnn3', function () { return self.e1; }, function (k) { return self.feat[k]; }, false);
    return out;
  };

  /**
   * 신경망 실행 작업. keyA/keyB = 그림을 구분하는 값(같은 그림이면 특징 계산을 다시 하지 않음)
   * 반환: { steps: [함수...], i: 0 } - 엔진이 steps[i++]() 를 나눠 실행
   */
  Net.prototype.job = function (srcA, keyA, srcB, keyB, t, dstFlow, dstMask) {
    var self = this, steps = [], st = { ka: 0, kb: 1, needA: true, needB: true };
    // 어느 칸에 어떤 그림을 둘지는 실행 시점에 정한다(앞 작업이 끝난 뒤의 상태 기준)
    function plan() {
      var ka = self.key[0] === keyA ? 0 : self.key[1] === keyA ? 1 : -1;
      var kb = self.key[0] === keyB ? 0 : self.key[1] === keyB ? 1 : -1;
      if (ka < 0) ka = kb === 0 ? 1 : 0;
      if (kb < 0 || kb === ka) kb = 1 - ka;
      st.ka = ka; st.kb = kb;
      st.needA = self.key[ka] !== keyA; st.needB = self.key[kb] !== keyB;
      self.key[ka] = keyA; self.key[kb] = keyB;
    }
    var la = this.loadSteps(function () { return st.ka; }, srcA), lb = this.loadSteps(function () { return st.kb; }, srcB), i;
    steps.push(function () { plan(); if (st.needA) la[0](); });
    for (i = 1; i < la.length; i++) (function (f) { steps.push(function () { if (st.needA) f(); }); })(la[i]);
    for (i = 0; i < lb.length; i++) (function (f) { steps.push(function () { if (st.needB) f(); }); })(lb[i]);
    var cur = { v: 0 };
    for (var b = 0; b < 4; b++) this.blockSteps(b, st, t, cur, steps, b === 3 ? dstFlow : null, b === 3 ? dstMask : null);
    return { steps: steps, i: 0, done: function () { return this.i >= this.steps.length; } };
  };

  Net.prototype.blockSteps = function (b, st, t, cur, steps, dstFlow, dstMask) {
    var self = this, B = this.blocks[b], first = b === 0 ? 1 : 0, pre = '/block' + b;
    steps.push(function () {
      var gl = self.gl, pa = self.P.asm, U = self.U.bind(self, pa), w = self.size[0], h = self.size[1];
      gl.useProgram(pa);
      self.target(B.x.tex, B.x.W, B.x.H);
      self.bind(0, self.img[st.ka].tex); gl.uniform1i(U('IA'), 0);
      self.bind(1, self.img[st.kb].tex); gl.uniform1i(U('IB'), 1);
      self.bind(2, self.feat[st.ka].tex); gl.uniform1i(U('FA'), 2);
      self.bind(3, self.feat[st.kb].tex); gl.uniform1i(U('FB'), 3);
      self.bind(4, self.flow[cur.v]); gl.uniform1i(U('FL'), 4);
      self.bind(5, self.mask[cur.v]); gl.uniform1i(U('MK'), 5);
      self.dims(pa, 'yd', B.x); gl.uniform1i(U('nOg'), 5);
      gl.uniform2i(U('netSize'), w, h); gl.uniform1i(U('s'), B.s); gl.uniform1i(U('first'), first); gl.uniform1f(U('t'), t);
      self.draw();
    });
    var add = function (arr) { for (var q = 0; q < arr.length; q++) steps.push(arr[q]); };
    add(this.convSteps(pre + '/conv0/conv0.0/conv0.0.0', B.x, B.h1, true));
    add(this.convSteps(pre + '/conv0/conv0.1/conv0.1.0', B.h1, B.r0, true));
    for (var i = 0; i < 8; i++) {
      var a = i % 2 === 0 ? B.r0 : B.r1, c = i % 2 === 0 ? B.r1 : B.r0;
      add(this.convSteps(pre + '/convblock/convblock.' + i + '/conv', a, c, true, a));
    }
    add(this.convSteps(pre + '/lastconv/lastconv.0', B.r0, B.ct, false));
    steps.push(function () {
      var gl = self.gl, pp = self.P.post, V = self.U.bind(self, pp), w = self.size[0], h = self.size[1], nxt = 1 - cur.v;
      gl.useProgram(pp);
      gl.bindFramebuffer(gl.FRAMEBUFFER, self.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dstFlow || self.flow[nxt], 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, dstMask || self.mask[nxt], 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
      gl.viewport(0, 0, w, h);
      self.bind(0, B.ct.tex); gl.uniform1i(V('CT'), 0); self.dims(pp, 'cd', B.ct);
      self.bind(1, self.flow[cur.v]); gl.uniform1i(V('FL'), 1);
      gl.uniform2i(V('netSize'), w, h); gl.uniform2i(V('lowSize'), B.lw, B.lh); gl.uniform1i(V('s'), B.s); gl.uniform1i(V('first'), first);
      self.draw();
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, null, 0);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (dstFlow) self.out = { flow: dstFlow, mask: dstMask };
      else { cur.v = nxt; self.out = { flow: self.flow[nxt], mask: self.mask[nxt] }; }
    });
  };

  /** 한 번에 끝까지 실행(시험용). srcA/srcB = 2D 텍스처 */
  Net.prototype.runAll = function (srcA, srcB, t, dstFlow, dstMask) {
    this.key = [null, null];
    var j = this.job(srcA, 'A', srcB, 'B', t, dstFlow, dstMask);
    while (!j.done()) j.steps[j.i++]();
    return this.out;
  };

  window.FBRife = {
    Net: Net,
    loadNet: function (gl, jsonText, buffer) { return new Net(gl, JSON.parse(jsonText), buffer instanceof Uint16Array ? buffer : new Uint16Array(buffer)); },
    /** 32의 배수 신경망 크기(가로 w 기준, 영상 비율 유지) */
    fitSize: function (w, vw, vh) { w = Math.max(64, Math.round(w / 32) * 32); return [w, Math.max(64, Math.round(w * vh / vw / 32) * 32)]; }
  };
})();
