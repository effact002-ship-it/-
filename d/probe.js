// 그림 바뀜 판정 확인: node probe.js "<창 제목>" [초]  -> probe.txt
// 캡처한 프레임마다 80x45 밝기 썸네일을 만들어 직전 프레임과의 평균 차이 / 많이 바뀐 칸 수를 기록
let pw; try { pw = require('playwright'); } catch (e) { pw = require('playwright-core'); }
const fs = require('fs'), path = require('path');
const TITLE = process.argv[2] || '라프텔', SECS = +(process.argv[3] || 10);
process.env.PORT = process.env.PORT || '8769';
require('./server.js');
(async () => {
  const ctx = await pw.chromium.launchPersistentContext(path.join(__dirname, '.probeprof'), {
    headless: false, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', viewport: null,
    args: ['--auto-select-desktop-capture-source=' + TITLE, '--window-size=400,300', '--window-position=0,700']
  });
  const p = ctx.pages()[0] || await ctx.newPage();
  await p.goto('http://localhost:' + process.env.PORT + '/');
  await p.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 30000 });
  await p.click('#go');
  await p.waitForTimeout(1500);
  const rows = await p.evaluate(async (SECS) => {
    const v = document.getElementById('v');
    try { __FB.stop(); } catch (e) {}
    const start = performance.now(); while (!v.videoWidth && performance.now() - start < 15000) await new Promise(r => setTimeout(r, 100));
    const mk = (W, H) => { const c = document.createElement('canvas'); c.width = W; c.height = H; return { W, H, g: c.getContext('2d', { willReadFrequently: true }), prev: null }; };
    const L = [mk(80, 45), mk(320, 180)];
    const out = [];
    const stat = (S) => {
      S.g.drawImage(v, 0, 0, S.W, S.H); const d = S.g.getImageData(0, 0, S.W, S.H).data, n = S.W * S.H, y = new Float32Array(n);
      for (let i = 0; i < n; i++) y[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
      let r = null;
      if (S.prev) { let m = 0, c3 = 0, c6 = 0, c12 = 0, mx = 0; for (let i = 0; i < n; i++) { const e = Math.abs(y[i] - S.prev[i]); m += e; if (e > 3) c3++; if (e > 6) c6++; if (e > 12) c12++; if (e > mx) mx = e; }
        r = [+(m / n).toFixed(2), c3, c6, c12, +mx.toFixed(1)]; }
      S.prev = y; return r;
    };
    await new Promise(done => {
      const t0 = performance.now();
      const cb = () => {
        const a = stat(L[0]), b = stat(L[1]);
        if (a) out.push([(performance.now() - t0) | 0].concat(a, b));
        if (performance.now() - t0 < SECS * 1000) v.requestVideoFrameCallback(cb); else done();
      };
      v.requestVideoFrameCallback(cb);
    });
    return out;
  }, SECS);
  fs.writeFileSync(path.join(__dirname, 'probe.txt'), 'ms | 80x45: mean c3 c6 c12 max | 320x180: mean c3 c6 c12 max\n' + rows.map(r => r.join(' ')).join('\n'));
  await ctx.close(); process.exit(0);
})().catch(e => { fs.writeFileSync(path.join(__dirname, 'probe.txt'), 'ERR ' + e.message); process.exit(1); });
