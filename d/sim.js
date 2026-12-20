// 재생 시뮬레이터: node sim.js <이름> -> 신경망 제때 완료/늦음/칸 부족/출력 간격 측정
// 환경변수: REPEAT=n(신경망 n배 무겁게 = 느린 GPU), HZ60=1(화면 60Hz 흉내), DUR=초, QUALITY=고정 품질(auto/high/balanced/saver/min)
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const http = require('http'), fs = require('fs'), path = require('path');
const R = __dirname, NN = process.env.NN || 'C:\\Users\\1\\fbbench\\rife', NAME = process.argv[2] || 'sim';
const REPEAT = +(process.env.REPEAT || 1), HZ60 = !!process.env.HZ60, DUR = +(process.env.DUR || 16), Q = process.env.QUALITY || '';
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0];
  if (u === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><body style="margin:0;background:#000"><video id=v src="/anime.webm" loop muted playsinline style="width:100%;height:auto"></video></body>'); }
  const f = u.startsWith('/nn/') ? path.join(NN, path.basename(u)) : path.join(R, u);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': u.endsWith('.webm') ? 'video/webm' : 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
(async () => {
  const b = await pw.chromium.launch({ headless: true, executablePath: process.env.FB_CHROME, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  if (HZ60) await p.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window); let last = 0;
    window.requestAnimationFrame = cb => raf(function f(ts) { if (last && ts - last < 15.5) return raf(f); last = ts; cb(ts); });
  });
  await p.goto(`http://localhost:${srv.address().port}/`);
  await p.evaluate(async ([Q]) => {
    const meta = await (await fetch('/nn/rife416l.json')).text(), buf = new Uint8Array(await (await fetch('/nn/rife416l.bin')).arrayBuffer());
    const parts = []; const P = 1 << 20;
    for (let o = 0; o < buf.length; o += P) { let s = ''; const sub = buf.subarray(o, o + P); for (let i = 0; i < sub.length; i += 8192) s += String.fromCharCode.apply(null, sub.subarray(i, i + 8192)); parts.push(btoa(s)); }
    const prefs = Q ? { quality: Q } : {};
    window.FBAndroid = { nnMeta: () => meta, nnParts: () => parts.length, nnPart: i => parts[i], toast: m => console.log('TOAST ' + m),
      onMode() {}, getPref: k => prefs[k] || '', setPref: (k, v) => { prefs[k] = v; }, setRefresh() {} };
    await document.getElementById('v').play();
  }, [Q]);
  await p.addScriptTag({ path: path.join(R, 'rife_gl.js') });
  await p.addScriptTag({ path: path.join(R, 'frameboost.js') });
  await p.evaluate((REP) => { __FB.start(); const n = __FB._debug.net(); if (n) n.repeat = REP; }, REPEAT);
  await p.waitForTimeout(4000);
  await p.evaluate((REP) => { const n = __FB._debug.net(); if (n) n.repeat = REP; __FB._debug.stats(); }, REPEAT);
  const rows = [];
  for (let t = 0; t < DUR; t += 4) {
    await p.waitForTimeout(4000);
    rows.push(await p.evaluate((REP) => { const n = __FB._debug.net(); if (n) n.repeat = REP; return __FB._debug.stats(); }, REPEAT));
  }
  const sum = k => rows.reduce((a, r) => a + r[k], 0);
  const pairs = sum('pairs'), ok = sum('ok'), miss = sum('miss');
  console.log(`${NAME} | x${REPEAT}${HZ60 ? ' 60Hz' : ''} | 쌍 ${pairs} 제때 ${(100 * ok / Math.max(1, pairs)).toFixed(0)}% 늦음 ${miss} 칸부족 ${sum('noset')} 버림 ${sum('late')} | 간격 중앙 ${rows[rows.length - 1].gapMed.toFixed(1)} 95% ${Math.max(...rows.map(r => r.gap95)).toFixed(1)} 최대 ${Math.max(...rows.map(r => r.gapMax)).toFixed(0)}ms | ` +
    rows.map(r => `${r.level}/${r.nn}/${r.pairMs}ms/raf${r.raf}`).join(' '));
  await b.close(); srv.close();
})();
