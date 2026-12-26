// FrameBoost PC: 보간 화면(viewer.html)을 내 PC 안에서만 띄우는 작은 서버 (http://localhost:8765)
// 화면 캡처(getDisplayMedia)는 보안상 localhost 또는 https 페이지에서만 동작한다.
const http = require('http'), fs = require('fs'), path = require('path');
const PORT = +(process.env.PORT || 8765), DIR = __dirname;
const ASSETS = [DIR, path.join(DIR, 'assets'), path.join(DIR, '..', 'app', 'src', 'main', 'assets')];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json', '.bin': 'application/octet-stream' };
http.createServer((q, r) => {
  let u = decodeURIComponent(q.url.split('?')[0]);
  if (u === '/') u = '/viewer.html';
  const name = path.basename(u);
  for (const d of ASSETS) {
    const f = path.join(d, name);
    if (fs.existsSync(f) && fs.statSync(f).isFile()) {
      r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(f).pipe(r);
    }
  }
  r.writeHead(404); r.end();
}).listen(PORT, '127.0.0.1', () => console.log('FrameBoost PC: http://localhost:' + PORT + ' (이 창은 닫지 마세요)'));
