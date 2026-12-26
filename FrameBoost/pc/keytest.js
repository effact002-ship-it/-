// 라프텔이 원격 키 입력(→, ←)에 반응하는지 확인
const pw = require('playwright-core');
(async () => {
  const b = await pw.chromium.connectOverCDP('http://127.0.0.1:9333');
  const p = b.contexts().flatMap(c => c.pages()).find(x => /laftel\.net\/player/.test(x.url()));
  const c = await p.context().newCDPSession(p);
  const t = async () => (await c.send('Runtime.evaluate', { expression: 'document.querySelector("video").currentTime', returnByValue: true })).result.value;
  const k = async (key, code, kc) => { await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc }); await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: kc, nativeVirtualKeyCode: kc }); };
  const a = await t(); await k('ArrowRight', 'ArrowRight', 39); await new Promise(r => setTimeout(r, 400)); const b2 = await t();
  await k('ArrowLeft', 'ArrowLeft', 37); await new Promise(r => setTimeout(r, 400)); const c2 = await t();
  console.log('before', a.toFixed(1), 'after right', b2.toFixed(1), 'after left', c2.toFixed(1));
  process.exit(0);
})();
