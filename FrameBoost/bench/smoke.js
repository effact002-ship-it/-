// 실제 재생 경로 시험: node smoke.js -> 6초 재생 후 화면 정보(OSD) 출력
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const http = require('http'), fs = require('fs'), path = require('path');
const R = __dirname, NN = process.env.NN || 'C:\\Users\\1\\fbbench\\rife';
const srv = http.createServer((q, r) => {
  const u = q.url.split('?')[0];
  if (u === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><body style="margin:0"><video id=v src="/test.webm" loop muted playsinline style="width:960px;height:540px"></video></body>'); }
  const f = u.startsWith('/nn/') ? path.join(NN, path.basename(u)) : path.join(R, u);
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': u.endsWith('.webm') ? 'video/webm' : 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(0);
(async () => {
  const b = await pw.chromium.launch({ headless: true, executablePath: process.env.FB_CHROME, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('CONSOLE', m.text()); });
  await p.goto(`http://localhost:${srv.address().port}/`);
  await p.evaluate(async () => {
    const meta = await (await fetch('/nn/rife416l.json')).text(), buf = new Uint8Array(await (await fetch('/nn/rife416l.bin')).arrayBuffer());
    const parts = []; const P = 1 << 20;
    for (let o = 0; o < buf.length; o += P) { let s = ''; const sub = buf.subarray(o, o + P); for (let i = 0; i < sub.length; i += 8192) s += String.fromCharCode.apply(null, sub.subarray(i, i + 8192)); parts.push(btoa(s)); }
    const prefs = {};
    window.FBAndroid = { nnMeta: () => meta, nnParts: () => parts.length, nnPart: i => parts[i], toast: m => console.warn('TOAST ' + m),
      onMode() {}, getPref: k => prefs[k] || '', setPref: (k, v) => { prefs[k] = v; }, setRefresh() {} };
    await document.getElementById('v').play();
  });
  await p.addScriptTag({ path: path.join(R, 'rife_gl.js') });
  await p.addScriptTag({ path: path.join(R, 'frameboost.js') });
  await p.evaluate(() => __FB.start());
  for (let i = 0; i < 4; i++) {
    await p.waitForTimeout(2000);
    console.log('--- ' + (i + 1) * 2 + 's\n' + await p.evaluate(() => { const d = [...document.querySelectorAll('div')].find(e => (e.textContent || '').indexOf('원본') >= 0); return d ? d.textContent : '(정보 없음)'; }));
  }
  await p.screenshot({ path: path.join(R, 'smoke.png') });
  await b.close(); srv.close();
})();
