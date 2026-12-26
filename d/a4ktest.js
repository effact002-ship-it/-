// 화질 개선 시험: node a4ktest.js 입력.png 모드(M|SoftM|S|cas) 출력.png -> 처리 시간 + 결과
let pw; try { pw = require('playwright-core'); } catch (e) { pw = require('playwright'); }
const fs = require('fs'), path = require('path'), http = require('http');
const [IN, MODE, OUT] = process.argv.slice(2);
const A4K = path.join(__dirname, 'a4k.js');
const srv = http.createServer((q, r) => {
  if (q.url === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<!doctype html><body><canvas id=c></canvas></body>'); }
  if (q.url === '/a4k.js') { r.writeHead(200); return fs.createReadStream(A4K).pipe(r); }
  if (q.url === '/in.png') { r.writeHead(200, { 'Content-Type': 'image/png' }); return fs.createReadStream(IN).pipe(r); }
  r.writeHead(404); r.end();
}).listen(0);
(async () => {
  const b = await pw.chromium.launch({ headless: true, executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const p = await b.newPage();
  p.on('console', m => console.log('C', m.text()));
  await p.goto('http://localhost:' + srv.address().port + '/');
  await p.addScriptTag({ url: '/a4k.js' });
  const r = await p.evaluate(async (MODE) => {
    const im = new Image(); im.src = '/in.png'; await im.decode();
    const W = im.width, H = im.height, c = document.getElementById('c'); c.width = W; c.height = H;
    const gl = c.getContext('webgl2', { preserveDrawingBuffer: true }); gl.getExtension('EXT_color_buffer_float');
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const VS = '#version 300 es\nout vec2 uv;\nvoid main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }';
    const prog = fsrc => { const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fsrc)); gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr)); return pr; };
    const tex = (fmt, data) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, W, H); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); if (data) { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, data); } return t; };
    const main = tex(gl.RGBA8, im), out = tex(gl.RGBA8), fbo = gl.createFramebuffer();
    const passes = window.FBA4K[MODE].map(ps => ({ p: prog(ps.src), binds: ps.binds, save: ps.save }));
    const T = {}; passes.forEach(ps => { if (ps.save !== 'MAIN' && !T[ps.save]) T[ps.save] = tex(gl.RGBA16F); });
    const run = () => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H);
      for (const ps of passes) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ps.save === 'MAIN' ? out : T[ps.save], 0);
        gl.useProgram(ps.p);
        ps.binds.forEach((n, j) => { gl.activeTexture(gl.TEXTURE0 + j); gl.bindTexture(gl.TEXTURE_2D, n === 'MAIN' ? main : T[n]); gl.uniform1i(gl.getUniformLocation(ps.p, n), j); });
        gl.uniform2f(gl.getUniformLocation(ps.p, 'pt'), 1 / W, 1 / H);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    };
    run(); const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now(); for (let i = 0; i < 10; i++) run(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); const ms = (performance.now() - t0) / 10;
    // 결과를 화면에 그려서 PNG로
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H);
    const bp = prog('#version 300 es\nprecision highp float; uniform sampler2D t; in vec2 uv; out vec4 o; void main(){ o = vec4(texture(t, vec2(uv.x, 1.0 - uv.y)).rgb, 1.0); }');
    gl.useProgram(bp); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, out); gl.uniform1i(gl.getUniformLocation(bp, 't'), 0); gl.drawArrays(gl.TRIANGLES, 0, 3);
    return { ms, url: c.toDataURL('image/png'), W, H };
  }, MODE);
  fs.writeFileSync(OUT, Buffer.from(r.url.split(',')[1], 'base64'));
  console.log(MODE, r.W + 'x' + r.H, r.ms.toFixed(2) + 'ms');
  await b.close(); srv.close();
})().catch(e => { console.log('ERR', e.message); process.exit(1); });
