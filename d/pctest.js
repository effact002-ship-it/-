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
try { fs.unlinkSync(path.join(__dirname, 'osd.txt')); } catch (e) {}
(async () => {
  const ctx = await pw.chromium.launchPersistentContext(path.join(__dirname, '.pcprof'), {
    headless: false, executablePath: process.env.FB_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    viewport: null,
    args: ['--auto-select-desktop-capture-source=FBTEST', '--auto-select-tab-capture-source-by-title=FBTEST',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
      '--autoplay-policy=no-user-gesture-required', '--window-size=1280,760']
  });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', e => console.log('PAGEERROR', e.message));
  p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && m.text().indexOf('performance warning') < 0) console.log('CONSOLE', m.text()); });
  await p.goto('http://localhost:' + process.env.PORT + '/');
  // 시험 영상은 별도 창(라프텔 창 역할)
  await p.evaluate(() => { window.open('http://localhost:8767/', 'fbtest', 'popup,left=0,top=0,width=960,height=560'); });
  await p.waitForTimeout(1500);
  await p.bringToFront();
  await p.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 30000 });
  await p.click('#go');
  for (let i = 0; i < 5; i++) {
    await p.waitForTimeout(3000);
    fs.appendFileSync(path.join(__dirname,'osd.txt'), '--- ' + (i + 1) * 3 + 's  상태: ' + await p.evaluate(() => document.getElementById('st').textContent) + '\n' +
      await p.evaluate(() => { const d = [...document.querySelectorAll('div')].reverse().find(e => (e.textContent || '').indexOf('화면 갱신') >= 0); return d ? d.textContent : '(정보 없음)'; }) + '\n');
  }
  await p.screenshot({ path: path.join(__dirname, 'pctest.png') });
  await ctx.close(); vsrv.close(); process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
