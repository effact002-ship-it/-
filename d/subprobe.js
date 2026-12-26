// 라프텔 자막이 어떻게 그려지는지 조사
const pw = require('playwright-core');
(async () => {
  const b = await pw.chromium.connectOverCDP('http://127.0.0.1:9333');
  const p = b.contexts().flatMap(c => c.pages()).find(x => /laftel\.net\/player/.test(x.url()));
  const r = await p.evaluate(() => {
    const v = document.querySelector('video'), out = {};
    out.tracks = [...v.textTracks].map(t => ({ kind: t.kind, label: t.label, lang: t.language, mode: t.mode, cues: t.activeCues ? [...t.activeCues].map(c => c.text) : null }));
    out.trackEls = [...document.querySelectorAll('track')].map(t => t.outerHTML.slice(0, 200));
    // 화면 아래쪽에 있는 짧은 글자 요소
    const vr = v.getBoundingClientRect(); const cand = [];
    document.querySelectorAll('body *').forEach(e => {
      if (e.children.length > 3) return; const t = (e.innerText || '').trim(); if (!t || t.length > 120) return;
      const r = e.getBoundingClientRect(); if (r.width < 20 || r.height < 10) return;
      if (r.top > vr.top + vr.height * 0.55) cand.push({ tag: e.tagName, cls: String(e.className).slice(0, 80), text: t.slice(0, 60), top: Math.round(r.top), h: Math.round(r.height), z: getComputedStyle(e).zIndex, canvas: !!e.querySelector('canvas') });
    });
    out.cand = cand.slice(0, 30);
    out.canvases = [...document.querySelectorAll('canvas')].map(c => ({ w: c.width, h: c.height, cls: String(c.className).slice(0, 60), parent: String(c.parentElement && c.parentElement.className).slice(0, 60) }));
    out.fs = document.fullscreenElement ? document.fullscreenElement.tagName + '.' + String(document.fullscreenElement.className).slice(0, 60) : null;
    return out;
  });
  console.log(JSON.stringify(r, null, 1));
  process.exit(0);
})();
