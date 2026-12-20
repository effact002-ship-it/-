// 시험대: 각 장면에서 연속된 두 그림 사이 중간 시점을 엔진으로 보간해 저장
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = __dirname, ENGINE = process.argv[2], PRESET = process.argv[3] || 'balanced', TAG = process.argv[4] || 'cur';
const scenes = (process.argv[5] || 'pan,walk,face,enter,door,effect').split(',');
const SC = process.env.FAST ? 'scenes_s' : 'scenes', RW = process.env.FAST ? 640 : 960, RH = process.env.FAST ? 360 : 540, PORT = 8766 + (+process.env.SLOT || 0) * 10;
const srv = http.createServer((q, r) => {
  const u = decodeURIComponent(q.url.split('?')[0]);
  const f = u === '/' ? null : (u === '/engine.js' ? ENGINE : path.join(ROOT, u));
  if (!f) { r.writeHead(200, {'Content-Type':'text/html'}); return r.end('<!doctype html><body></body>'); }
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200); fs.createReadStream(f).pipe(r);
}).listen(PORT);
(async () => {
  const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text()); });
  await p.goto(`http://localhost:${PORT}/`);
  await p.addScriptTag({ url: '/engine.js' });
  await p.evaluate(([w, h, pr]) => __FB._test.setup(w, h, pr), [RW, RH, PRESET]);
  for (const sc of scenes) {
    const draws = fs.readFileSync(path.join(ROOT, SC, sc, 'meta.txt'), 'utf8').trim().split(' ').map(Number);
    const plist = process.env.FAST ? fs.readFileSync(path.join(ROOT, SC, sc, 'pairs.txt'), 'utf8').trim().split('\n').map(l => l.split(' ').map(Number)) : draws.slice(0, -1).map((a, i) => [a, draws[i + 1]]);
    const outDir = path.join(ROOT, 'out', TAG, sc); fs.mkdirSync(outDir, { recursive: true });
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
    console.log(sc, 'done');
  }
  await b.close(); srv.close();
})();
