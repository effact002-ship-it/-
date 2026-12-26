// PC 보기 자동 시험: node pctest.js <test.webm>
// 시험 영상 창(제목 FBTEST)을 띄우고, 보간 화면이 그 창을 캡처해 보간하는지 OSD를 찍어 본다.
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const http = require('http'), fs = require('fs'), path = require('path');
const VID = process.argv[2] || path.join(__dirname, 'test.webm');
process.env.PORT = process.env.PORT || '8766';
require('./server.js');
const vsrv = http.createServer((q, r) => {
  if (q.url.startsWith('/test.webm')) { r.writeHead(200, { 'Content-Type': 'video/webm' }); return fs.createReadStream(VID).pipe(r); }
  r.writeHead(200, { 'Content-Type': 'text/html' });
  r.end('<!doctype html><title>FBTEST</title><body style="margin:0;background:#000"><video id=v src="/test.webm" loop muted autoplay playsinline style="width:100vw;height:100vh"></video></body>');
}).listen(8767);
(async () => {
  const ctx = await pw.chromium.launchPersistentContext(path.join(__dirname, '.pcprof'), {
    headless: false, executablePath: process.env.FB_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    viewport: null,
    args: ['--auto-select-desktop-capture-source=FBTEST', '--auto-select-tab-capture-source-by-title=FBTEST',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
      '--autoplay-policy=no-user-gesture-required', '--window-size=1280,760']
  });
  const src = ctx.pages()[0] || await ctx.newPage();
  await src.goto('http://localhost:8767/');
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('CONSOLE', m.text()); });
  await p.goto('http://localhost:' + process.env.PORT + '/');
  await p.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 30000 });
  await p.click('#go');
  for (let i = 0; i < 5; i++) {
    await p.waitForTimeout(3000);
    console.log('--- ' + (i + 1) * 3 + 's  상태: ' + await p.evaluate(() => document.getElementById('st').textContent) + '\n' +
      await p.evaluate(() => { const d = [...document.querySelectorAll('div')].reverse().find(e => (e.textContent || '').indexOf('화면 갱신') >= 0); return d ? d.textContent : '(정보 없음)'; }));
  }
  await p.screenshot({ path: path.join(__dirname, 'pctest.png') });
  await ctx.close(); vsrv.close(); process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
