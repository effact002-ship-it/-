// WebGL RIFE로 시험대 채점용 출력 만들기: node riferun.js <rife폴더> <태그> [신경망가로=960] [신경망세로=544]
// 그림 쌍마다 t=0.5에서 신경망 1회 -> 시점 t는 움직임 비례(F0*2t, F1*2(1-t))로 합성
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const http = require('http'), fs = require('fs'), path = require('path');
const DIR = process.argv[2], TAG = process.argv[3], NW = +(process.argv[4] || 960), NH = +(process.argv[5] || 544);
const SCD = process.env.SC || 'scenes', OW = +(process.env.OW || 960), OH = +(process.env.OH || 540);
const ANCH = (process.env.ANCH || '').split(',').filter(Boolean).map(Number), ALLK = !!process.env.ALLK;
const KS = (process.env.KS || '').split(',').filter(Boolean).map(Number);
const ROOT = __dirname, JSP = process.env.RIFE_JS || path.join(ROOT, 'rife_gl.js');
const scenes = (process.env.SCENES || 'pan,walk,face,enter,door,effect').split(',');
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><body><canvas id=c width=' + OW + ' height=' + OH + '></canvas></body>'); }
  let f = u === '/rife_gl.js' ? JSP : u.startsWith('/w/') ? path.join(DIR, path.basename(u)) : path.join(ROOT, u);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200); fs.createReadStream(f).pipe(r);
}).listen(0);
(async () => {
  const opt = { headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] };
  if (process.env.FB_CHROME) opt.executablePath = process.env.FB_CHROME;
  const b = await pw.chromium.launch(opt);
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
  await p.goto(`http://localhost:${srv.address().port}/`);
  await p.addScriptTag({ url: '/rife_gl.js' });
  await p.evaluate(async ([NW, NH]) => {
    const gl = document.getElementById('c').getContext('webgl2', { preserveDrawingBuffer: true });
    gl.getExtension('EXT_color_buffer_float');
    const get = async (u, t) => { const r = await fetch(u); return t ? r.text() : r.arrayBuffer(); };
    const net = FBRife.loadNet(gl, await get('/w/rife416l.json', 1), await get('/w/rife416l.bin'));
    net.setSize(NW, NH);
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }'));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float;
uniform sampler2D A; uniform sampler2D B; uniform sampler2D FL; uniform sampler2D MK; uniform float t; uniform vec2 outSize; uniform vec2 netSize; uniform float MKS; uniform float STILL; uniform float SNAP; uniform float SUBP; uniform float sa; uniform float sb; uniform float pure;
out vec4 o;
void main(){
  vec2 uv = vec2(gl_FragCoord.x, outSize.y - gl_FragCoord.y) / outSize;
  vec4 f = texture(FL, uv); float m = 1.0 / (1.0 + exp(-MKS * texture(MK, uv).r));
  vec2 F0 = f.xy / netSize, F1 = f.zw / netSize;
  vec3 a = texture(A, uv + sa * F0).rgb, b = texture(B, uv + sb * F1).rgb;
  float wa = pure > 0.5 ? m : (1.0 - t) * m, wb = pure > 0.5 ? 1.0 - m : t * (1.0 - m);
  vec3 c = (a * wa + b * wb) / max(wa + wb, 1e-6);
  float dif = max(max(abs(a.r - b.r), abs(a.g - b.g)), abs(a.b - b.b));
  float unsure = 1.0 - abs(2.0 * m - 1.0);
  float k = min(SNAP, 1.0) * smoothstep(SNAP > 1.5 ? 0.06 : 0.12, SNAP > 1.5 ? 0.18 : 0.3, dif) * smoothstep(SNAP > 1.5 ? 0.2 : 0.35, SNAP > 1.5 ? 0.6 : 0.75, unsure);
  c = mix(c, t < 0.5 ? a : b, k);
  if (SUBP > 0.0 && uv.y > 1.0 - SUBP) {
    vec2 px = 1.0 / vec2(textureSize(A, 0));
    float wN = 0.0, dN = 0.0;
    for (int i = 0; i < 12; i++) {
      float an = float(i) * 0.5236; vec2 q = uv + vec2(cos(an), sin(an)) * px * (i < 6 ? 2.5 : 5.0);
      vec3 qa = texture(A, q).rgb, qb = texture(B, q).rgb;
      float st = step(max(max(abs(qa.r - qb.r), abs(qa.g - qb.g)), abs(qa.b - qb.b)), 0.05);
      wN += st * step(0.8, min(min(qa.r, qa.g), qa.b)); dN += st * step(max(max(qa.r, qa.g), qa.b), 0.3);
    }
    vec3 p0 = texture(A, uv).rgb, p1 = texture(B, uv).rgb;
    float ps = 1.0 - smoothstep(0.03, 0.08, max(max(abs(p0.r - p1.r), abs(p0.g - p1.g)), abs(p0.b - p1.b)));
    float txt = ps * step(1.0, wN) * step(1.0, dN);
    c = mix(c, mix(p0, p1, t), txt);
  }
  float mv = max(length(f.xy), length(f.zw));
  float s = 1.0 - smoothstep(STILL * 0.5, STILL, mv);
  if (s > 0.0) { vec3 a0 = texture(A, uv).rgb, b0 = texture(B, uv).rgb; c = mix(c, mix(a0, b0, t), s); }
  o = vec4(c, 1.0);
}`));
    gl.linkProgram(pr);
    window.__pr = pr; window.__net = net; window.__gl = gl;
  }, [NW, NH]);
  const times = [];
  for (const sc of scenes) {
    const draws = fs.readFileSync(path.join(ROOT, SCD, sc, 'meta.txt'), 'utf8').trim().split(' ').map(Number);
    const od = path.join(ROOT, 'out', TAG, sc); fs.mkdirSync(od, { recursive: true });
    for (let i = 0; i + 1 < draws.length; i++) {
      const A = draws[i], B = draws[i + 1], step = B - A, ks = KS.length ? [...new Set(KS.map(f => Math.min(step - 1, Math.max(1, Math.round(step * f)))))] : ALLK ? Array.from({ length: step - 1 }, (_, j) => j + 1) : [Math.round(step * 0.25), Math.round(step * 0.5), Math.round(step * 0.75)];
      const r = await p.evaluate(async ([sc, A, B, step, ks, PERT, ANCH, OW, OH, SCD, MKS, STILL, SNAP, SUBP]) => {
        const gl = __gl, net = __net, pr = __pr;
        const load = s => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = s; });
        const pad = n => String(n).padStart(4, '0');
        const mk = im => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, im);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); return t; };
        const ta = mk(await load(`/${SCD}/${sc}/truth_${pad(A)}.png`)), tb = mk(await load(`/${SCD}/${sc}/truth_${pad(B)}.png`));
        const t0 = performance.now();
        const out = net.runAll(ta, tb, 0.5);
        const px = new Float32Array(4); const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, out.flow, 0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, px); gl.deleteFramebuffer(fb);
        const ms = performance.now() - t0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, OW, OH); gl.useProgram(pr);
        const bind = (u, tex, name) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(gl.getUniformLocation(pr, name), u); };
        bind(0, ta, 'A'); bind(1, tb, 'B'); bind(2, out.flow, 'FL'); bind(3, out.mask, 'MK');
        gl.uniform2f(gl.getUniformLocation(pr, 'outSize'), OW, OH); gl.uniform2f(gl.getUniformLocation(pr, 'netSize'), net.size[0], net.size[1]);
        const imgs = [];
        const U = n => gl.getUniformLocation(pr, n);
        // 모드: 기본(0.5 한 번, 비례), PERT(시점마다 신경망), ANCH(정해 둔 시점들에서만 신경망, 가까운 것을 비례로)
        let lastT = 0.5;
        for (const k of ks) {
          const t = k / step; let tk = 0.5, pure = 0;
          if (PERT) { tk = t; pure = 1; } else if (ANCH.length) { tk = ANCH.reduce((x, y) => Math.abs(y - t) < Math.abs(x - t) ? y : x); pure = 1; }
          if (tk !== lastT) { net.runAll(ta, tb, tk); lastT = tk; }
          gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, OW, OH); gl.useProgram(pr);
          bind(0, ta, 'A'); bind(1, tb, 'B'); bind(2, out.flow, 'FL'); bind(3, out.mask, 'MK');
          gl.uniform1f(U('sa'), pure ? t / tk : 2 * t); gl.uniform1f(U('sb'), pure ? (1 - t) / (1 - tk) : 2 * (1 - t)); gl.uniform1f(U('pure'), pure);
          gl.uniform1f(U('MKS'), MKS); gl.uniform1f(U('STILL'), STILL); gl.uniform1f(U('SNAP'), SNAP); gl.uniform1f(U('SUBP'), SUBP); gl.uniform1f(U('t'), t); gl.drawArrays(gl.TRIANGLES, 0, 3); imgs.push(gl.canvas.toDataURL('image/png'));
        }
        gl.deleteTexture(ta); gl.deleteTexture(tb);
        return { imgs, ms };
      }, [sc, A, B, step, ks, !!process.env.PERT, ANCH, OW, OH, SCD, +(process.env.MKS || 1), +(process.env.STILL || 0), +(process.env.SNAP || 0), +(process.env.SUBP || 0)]);
      times.push(r.ms);
      ks.forEach((k, j) => fs.writeFileSync(path.join(od, `${A}_${A + k}.png`), Buffer.from(r.imgs[j].split(',')[1], 'base64')));
    }
  }
  times.sort((a, b) => a - b);
  console.log(`${TAG} done, 신경망 ${times[times.length >> 1].toFixed(1)}ms (${NW}x${NH})`);
  await b.close(); srv.close();
})();
