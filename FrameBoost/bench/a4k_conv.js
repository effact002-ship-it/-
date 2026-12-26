// Anime4K mpv 셰이더(.glsl) -> WebGL2 패스 목록(JS)
const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8'), name = process.argv[3];
const blocks = src.split(/(?=^\/\/!DESC)/m).filter(b => b.startsWith('//!DESC'));
const passes = blocks.map(b => {
  const lines = b.split('\n'), binds = [], meta = {};
  let i = 0;
  for (; i < lines.length && lines[i].startsWith('//!'); i++) {
    const m = lines[i].match(/^\/\/!(\w+)\s+(.*)$/); if (!m) continue;
    if (m[1] === 'BIND') binds.push(m[2].trim()); else meta[m[1]] = m[2].trim();
  }
  let body = lines.slice(i).join('\n');
  // 매크로 바꾸기
  body = body.replace(/(\w+)_texOff\(/g, (_, n) => `TEXOFF_${n}(`);
  body = body.replace(/(\w+)_tex\((\w+)_pos\)/g, (_, n) => `texture(${n}, uv)`);
  const uni = binds.map(n => `uniform sampler2D ${n};`).join('\n');
  const offs = binds.map(n => `#define TEXOFF_${n}(o) texture(${n}, uv + vec2((o).x, -(o).y) * pt)`).join('\n');
  const fsrc = `#version 300 es\nprecision highp float;\n${uni}\nuniform vec2 pt;\nin vec2 uv; out vec4 fragColor;\n${offs}\n${body}\nvoid main(){ fragColor = hook(); }\n`;
  return { desc: meta.DESC, binds, save: meta.SAVE, src: fsrc };
});
const out = `// ${name}: Anime4K (MIT, Copyright (c) 2019-2021 bloc97) 복원 신경망을 WebGL2 패스로 옮긴 것. tools: a4k conv.js\n` +
  `window.FBA4K = window.FBA4K || {}; window.FBA4K[${JSON.stringify(name)}] = ${JSON.stringify(passes)};\n`;
process.stdout.write(out);
