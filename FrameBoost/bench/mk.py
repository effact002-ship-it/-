"""엔진 변형 생성기: python3 mk.py <이름> <패치1> <패치2> ...  -> var/<이름>.js"""
import sys
BASE='/home/claude/-/FrameBoost/app/src/main/assets/frameboost.js'
s=open(BASE).read()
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

name=sys.argv[1]
for p in sys.argv[2:]: globals()[p]()
open(f'var/{name}.js','w').write(s)
