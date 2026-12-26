// 보간 화면 위에서 실제 마우스 클릭/키 입력이 라프텔에 닿는지: 라프텔 재생 상태와 시간을 확인
const pw = require('playwright-core'); const { execSync } = require('child_process');
const ps = c => execSync('powershell -NoProfile -Command "' + c.replace(/"/g, '\\"') + '"');
const SEND = `Add-Type @'
using System; using System.Runtime.InteropServices;
public class SI { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e);
[DllImport("user32.dll")] public static extern void keybd_event(byte v,byte s,uint f,UIntPtr e); }
'@;`;
(async () => {
  const b = await pw.chromium.connectOverCDP('http://127.0.0.1:9333');
  const p = b.contexts().flatMap(c => c.pages()).find(x => /laftel\.net\/player/.test(x.url()));
  const st = async () => p.evaluate(() => { const v = document.querySelector('video'); return { paused: v.paused, t: +v.currentTime.toFixed(1) }; });
  console.log('start', JSON.stringify(await st()));
  ps(SEND + '[SI]::keybd_event(0x27,0,0,[UIntPtr]::Zero); Start-Sleep -m 60; [SI]::keybd_event(0x27,0,2,[UIntPtr]::Zero)');
  await new Promise(r => setTimeout(r, 500)); console.log('after right key', JSON.stringify(await st()));
  ps(SEND + '[SI]::keybd_event(0x25,0,0,[UIntPtr]::Zero); Start-Sleep -m 60; [SI]::keybd_event(0x25,0,2,[UIntPtr]::Zero)');
  await new Promise(r => setTimeout(r, 500)); console.log('after left key', JSON.stringify(await st()));
  ps(SEND + '[SI]::SetCursorPos(960,500); [SI]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [SI]::mouse_event(4,0,0,0,[UIntPtr]::Zero)');
  await new Promise(r => setTimeout(r, 600)); console.log('after click', JSON.stringify(await st()));
  ps(SEND + '[SI]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [SI]::mouse_event(4,0,0,0,[UIntPtr]::Zero)');
  await new Promise(r => setTimeout(r, 600)); console.log('after click2', JSON.stringify(await st()));
  process.exit(0);
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
