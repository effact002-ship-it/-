// 실제 창 캡처 시험: node captest.js "<창 제목 일부>" [초]
// GPU를 켠 별도 크롬으로 보간 화면을 띄우고, 제목이 맞는 창을 자동 선택해 캡처한다.
// 결과: cap.txt(상태/OSD/검은화면 여부), cap.png(보간 화면), capsrc.png(캡처 원본 한 장)
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const fs = require('fs'), path = require('path');
const TITLE = process.argv[2] || '라프텔', SECS = +(process.argv[3] || 12);
process.env.PORT = process.env.PORT || '8766';
require('./server.js');
const out = path.join(__dirname, 'cap.txt'); fs.writeFileSync(out, '');
const log = s => fs.appendFileSync(out, s + '\n');
(async () => {
  const ctx = await pw.chromium.launchPersistentContext(path.join(__dirname, '.capprof'), {
    headless: false, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', viewport: null,
    ignoreDefaultArgs: ['--mute-audio'],
    args: ['--auto-select-desktop-capture-source=' + TITLE, '--window-size=1280,760', '--window-position=60,60']
  });
  const p = ctx.pages()[0] || await ctx.newPage();
  p.on('pageerror', e => log('PAGEERROR ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && m.text().indexOf('404') < 0) log('CONSOLE ' + m.text()); });
  await p.goto('http://localhost:' + process.env.PORT + '/');
  await p.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 30000 });
  await p.click('#go');
  for (let i = 0; i < Math.ceil(SECS / 3); i++) {
    await p.waitForTimeout(3000);
    log('--- ' + (i + 1) * 3 + 's\n' + await p.evaluate(() => { const d = [...document.querySelectorAll('div')].reverse().find(e => (e.textContent || '').indexOf('화면 갱신') >= 0); return d ? d.textContent : '(정보 없음)'; }));
  }
  const grab = async (tag) => {
    const src = await p.evaluate(() => {
      const v = document.getElementById('v'); if (!v.videoWidth) return { err: '영상 없음' };
      const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
      const g = c.getContext('2d'); g.drawImage(v, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data;
      let s = 0, n = 0; for (let i = 0; i < d.length; i += 4 * 97) { s += d[i] + d[i + 1] + d[i + 2]; n++; }
      const tr = v.srcObject && v.srcObject.getVideoTracks()[0];
      return { w: c.width, h: c.height, bright: (s / n / 3).toFixed(1), label: tr ? tr.label : '', url: c.toDataURL('image/png') };
    });
    await p.screenshot({ path: path.join(__dirname, 'cap' + tag + '.png') });
    if (src.url) fs.writeFileSync(path.join(__dirname, 'capsrc' + tag + '.png'), Buffer.from(src.url.split(',')[1], 'base64'));
    log('캡처' + tag + ': ' + (src.err || (src.label + ' ' + src.w + 'x' + src.h + ' 평균밝기 ' + src.bright)));
  };
  for (let k = 0; k < 3; k++) { await grab(k); await p.waitForTimeout(700); }
  log('DONE');
  await ctx.close(); process.exit(0);
})().catch(e => { log('ERR ' + e.message); process.exit(1); });
