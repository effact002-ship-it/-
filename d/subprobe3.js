const pw = require('playwright-core');
(async () => {
  const b = await pw.chromium.connectOverCDP('http://127.0.0.1:9333');
  const p = b.contexts().flatMap(c => c.pages()).find(x => /laftel\.net\/player/.test(x.url()));
  const r = await p.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 10; i++) {
      const e = document.querySelector('[class*="SubtitlePositioner"]');
      out.push({ t: document.querySelector('video').currentTime.toFixed(1), pos: e ? e.innerText.slice(0, 40) : null, op: e ? getComputedStyle(e).opacity : null,
        html: e ? e.innerHTML.slice(0, 300) : null, canv: document.querySelectorAll('canvas').length, fsEl: document.fullscreenElement && document.fullscreenElement.contains(e) });
      await new Promise(r => setTimeout(r, 700));
    }
    return out;
  });
  console.log(JSON.stringify(r, null, 0));
  process.exit(0);
})();
