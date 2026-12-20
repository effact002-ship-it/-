"""엔진 변형 생성기: python3 mk.py <이름> <패치1> <패치2> ...  -> var/<이름>.js"""
import sys, os
BASE=os.environ.get('FB_ENGINE') or os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','app','src','main','assets','frameboost.js')
s=open(BASE,encoding='utf-8').read()
def R(a,b):
    global s
    assert a in s, a[:80]
    s=s.replace(a,b)
BAD="    '  col = mix(col, t < 0.5 ? sa : sb, smoothstep(0.25, 0.6, texture(bad, uv).r));\\n' +\n"
CONF="    '  col = mix(col, t < 0.5 ? sa : sb, 1.0 - smoothstep(0.15, 0.5, max(cA, cB)));\\n' +\n"
def nofb():
    R(BAD,''); R(CONF,'')
def color():
    # 밝기 + 색차(YCbCr)로 움직임을 맞춘다
    R("    '  o = vec4(dot(c / 9.0, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);\\n' +",
      "    '  vec3 m = c / 9.0; float y = dot(m, vec3(0.299, 0.587, 0.114));\\n' +\n    '  o = vec4(y, 0.5 + 0.564 * (m.b - y), 0.5 + 0.713 * (m.r - y), 1.0);\\n' +")
    R("luma: newTex(levels, gl.R8, lumaW, lumaH, gl.LINEAR_MIPMAP_NEAREST),","luma: newTex(levels, gl.RGBA8, lumaW, lumaH, gl.LINEAR_MIPMAP_NEAREST),")
    R("    '    s += abs(textureLod(A, uv + off, lod).r - textureLod(B, uv + off + d, lod).r);\\n' +",
      "    '    vec3 q = abs(textureLod(A, uv + off, lod).rgb - textureLod(B, uv + off + d, lod).rgb);\\n' +\n    '    s += q.r + 0.8 * (q.g + q.b);\\n' +")
    R("    '  float c = textureLod(A, uv, lod).r, s = 0.0;\\n' +","    '  vec3 c = textureLod(A, uv, lod).rgb; float s = 0.0;\\n' +")
    R("    '    s += abs(textureLod(A, uv + vec2(float(i), float(j)) * texel * psz, lod).r - c);\\n' +",
      "    '    vec3 q = abs(textureLod(A, uv + vec2(float(i), float(j)) * texel * psz, lod).rgb - c); s += q.r + 0.8 * (q.g + q.b);\\n' +")
    R("    '  float gc = textureLod(guide, uv, 0.0).r;\\n' +","    '  vec3 gc = textureLod(guide, uv, 0.0).rgb;\\n' +")
    R("    '    float g = textureLod(guide, q, 0.0).r;\\n' +","    '    vec3 g = textureLod(guide, q, 0.0).rgb;\\n' +")
    R("exp(-abs(g - gc) * 25.0);\\n' +","exp(-dot(abs(g - gc), vec3(1.0, 0.8, 0.8)) * 25.0);\\n' +")
def wide():
    R("    { lod: 2, radius: 2, prad: 1, psz: 1.0 },","    { lod: 2, radius: 3, prad: 1, psz: 1.0 },")
    R("    { lod: 1, radius: 2, prad: 1, psz: 1.5 },","    { lod: 1, radius: 3, prad: 1, psz: 1.5 },")
def fine2():
    R("    { lod: 0, radius: 1, prad: 1, psz: 1.5 }","    { lod: 0, radius: 2, prad: 1, psz: 1.0 }")
def lam0():
    R("gl.uniform1f(U(p, 'lambda'), 0.002);","gl.uniform1f(U(p, 'lambda'), 0.0005);")
def lam1():
    R("gl.uniform1f(U(p, 'lambda'), 0.002);","gl.uniform1f(U(p, 'lambda'), 0.006);")

def up():
    """움직임 값을 절반 해상도로 '경계 맞춤 확대': 원본 색이 비슷한 이웃의 값만 가져온다."""
    R("  // 움직임 값 중간값 필터(3x3)", r"""  var FS_UP = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D flow; uniform sampler2D img; uniform sampler2D feat; uniform vec2 fsize;\n' +
    'in vec2 uv; out vec4 o;\n' +
    'void main(){\n' +
    '  vec3 c = texture(img, uv).rgb; float y = dot(c, vec3(0.299, 0.587, 0.114));\n' +
    '  vec3 f0 = vec3(y, 0.5 + 0.564 * (c.b - y), 0.5 + 0.713 * (c.r - y));\n' +
    '  vec2 g = uv * fsize - 0.5; vec2 b = floor(g); vec2 fr = g - b;\n' +
    '  vec2 acc = vec2(0.0); float ws = 0.0;\n' +
    '  for (int j = -1; j <= 2; j++) for (int i = -1; i <= 2; i++) {\n' +
    '    vec2 q = (b + vec2(float(i), float(j)) + 0.5) / fsize;\n' +
    '    vec4 fl = texture(flow, q);\n' +
    '    vec3 fq = textureLod(feat, q, 0.0).rgb;\n' +
    '    vec2 dd = vec2(float(i), float(j)) - fr;\n' +
    '    float w = exp(-dot(dd, dd) * 0.8) * exp(-dot(abs(fq - f0), vec3(1.0, 0.8, 0.8)) * 30.0) + 1e-5;\n' +
    '    acc += fl.rg * w; ws += w;\n' +
    '  }\n' +
    '  o = vec4(acc / ws, 0.0, 1.0);\n' +
    '}\n';

  // 움직임 값 중간값 필터(3x3)""")
    R("    P.median = prog(FS_MEDIAN);","    P.median = prog(FS_MEDIAN);\n    P.up = prog(FS_UP);")
    R("""      var bd = newTex(1, gl.R8, lumaW, lumaH, gl.LINEAR);""","""      var bd = newTex(1, gl.R8, lumaW, lumaH, gl.LINEAR);
      var abU = newTex(1, gl.RGBA16F, maskW, maskH, gl.LINEAR), baU = newTex(1, gl.RGBA16F, maskW, maskH, gl.LINEAR);""")
    R("""        bad: bd, badFbo: newFbo(bd) });""","""        bad: bd, badFbo: newFbo(bd), abU: abU, abUFbo: newFbo(abU), baU: baU, baUFbo: newFbo(baU) });""")
    R("""      gl.deleteTexture(st.bad); gl.deleteFramebuffer(st.badFbo);""","""      gl.deleteTexture(st.bad); gl.deleteFramebuffer(st.badFbo);
      gl.deleteTexture(st.abU); gl.deleteFramebuffer(st.abUFbo); gl.deleteTexture(st.baU); gl.deleteFramebuffer(st.baUFbo);""")
    R("""  function computeBad(a, b, st) {""","""  function computeUp(a, b, st) {
    var pr = [[st.ab, st.abUFbo, a], [st.ba, st.baUFbo, b]];
    gl.useProgram(P.up);
    gl.uniform1i(U(P.up, 'flow'), 0);
    gl.uniform1i(U(P.up, 'img'), 1);
    gl.uniform1i(U(P.up, 'feat'), 2);
    gl.uniform2f(U(P.up, 'fsize'), lumaW, lumaH);
    for (var k = 0; k < 2; k++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, pr[k][1]);
      gl.viewport(0, 0, maskW, maskH);
      bind(0, pr[k][0]); bind(1, slots[pr[k][2]].tex); bind(2, slots[pr[k][2]].luma);
      draw();
    }
  }

  function computeBad(a, b, st) {""")
    s_calls = """      computeBad(a, b, sets[set]);"""
    R(s_calls, s_calls + "\n      computeUp(a, b, sets[set]);")
    R("""      computeBad(0, 1, sets[0]);""","""      computeBad(0, 1, sets[0]);
      computeUp(0, 1, sets[0]);""")
    R("""    bind(0, slots[p.a].tex); bind(1, slots[p.b].tex); bind(2, st.ab); bind(3, st.ba); bind(4, st.mask); bind(5, st.bad);""",
      """    bind(0, slots[p.a].tex); bind(1, slots[p.b].tex); bind(2, st.abU); bind(3, st.baU); bind(4, st.mask); bind(5, st.bad);""")


def upsoft():
    R("vec3(1.0, 0.8, 0.8)) * 30.0) + 1e-5;", "vec3(1.0, 0.8, 0.8)) * 10.0) + 1e-5;")
def upsharp():
    R("exp(-dot(dd, dd) * 0.8)", "exp(-dot(dd, dd) * 1.5)")
def occ():
    """가려짐 판정 가중치를 더 날카롭게"""
    R("    '  float cA = exp(-eA * eA * 0.02), cB = exp(-eB * eB * 0.02);\\n' +", "    '  float cA = exp(-eA * eA * 0.08), cB = exp(-eB * eB * 0.08);\\n' +")

def mildfb():
    """극단적인 실패에서만 원본 그림으로"""
    R(BAD, "    '  col = mix(col, t < 0.5 ? sa : sb, smoothstep(0.6, 0.9, texture(bad, uv).r));\\n' +\n")
    R("    '  return max(smoothstep(0.06, 0.18, 0.5 * (e1 + e2)), smoothstep(3.0, 10.0, c));\\n' +",
      "    '  return max(smoothstep(0.2, 0.4, 0.5 * (e1 + e2)), smoothstep(12.0, 30.0, c));\\n' +")
    R(CONF, '')

def iter3():
    """중간 시점 역추적을 3번 반복(움직임이 큰 곳에서 위치 정확도 향상)"""
    R("    '  f = texture(fab, uv - t * f).rg;\\n' +", "    '  f = texture(fab, uv - t * f).rg; f = texture(fab, uv - t * f).rg; f = texture(fab, uv - t * f).rg;\\n' +")
    R("    '  g = texture(fba, uv - (1.0 - t) * g).rg;\\n' +", "    '  g = texture(fba, uv - (1.0 - t) * g).rg; g = texture(fba, uv - (1.0 - t) * g).rg; g = texture(fba, uv - (1.0 - t) * g).rg;\\n' +")

def _wide(lv, r, st):
    """지정 단계에서 넓은 성긴 탐색(빠르고 가는 물체용)"""
    R("    'uniform int usePrev; uniform float lambda; uniform vec2 gbase;\\n' +",
      "    'uniform int usePrev; uniform float lambda; uniform vec2 gbase; uniform int wideR; uniform float wideS;\\n' +")
    R("    '  float c0 = cost(bd);\\n' +",
      "    '  for (int y = -wideR; y <= wideR; y++) for (int x = -wideR; x <= wideR; x++) {\\n' +\n"
      "    '    vec2 d = vec2(float(x), float(y)) * texel * wideS; float c = cost(d) + penalty(d, p) * 0.5;\\n' +\n"
      "    '    if (c < best) { best = c; bd = d; }\\n' +\n"
      "    '  }\\n' +\n"
      "    '  if (wideR > 0) { vec2 c2 = bd; search(c2, p, best, bd); }\\n' +\n"
      "    '  float c0 = cost(bd);\\n' +")
    R("      gl.uniform1i(U(p, 'usePrev'), i > 0 ? 1 : 0);",
      "      gl.uniform1i(U(p, 'usePrev'), i > 0 ? 1 : 0);\n      gl.uniform1i(U(p, 'wideR'), i === %d ? %d : 0); gl.uniform1f(U(p, 'wideS'), %s);" % (lv, r, st))
def w1(): _wide(1, 10, '2.0')
def w1b(): _wide(1, 14, '2.0')
def w2(): _wide(2, 8, '1.0')
def w1c(): _wide(1, 8, '3.0')

KP=8
def proj():
    """움직임 앞으로 투영: 각 점을 중간 시점 위치로 뿌려(splat) 그 시점의 움직임 지도를 만든다(시점 8개).
    빠르고 가는 물체가 중간 위치에서 배경 움직임(0)으로 잘못 읽히는 문제 해결."""
    R("  var FS_BLIT = '#version 300 es\\n' +", """  var VS_SPLAT = '#version 300 es\\n' +
    'precision highp float;\\n' +
    'uniform highp sampler2D flow; uniform ivec2 fsize; uniform float tt; uniform float sgn; uniform vec2 gflow; uniform vec2 cap; uniform float psize;\\n' +
    'out vec2 fv;\\n' +
    'void main(){\\n' +
    '  ivec2 q = ivec2(gl_VertexID % fsize.x, gl_VertexID / fsize.x);\\n' +
    '  vec2 f = texelFetch(flow, q, 0).rg;\\n' +
    '  vec2 p = (vec2(q) + 0.5) / vec2(fsize) + tt * f;\\n' +
    '  fv = sgn * f;\\n' +
    '  float rel = length((fv - gflow) * cap);\\n' +
    '  gl_Position = vec4(p * 2.0 - 1.0, 0.999 - 1.998 * clamp(rel / 300.0, 0.0, 1.0), 1.0);\\n' +
    '  gl_PointSize = psize;\\n' +
    '}\\n';
  var FS_SPLAT = '#version 300 es\\n' +
    'precision highp float;\\n' +
    'in vec2 fv; out vec4 o;\\n' +
    'void main(){ o = vec4(fv, 0.0, 1.0); }\\n';

  var FS_BLIT = '#version 300 es\\n' +""")
    R("""  function prog(fs) {
    var p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));""", """  function prog(fs, vs) {
    var p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs || VS));""")
    R("    P.blit = prog(FS_BLIT);", "    P.blit = prog(FS_BLIT);\n    P.splat = prog(FS_SPLAT, VS_SPLAT);")
    # 자원
    R("""      gl.deleteTexture(st.bad); gl.deleteFramebuffer(st.badFbo);
    }""", """      gl.deleteTexture(st.bad); gl.deleteFramebuffer(st.badFbo);
      gl.deleteTexture(st.proj); for (var k = 0; k < st.projFbo.length; k++) gl.deleteFramebuffer(st.projFbo[k]);
    }
    gl.deleteRenderbuffer(projDepth);""")
    R("""    medTex = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);""", """    projDepth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, projDepth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, lumaW, lumaH);
    medTex = newTex(1, gl.RGBA16F, lumaW, lumaH, gl.LINEAR);""")
    R("""      sets.push({ ab: ab, abFbo: newFbo(ab), ba: ba, baFbo: newFbo(ba), mask: mk, maskFbo: newFbo(mk),
        bad: bd, badFbo: newFbo(bd) });""", """      var pj = gl.createTexture();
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
        bad: bd, badFbo: newFbo(bd), proj: pj, projFbo: pf });""")
    R("  var lvTex = [], lvFbo = [], lvW = [], lvH = [], medTex = null, medFbo = null;",
      "  var lvTex = [], lvFbo = [], lvW = [], lvH = [], medTex = null, medFbo = null, projDepth = null;\n  var NPROJ = %d;" % KP)
    R("""  function computeBad(a, b, st) {""", """  // 움직임 앞으로 투영(시점 NPROJ개). 겹치면 화면 전체 이동과 더 다르게 움직이는 쪽(앞에 있는 물체)이 이긴다.
  function computeProj(st, gs) {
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

  function computeBad(a, b, st) {""")
    R("      computeBad(a, b, sets[set]);", "      computeBad(a, b, sets[set]);\n      computeProj(sets[set], gs);")
    R("      computeBad(0, 1, sets[0]);", "      computeBad(0, 1, sets[0]);\n      computeProj(sets[0], gs);")
    # 합성
    R("    'uniform sampler2D bad;\\n' +", "    'uniform sampler2D bad; uniform mediump sampler2DArray proj; uniform float layer;\\n' +")
    R("""    '  vec2 f = texture(fab, uv).rg;\\n' +
    '  f = texture(fab, uv - t * f).rg;\\n' +
    '  vec2 pA = uv - t * f;\\n' +
    '  vec2 g = texture(fba, uv).rg;\\n' +
    '  g = texture(fba, uv - (1.0 - t) * g).rg;\\n' +
    '  vec2 pB = uv - (1.0 - t) * g;\\n' +""", """    '  vec2 f = texture(fab, uv).rg;\\n' +
    '  f = texture(fab, uv - t * f).rg;\\n' +
    '  vec2 g = texture(fba, uv).rg;\\n' +
    '  g = texture(fba, uv - (1.0 - t) * g).rg;\\n' +
    '  vec4 pr = texture(proj, vec3(uv, layer));\\n' +
    '  if (pr.a > PRA) {\\n' +
    '    vec2 ft = pr.rg / pr.a;\\n' +
    '    vec2 f2 = texture(fab, uv - t * ft).rg, g2 = texture(fba, uv + (1.0 - t) * ft).rg;\\n' +
    '    f = length((f2 - ft) * px) < PRT ? f2 : ft;\\n' +
    '    g = length((g2 + ft) * px) < PRT ? g2 : -ft;\\n' +
    '  }\\n' +
    '  vec2 pA = uv - t * f;\\n' +
    '  vec2 pB = uv - (1.0 - t) * g;\\n' +""")
    R("    gl.uniform1i(U(P.interp, 'bad'), 5);", """    gl.uniform1i(U(P.interp, 'bad'), 5);
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D_ARRAY, st.proj);
    gl.uniform1i(U(P.interp, 'proj'), 6);
    gl.uniform1f(U(P.interp, 'layer'), Math.min(NPROJ - 1, Math.floor(Math.max(0, Math.min(1, t)) * NPROJ)));""")
    R("  var NSLOT = 12, NSET = 6;", "  var NSLOT = 12, NSET = 6, PSIZE = 2.0;")
    global s
    s = s.replace('PRA', '0.25').replace('PRT', '4.0')
def pra5():
    global s; s = s.replace("pr.a > 0.25", "pr.a > 0.5")
def prt2():
    global s; s = s.replace("< 4.0 ?", "< 2.0 ?")
def prt8():
    global s; s = s.replace("< 4.0 ?", "< 8.0 ?")
def ps3():
    R("PSIZE = 2.0;", "PSIZE = 3.0;")
def ps1():
    R("PSIZE = 2.0;", "PSIZE = 1.5;")
def k16():
    R("  var NPROJ = 8;", "  var NPROJ = 16;")
def pronly():
    """투영 값만 사용(역추적 보정 없음)"""
    global s; s = s.replace("< 4.0 ?", "< -1.0 ?")

def nobad():
    R("    '  col = mix(col, t < 0.5 ? sa : sb, smoothstep(0.6, 0.9, texture(bad, uv).r));\\n' +\n", "")
def noline():
    R("    '  col = mix(col, wA >= wB ? a : b, m.g * smoothstep(0.08, 0.25, maxc(abs(a - b))));\\n' +\n", "")
def nostat():
    R("    '  col = mix(col, mix(sa, sb, t), m.r);\\n' +\n", "")

import glob
for _f in sorted(glob.glob(os.path.join(os.path.dirname(os.path.abspath(__file__)),'patches','*.py'))):
    exec(open(_f,encoding='utf-8').read())

name=sys.argv[1]
for p in sys.argv[2:]: globals()[p]()
os.makedirs(os.path.join(os.path.dirname(os.path.abspath(__file__)),'var'),exist_ok=True)
open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'var',name+'.js'),'w',encoding='utf-8').write(s)
