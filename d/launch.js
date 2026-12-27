// FrameBoost PC 자동 실행: node launch.js
//  1) 라프텔 크롬("크롬 (애니 보간용)", 원격 조작 포트 9333)을 찾거나 켠다
//  2) 재생 화면(laftel.net/player)이 열리면 영상을 전체화면으로 만들고 재생
//  3) GPU를 켠 보간 화면을 전체화면으로 띄우고 라프텔 창을 제목으로 자동 선택해 캡처
//  보간 화면에서 Esc: 보간 끝내기(라프텔은 전체화면만 풀고 그대로 둠)
let pw; try { pw = require('playwright-core'); } catch (e) { pw = require('playwright'); }
const fs = require('fs'), path = require('path'), http = require('http'), { spawn } = require('child_process');
const CDP = 'http://127.0.0.1:9333', PORT = process.env.PORT || '8765';
const CHROME = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')].find(f => fs.existsSync(f));
const LAF_ARGS = ['--user-data-dir=' + path.join(process.env.LOCALAPPDATA || '', 'ChromeAnimeSmooth'), '--no-first-run', '--disable-gpu', '--disable-gpu-compositing',
  '--disable-features=HardwareSecureDecryption,HardwareSecureDecryptionExperiment,HardwareSecureDecryptionFallback,MediaFoundationClearPlayback',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
  '--remote-debugging-port=9333', '--remote-debugging-address=127.0.0.1'];
const LOG = path.join(__dirname, 'launch.log');
const log = s => { const l = new Date().toTimeString().slice(0, 8) + ' ' + s; console.log(l); fs.appendFileSync(LOG, l + '\n'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const up = () => new Promise(ok => http.get(CDP + '/json/version', r => { r.resume(); ok(r.statusCode === 200); }).on('error', () => ok(false)));

// 플레이어 상자 찾기: 영상과 크기가 거의 같은 가장 바깥 부모(자막/조작 버튼이 함께 들어 있음)
const FULLSCREEN_JS = `(() => {
  const vs = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
  const v = vs[0]; if (!v) return 'no-video';
  if (document.fullscreenElement) { if (v.paused) v.play().catch(() => {}); return 'already'; }
  const vr = v.getBoundingClientRect(); let e = v, best = v;
  for (let k = 0; k < 8 && e.parentElement && e.parentElement !== document.body; k++) {
    e = e.parentElement; const r = e.getBoundingClientRect();
    if (r.width <= vr.width * 1.1 + 8 && r.height <= vr.height * 1.4 + 8) best = e; else break;
  }
  best.requestFullscreen().catch(() => {});
  if (v.paused) v.play().catch(() => {});
  return 'ok';
})()`;

(async () => {
  // 이미 켜진 FrameBoost가 있으면 끄고 시작(같은 보간 화면 프로필/포트를 같이 쓸 수 없음)
  const PIDF = path.join(__dirname, 'launch.pid');
  try {
    const old = +fs.readFileSync(PIDF, 'utf8');
    if (old && old !== process.pid) {
      try { process.kill(old, 0); require('child_process').execSync('taskkill /PID ' + old + ' /T /F', { stdio: 'ignore' }); await sleep(1500); } catch (e) {}
    }
  } catch (e) {}
  fs.writeFileSync(PIDF, String(process.pid));
  process.on('exit', () => { try { if (+fs.readFileSync(PIDF, 'utf8') === process.pid) fs.unlinkSync(PIDF); } catch (e) {} });
  fs.writeFileSync(LOG, '');
  process.env.PORT = PORT;
  try { require('./server.js'); } catch (e) { log('서버: ' + e.message); }
  // FB_MODE=any: 라프텔이 아닌 아무 창(유튜브, 동영상 플레이어 등)을 직접 골라서 보간. 라프텔 자동 조작/키 전달/자막 처리는 없음
  const ANY = process.env.FB_MODE === 'any';
  let laf = { on() {} }, cdp = { send: async () => { throw new Error('라프텔 연결 없음'); }, on() {} };
  let tagTitle = async () => {}, untagTitle = async () => {}, player = null;
  const subQ = []; let subTarget = null;
  const TAG = 'FBSRC';
  // FB_PROC=프로그램 이름(예: GOM): 그 프로그램의 가장 큰 창에 영문 표시를 붙여 자동으로 고름
  const runRT = (extra) => new Promise(ok => { const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'retitle.ps1'), '-proc', process.env.FB_PROC].concat(extra), { windowsHide: true }); let o = ''; p.stdout.on('data', d => o += d); p.on('exit', () => ok(o.trim())); });
  if (!ANY) {
  if (!(await up())) {
    log('라프텔 크롬 켜는 중');
    // cmd start로 띄워서 이 프로그램의 자식이 아니게(FrameBoost를 다시 켤 때 라프텔 크롬까지 같이 꺼지지 않게)
    spawn('cmd', ['/c', 'start', '""', CHROME].concat(LAF_ARGS, ['https://laftel.net']), { detached: true, stdio: 'ignore', windowsVerbatimArguments: false }).unref();
    for (let i = 0; i < 30 && !(await up()); i++) await sleep(500);
  }
  if (!(await up())) {
    log('라프텔 크롬에 연결할 수 없어요. 이미 켜진 "크롬 (애니 보간용)"을 닫고 다시 실행해 주세요(원격 조작 포트가 없는 상태로 켜져 있음).');
    return;
  }
  laf = await pw.chromium.connectOverCDP(CDP);
  const findPlayer = () => { for (const c of laf.contexts()) for (const p of c.pages()) if (/laftel\.net\/player\//.test(p.url())) return p; return null; };
  player = findPlayer();
  if (!player) log('라프텔에서 볼 애니를 재생해 주세요(재생 화면이 열리면 자동으로 시작해요)');
  while (!(player = findPlayer())) await sleep(1000);
  log('재생 화면: ' + player.url());
  cdp = await player.context().newCDPSession(player);
  // 영상이 실제로 나올 때까지 기다린 뒤 전체화면
  for (let i = 0; i < 60; i++) {
    const r = await cdp.send('Runtime.evaluate', { expression: '(() => { const v = document.querySelector("video"); return v ? v.readyState : -1; })()', returnByValue: true }).catch(() => null);
    if (r && r.result && r.result.value >= 2) break;
    await sleep(500);
  }
  await player.bringToFront().catch(() => {});
  const fsr = await cdp.send('Runtime.evaluate', { expression: FULLSCREEN_JS, userGesture: true, returnByValue: true }).catch(e => ({ result: { value: e.message } }));
  log('라프텔 전체화면: ' + (fsr.result && fsr.result.value));
  // 창 자동 선택용 표시: 탭 제목 앞에 영문 표시를 잠깐 붙인다(한글 제목 일치가 불안정해서). 캡처가 시작되면 원래대로
  // 사이트가 제목을 다시 써도 붙어 있게 50ms마다 다시 붙임(캡처가 시작되면 원래대로)
  tagTitle = () => cdp.send('Runtime.evaluate', { expression: `(() => {
    const T = '${TAG} ';
    if (!window.__fbTI) window.__fbTI = setInterval(() => { if (!document.title.startsWith(T)) document.title = T + document.title; }, 50);
    if (!document.title.startsWith(T)) document.title = T + document.title;
  })()` }).catch(() => {});
  untagTitle = () => cdp.send('Runtime.evaluate', { expression: `(() => {
    if (window.__fbTI) { clearInterval(window.__fbTI); window.__fbTI = 0; }
    if (document.title.startsWith('${TAG} ')) document.title = document.title.slice(${TAG.length + 1});
  })()` }).catch(() => {});
  await tagTitle();
  // 자막: 라프텔 화면에서는 숨기고(보간되면 글자가 흔들림) 글자만 받아서 보간 화면 위에 따로 또렷하게 띄움
  await cdp.send('Runtime.addBinding', { name: '__fbSub' }).catch(() => {});
  cdp.on('Runtime.bindingCalled', e => { if (e.name !== '__fbSub') return; if (subTarget) subTarget(e.payload); else subQ.push(e.payload); });
  const SUB_JS = `(() => {
    if (window.__fbSubOn) return 'already'; window.__fbSubOn = 1;
    const st = document.createElement('style'); st.textContent = '[class*="SubtitlePositioner"]{opacity:0 !important}'; document.head.appendChild(st);
    let last = null;
    const send = () => {
      const e = document.querySelector('[class*="SubtitlePositioner"]'); const text = e ? e.innerText.trim() : '';
      if (text === last) return; last = text;
      let style = null, bottom = 0.08;
      if (e && text) {
        const leaf = [...e.querySelectorAll('*')].reverse().find(x => x.textContent.trim()) || e, cs = getComputedStyle(leaf);
        style = { fs: parseFloat(cs.fontSize) / innerHeight, fw: cs.fontWeight, col: cs.color, sh: cs.textShadow, stroke: cs.webkitTextStroke, ff: cs.fontFamily, bg: cs.backgroundColor, lh: cs.lineHeight };
        const r = e.getBoundingClientRect(); bottom = Math.max(0, (innerHeight - r.bottom) / innerHeight);
      }
      window.__fbSub(JSON.stringify({ text, style, bottom }));
    };
    new MutationObserver(send).observe(document.body, { subtree: true, childList: true, characterData: true });
    setInterval(send, 50);
    return 'ok';
  })()`;
  const subr = await cdp.send('Runtime.evaluate', { expression: SUB_JS, returnByValue: true }).catch(e => ({ result: { value: e.message } }));
  log('자막 따로 띄우기: ' + (subr.result && subr.result.value));
  if (process.env.FB_SEEK) { // 검수용: 해당 초로 이동
    const r = await cdp.send('Runtime.evaluate', { expression: '(() => { const v = document.querySelector("video"); v.currentTime = ' + (+process.env.FB_SEEK) + '; v.play(); return v.currentTime + "/" + v.duration; })()', userGesture: true, returnByValue: true }).catch(e => ({ result: { value: e.message } }));
    log('이동: ' + (r.result && r.result.value));
  }
  await sleep(1200);
  } // !ANY

  // 보간 화면
  const ctx = await pw.chromium.launchPersistentContext(path.join(process.env.LOCALAPPDATA || __dirname, 'FrameBoostViewer'), {
    headless: false, executablePath: CHROME, viewport: null,
    ignoreDefaultArgs: process.env.FB_AUTO ? ['--mute-audio', '--hide-scrollbars'] : ['--enable-automation', '--mute-audio', '--hide-scrollbars'],
    args: (ANY ? (process.env.FB_PICK ? ['--auto-select-desktop-capture-source=' + process.env.FB_PICK] : []) : ['--auto-select-desktop-capture-source=' + TAG]).concat(['--kiosk']).concat(process.env.FB_FAKEUI ? ['--use-fake-ui-for-media-stream'] : []).concat([ '--no-first-run',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'])
  });
  const v = ctx.pages()[0] || await ctx.newPage();
  let closing = false;
  const finish = async (why) => {
    if (closing) return; closing = true;
    log('보간 끝: ' + why);
    await cdp.send('Runtime.evaluate', { expression: 'document.fullscreenElement && document.exitFullscreen(); document.querySelectorAll("style").forEach(s => { if (s.textContent.indexOf("SubtitlePositioner") >= 0) s.remove(); }); window.__fbSubOn = 0;', userGesture: true }).catch(() => {});
    await ctx.close().catch(() => {});
    process.exit(0);
  };
  await v.exposeFunction('__fbQuit', () => finish('Esc'));
  ctx.on('close', () => finish('창 닫힘'));
  await v.goto('http://localhost:' + PORT + '/');
  if (ANY) await v.evaluate(() => { window.__FBANY = true; });
  await v.evaluate((g) => { try { localStorage.setItem('fbpc_pdb', g ? '1' : '0'); localStorage.setItem('fbpca_pdb', g ? '1' : '0'); } catch (e) {} }, !!process.env.FB_GRAB); // 화면 저장 검수 때만 캔버스 내용 유지
  // Lossless Scaling 모드(FB_LS=1): 우리 보간은 끄고 원본 프레임을 바로 그려 줌(화질 개선만), 보간은 LS가 이 창에 걸어서
  await v.evaluate((on) => { try { for (var k of ['fbpc_', 'fbpca_']) { localStorage.setItem(k + 'pass', on ? '1' : '0'); localStorage.setItem(k + 'interp', on ? '0' : '1'); if (on) localStorage.setItem(k + 'enh', 'a4k-m'); } } catch (e) {} }, !!process.env.FB_LS);
  await v.evaluate(() => document.addEventListener('keydown', e => { if (e.key === 'Escape') window.__fbQuit(); }, true));
  await v.evaluate(() => {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:3%;right:3%;bottom:8%;z-index:2147483646;text-align:center;white-space:pre-line;pointer-events:none;' +
      'color:#fff;font:bold 48px "Malgun Gothic",sans-serif;text-shadow:0 0 4px #000,0 0 4px #000,0 0 3px #000;display:none;';
    document.body.appendChild(el);
    // 라프텔에서 자막이 바뀐 순간 + 보간 화면 지연만큼 뒤에 바꿈(화면과 맞춤)
    window.__fbSubShow = (json) => {
      const p = JSON.parse(json), lat = (window.__FB && __FB._debug && __FB._debug.lat) ? __FB._debug.lat() : 0;
      setTimeout(() => {
        if (!p.text) { el.style.display = 'none'; return; }
        el.textContent = p.text;
        const s = p.style || {};
        if (s.fs) el.style.fontSize = (s.fs * innerHeight) + 'px';
        if (s.fw) el.style.fontWeight = s.fw;
        if (s.col) el.style.color = s.col;
        if (s.ff) el.style.fontFamily = s.ff;
        if (s.sh && s.sh !== 'none') el.style.textShadow = s.sh;
        if (s.stroke && !/^0px/.test(s.stroke)) el.style.webkitTextStroke = s.stroke;
        if (s.bg && s.bg !== 'rgba(0, 0, 0, 0)') el.style.background = s.bg;
        el.style.bottom = (p.bottom * 100) + '%';
        el.style.display = 'block';
      }, lat + 30);
    };
  });
  subTarget = (pl) => v.evaluate((x) => window.__fbSubShow(x), pl).catch(() => {});
  while (subQ.length) subTarget(subQ.shift());
  // 키보드/마우스를 라프텔로 넘김(보간 화면에서도 원래 창처럼 앞뒤 넘기기, 일시정지, 음량, 클릭)
  const lafSize = await cdp.send('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true }).then(r => r.result.value).catch(() => [1920, 1080]);
  let busyMove = false;
  await v.exposeFunction('__fbInput', async (ev) => {
    try {
      if (ev.k) {
        const p = { type: ev.k, key: ev.key, code: ev.code, windowsVirtualKeyCode: ev.kc, nativeVirtualKeyCode: ev.kc, modifiers: ev.mod };
        if (ev.k === 'keyDown' && ev.key.length === 1) p.text = ev.key;
        await cdp.send('Input.dispatchKeyEvent', p);
      } else {
        if (ev.m === 'mouseMoved') { if (busyMove) return; busyMove = true; }
        const x = ev.x * lafSize[0] / ev.w, y = ev.y * lafSize[1] / ev.h;
        const p = { type: ev.m, x, y, modifiers: ev.mod, button: ev.m === 'mouseMoved' ? 'none' : 'left', clickCount: ev.m === 'mouseMoved' ? 0 : 1 };
        if (ev.m === 'mouseWheel') { p.deltaX = ev.dx; p.deltaY = ev.dy; p.button = 'none'; }
        await cdp.send('Input.dispatchMouseEvent', p);
        busyMove = false;
      }
    } catch (e) { busyMove = false; }
  });
  await v.evaluate(() => {
    window.__FBNOTAP = true;
    const mod = e => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    const own = e => { const t = e.target; return !(t === document.documentElement || t === document.body || t.tagName === 'CANVAS' || t.tagName === 'VIDEO'); };
    const key = (k) => e => {
      if (e.key === 'Escape' || e.key === 'f' || e.key === 'F' || e.key === 'F11') return; // 끝내기/전체화면은 보간 화면 것
      e.preventDefault(); window.__fbInput({ k, key: e.key, code: e.code, kc: e.keyCode, mod: mod(e) });
    };
    document.addEventListener('keydown', key('keyDown'), true);
    document.addEventListener('keyup', key('keyUp'), true);
    const mouse = (m) => e => { if (own(e)) return; window.__fbInput({ m, x: e.clientX, y: e.clientY, w: innerWidth, h: innerHeight, mod: mod(e) }); };
    document.addEventListener('mousemove', mouse('mouseMoved'), true);
    document.addEventListener('mousedown', e => { if (e.button === 0) mouse('mousePressed')(e); }, true);
    document.addEventListener('mouseup', e => { if (e.button === 0) mouse('mouseReleased')(e); }, true);
    document.addEventListener('wheel', e => { if (own(e)) return; window.__fbInput({ m: 'mouseWheel', x: e.clientX, y: e.clientY, w: innerWidth, h: innerHeight, dx: e.deltaX, dy: e.deltaY, mod: mod(e) }); }, { capture: true, passive: true });
  });
  await v.waitForFunction(() => !document.getElementById('go').disabled, null, { timeout: 60000 });
  if (ANY && process.env.FB_PROC) { log('창 표시: ' + await runRT([])); await sleep(500); }
  await tagTitle();
  if (!ANY) { await player.bringToFront().catch(() => {}); await sleep(700); } // 창 제목이 실제로 바뀔 시간
  await v.click('#go');
  if (ANY) log('보간할 창을 골라 주세요');
  await v.waitForFunction(() => { const x = document.getElementById('v'); return x && x.videoWidth > 0; }, null, { timeout: ANY ? 300000 : 30000 })
    .then(() => {
      log('보간 시작');
      // 크롬의 "창을 공유합니다" 막대 숨기기
      const hb = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'hidebar.ps1'), '-match', 'localhost:' + PORT], { windowsHide: true });
      hb.stdout.on('data', d => log('공유 막대: ' + String(d).trim()));
      // 보간 화면을 "클릭이 통과하는 맨 위 창"으로: 마우스/키보드가 아래 영상 창에 그대로 감(Lossless Scaling처럼)
      // Ctrl+Shift+M: 통과 켜기/끄기(끄면 FrameBoost 메뉴 사용), Ctrl+Shift+Q: 끝내기
      if (!process.env.FB_NOTHROUGH) {
        const ov = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'overlay.ps1')], { windowsHide: true });
        ov.stdout.on('data', d => String(d).split(/\r?\n/).filter(Boolean).forEach(l => { log('보간 창: ' + l); if (l.trim() === 'QUIT') finish('Ctrl+Shift+Q'); }));
        process.on('exit', () => { try { ov.kill(); } catch (e) {} });
      }
    }, () => log('캡처가 시작되지 않았어요(창 선택 화면이 떠 있으면 라프텔 창을 골라 주세요)'));
  await untagTitle();
  if (ANY && process.env.FB_PROC) log('창 표시 원래대로: ' + await runRT(['-restore']));
  // 검수용 화면 저장(FB_GRAB=초): 보간 출력을 초당 6장 + 2초마다 연속 12프레임, 같은 순간의 캡처 원본도 함께
  if (process.env.FB_GRAB) {
    const gd = path.join(__dirname, 'grab'); fs.rmSync(gd, { recursive: true, force: true }); fs.mkdirSync(gd);
    await v.exposeFunction('__fbSave', (name, data) => { fs.writeFileSync(path.join(gd, name), Buffer.from(data.split(',')[1], 'base64')); });
    await v.evaluate((n) => { window.__fbBurst = n; }, +(process.env.FB_BURST || 11));
    await v.evaluate((secs) => {
      let cv = null; const vid = document.getElementById('v');
      // 프레임에서는 복사만(가벼움), 압축/저장은 나중에 천천히(검수가 화면을 끊지 않게)
      const W = 960, H = 540, q = [];
      const shot = (name, src) => { const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').drawImage(src, 0, 0, W, H); q.push([name, c]); };
      const pump = () => { const it = q.shift(); if (it) window.__fbSave(it[0], it[1].toDataURL('image/jpeg', 0.9)); setTimeout(pump, q.length > 40 ? 5 : 60); };
      pump();
      const t0 = performance.now(); let lastS = -1, burst = 0, lastB = -1;
      const f = () => {
        if (!cv) { cv = [...document.querySelectorAll('canvas')].find(c => c.width > 1000); if (!cv) { requestAnimationFrame(f); return; } }
        const t = performance.now() - t0; if (t > secs * 1000) return;
        const ms = String(Math.round(t)).padStart(6, '0');
        if (burst > 0) { shot('b' + ms + '_out.jpg', cv); shot('b' + ms + '_src.jpg', vid); burst--; }
        else if (Math.floor(t / 2000) !== lastB) { lastB = Math.floor(t / 2000); burst = +(window.__fbBurst || 11); shot('b' + ms + '_out.jpg', cv); shot('b' + ms + '_src.jpg', vid); }
        else if (Math.floor(t / 166.7) !== lastS) { lastS = Math.floor(t / 166.7); shot('s' + ms + '_out.jpg', cv); shot('s' + ms + '_src.jpg', vid); }
        requestAnimationFrame(f);
      };
      requestAnimationFrame(() => requestAnimationFrame(f));
    }, +process.env.FB_GRAB);
    log('화면 저장 중: ' + process.env.FB_GRAB + '초');
  }
  // 상태 기록(10초마다): 문제 생겼을 때 launch.log로 확인
  await v.evaluate(() => {
    // 멈칫 원인 조사: 50ms 넘는 긴 작업과 100ms 넘는 화면 갱신 간격을 기록
    window.__lt = []; window.__gp = [];
    try { new PerformanceObserver(l => l.getEntries().forEach(e => window.__lt.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] }); } catch (e) {}
    let last = 0; const f = t => { if (last && t - last > 100) window.__gp.push(Math.round(t - last)); last = t; requestAnimationFrame(f); }; requestAnimationFrame(f);
  }).catch(() => {});
  setInterval(async () => {
    const st = await v.evaluate(() => { try { const r = JSON.stringify(__FB._debug.stats()) + ' 긴작업' + JSON.stringify(window.__lt) + ' 큰간격' + JSON.stringify(window.__gp); window.__lt = []; window.__gp = []; return r; } catch (e) { return String(e); } }).catch(() => null);
    if (st) log('상태 ' + st);
  }, 10000);
  // 보간 중에는 라프텔을 계속 전체화면으로(클릭/키가 라프텔로 가면서 전체화면이 풀릴 수 있음)
  if (!ANY) setInterval(async () => {
    const r = await cdp.send('Runtime.evaluate', { expression: '!!document.fullscreenElement || !document.querySelector("video")', returnByValue: true }).catch(() => null);
    if (r && r.result && r.result.value === false) {
      const f = await cdp.send('Runtime.evaluate', { expression: FULLSCREEN_JS.replace(/if \(v\.paused\) v\.play\(\)\.catch\(\(\) => \{\}\);/g, ''), userGesture: true, returnByValue: true }).catch(() => null);
      log('라프텔 전체화면 다시: ' + (f && f.result && f.result.value));
    }
  }, 1500);
  // 라프텔 창이 닫히면 같이 끝
  if (!ANY) laf.on('disconnected', () => finish('라프텔 크롬 종료'));
})().catch(e => { log('오류: ' + e.message); process.exit(1); });
