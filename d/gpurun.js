// GPU 시험대: node gpurun.js 이름1 이름2 ...   (var/<이름>.js 를 차례로 채점용 출력 생성)
// 이름이 'base' 이면 FB_ENGINE(기본: ../app/src/main/assets/frameboost.js)을 사용.
// 환경변수: FB_CHROME=크롬 실행 파일 경로, FB_SW=1 이면 SwiftShader(소프트웨어), FAST=1 이면 scenes_s/640x360.
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = __dirname;
const BASE = process.env.FB_ENGINE || path.join(ROOT, '..', 'app', 'src', 'main', 'assets', 'frameboost.js');
const PRESET = process.env.PRESET || 'balanced';
const names = process.argv.slice(2);
const scenes = (process.env.SCENES || 'pan,walk,face,enter,door,effect').split(',');
const SC = process.env.FAST ? 'scenes_s' : 'scenes', RW = process.env.FAST ? 640 : 960, RH = process.env.FAST ? 360 : 540;
let ENGINE = null;
// NN=<가중치 폴더> 이면 신경망 모드로 채점(rife_gl.js는 RIFE_JS 또는 엔진 옆 파일)
const NNDIR = process.env.NN || '', RIFE_JS = process.env.RIFE_JS || path.join(path.dirname(BASE), 'rife_gl.js');
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  const f = u === '/' ? null : u === '/engine.js' ? ENGINE : u === '/rife_gl.js' ? RIFE_JS : u.startsWith('/nn/') ? path.join(NNDIR, path.basename(u)) : path.join(ROOT, u);
  if (!f) { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><body></body>'); }
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200); fs.createReadStream(f).pipe(r);
}).listen(0);
(async () => {
  const PORT = srv.address().port;
  const args = process.env.FB_SW ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
  const opt = { args, headless: true };
  if (process.env.FB_CHROME) opt.executablePath = process.env.FB_CHROME;
  const b = await pw.chromium.launch(opt);
  for (const name of names) {
    ENGINE = name === 'base' ? BASE : path.join(ROOT, 'var', name + '.js');
    const p = await b.newPage();
    p.on('pageerror', e => console.log('PAGEERROR', e.message));
    p.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
    await p.goto(`http://localhost:${PORT}/`);
    if (NNDIR) await p.addScriptTag({ url: '/rife_gl.js' });
    await p.addScriptTag({ url: '/engine.js' });
    const gpu = await p.evaluate(([w, h, pr]) => {
      __FB._test.setup(w, h, pr);
      const g = document.createElement('canvas').getContext('webgl2'), e = g && g.getExtension('WEBGL_debug_renderer_info');
      return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?';
    }, [RW, RH, PRESET]);
    if (NNDIR) {
      const ok = await p.evaluate(async () => {
        const m = await (await fetch('/nn/rife416l.json')).text(), w = await (await fetch('/nn/rife416l.bin')).arrayBuffer();
        return __FB._test.nn(m, w);
      });
      if (!ok) console.log('신경망 모드 실패');
    }
    const t0 = Date.now();
    for (const sc of scenes) {
      const draws = fs.readFileSync(path.join(ROOT, SC, sc, 'meta.txt'), 'utf8').trim().split(' ').map(Number);
      const plist = process.env.FAST ? fs.readFileSync(path.join(ROOT, SC, sc, 'pairs.txt'), 'utf8').trim().split('\n').map(l => l.split(' ').map(Number)) : draws.slice(0, -1).map((a, i) => [a, draws[i + 1]]);
      const outDir = path.join(ROOT, 'out', process.env.OUTTAG || name, sc); fs.mkdirSync(outDir, { recursive: true });
      const info = [];
      for (const [A, B] of plist) {
        const step = B - A;
        const ks = [Math.round(step * 0.25), Math.round(step * 0.5), Math.round(step * 0.75)];
        const res = await p.evaluate(async ([sc, A, B, step, ks, SCN]) => {
          const load = src => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = no; im.src = src; });
          const pad = n => String(n).padStart(4, '0');
          const ia = await load(`/${SCN}/${sc}/truth_${pad(A)}.png`), ib = await load(`/${SCN}/${sc}/truth_${pad(B)}.png`);
          const info = __FB._test.pair(ia, ib);
          const imgs = ks.map(k => __FB._test.render(k / step));
          return { info, imgs };
        }, [sc, A, B, step, ks, SC]);
        ks.forEach((k, j) => fs.writeFileSync(path.join(outDir, `${A}_${A + k}.png`), Buffer.from(res.imgs[j].split(',')[1], 'base64')));
        info.push(`${A} ${B} ${res.info.gx.toFixed(2)} ${res.info.gy.toFixed(2)} ${res.info.resid.toFixed(1)} ${res.info.cut}`);
      }
      fs.writeFileSync(path.join(outDir, 'pairs.txt'), info.join('\n'));
    }
    console.log(`${name} done ${((Date.now() - t0) / 1000).toFixed(1)}s [${gpu}]`);
    await p.close();
  }
  await b.close(); srv.close();
})();
