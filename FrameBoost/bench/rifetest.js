// WebGL RIFE 검증: node rifetest.js <rife폴더(rife416l.json/bin, ref_*.bin)> [반복수]
// 원본 모델(ONNX) 정답과 움직임/섞는 비율 오차, 실행 시간을 출력
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const http = require('http'), fs = require('fs'), path = require('path');
const DIR = process.argv[2], REP = +(process.argv[3] || 10);
const JS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets', 'rife_gl.js');
const JSP = process.env.RIFE_JS || JS;
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0];
  if (u === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><body><canvas id=c width=8 height=8></canvas></body>'); }
  const f = u === '/rife_gl.js' ? JSP : path.join(DIR, path.basename(u));
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200); fs.createReadStream(f).pipe(r);
}).listen(0);
(async () => {
  const opt = { headless: true, args: process.env.FB_SW ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] };
  if (process.env.FB_CHROME) opt.executablePath = process.env.FB_CHROME;
  const b = await pw.chromium.launch(opt);
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => console.log('CONSOLE', m.text()));
  await p.goto(`http://localhost:${srv.address().port}/`);
  await p.addScriptTag({ url: '/rife_gl.js' });
  const res = await p.evaluate(async ([REP, MODE]) => {
    const W = 960, H = 544;
    const gl = document.getElementById('c').getContext('webgl2');
    gl.getExtension('EXT_color_buffer_float');
    const get = async (u, t) => { const r = await fetch(u); return t ? r.text() : r.arrayBuffer(); };
    const net = FBRife.loadNet(gl, await get('/rife416l.json', 1), await get('/rife416l.bin'));
    net.setSize(W, H);
    if (MODE) net.mode = MODE;
    const mkTex = (f32) => {
      const px = new Uint8Array(W * H * 4);
      for (let i = 0; i < W * H; i++) for (let c = 0; c < 3; c++) px[i * 4 + c] = Math.round(f32[c * W * H + i] * 255);
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    const ta = mkTex(new Float32Array(await get('/ref_a.bin'))), tb = mkTex(new Float32Array(await get('/ref_b.bin')));
    const read = (tex) => {
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const o = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, o); gl.deleteFramebuffer(fb); return o;
    };
    const sync = () => { const o = new Float32Array(4); const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, net.out.flow, 0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, o); gl.deleteFramebuffer(fb); };
    net.runAll(ta, tb, 0.5); sync();
    const times = [];
    for (let i = 0; i < REP; i++) { const t0 = performance.now(); net.runAll(ta, tb, 0.5); sync(); times.push(performance.now() - t0); }
    const fl = read(net.out.flow), mk = read(net.out.mask);
    const rf = new Float32Array(await get('/ref_flow.bin')), rm = new Float32Array(await get('/ref_mask.bin'));
    let ef = 0, efm = 0, em = 0, n = W * H;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < 4; c++) { const d = Math.abs(fl[i * 4 + c] - rf[c * n + i]); ef += d; if (d > efm) efm = d; }
      em += Math.abs(1 / (1 + Math.exp(-mk[i * 4])) - rm[i]);
    }
    times.sort((a, b) => a - b);
    const R = gl.getExtension('WEBGL_debug_renderer_info');
    return { flowMeanErr: ef / (n * 4), flowMaxErr: efm, maskMeanErr: em / n, ms: times[times.length >> 1], gpu: R ? gl.getParameter(R.UNMASKED_RENDERER_WEBGL) : '?',
      sample: [fl[0], fl[1], rf[0], rf[n]], mode: net.mode, uboOk: !!net.uboOk, uboErr: net.uboErr || '' };
  }, [REP, process.env.MODE || '']);
  console.log(JSON.stringify(res));
  await b.close(); srv.close();
})();
