const pw = require('playwright-core');
(async () => {
  const b = await pw.chromium.connectOverCDP('http://127.0.0.1:9333');
  const p = b.contexts().flatMap(c => c.pages()).find(x => /laftel\.net\/player/.test(x.url()));
  const r = await p.evaluate(async () => {
    const v = document.querySelector('video'), t = v.textTracks[0], seen = [];
    const els = () => [...document.querySelectorAll('[class]')].filter(e => /shaka|subtitle|caption|cue|text-?container/i.test(String(e.className)))
      .map(e => ({ tag: e.tagName, cls: String(e.className).slice(0, 80), text: (e.innerText || '').slice(0, 50), vis: getComputedStyle(e).display + '/' + getComputedStyle(e).visibility }));
    for (let i = 0; i < 16; i++) {
      await new Promise(r => setTimeout(r, 500));
      seen.push({ t: v.currentTime.toFixed(1), cues: t && t.activeCues ? [...t.activeCues].map(c => c.text) : null, ncues: t && t.cues ? t.cues.length : -1 });
    }
    return { seen, els: els().slice(0, 20) };
  });
  console.log(JSON.stringify(r));
  process.exit(0);
})();
