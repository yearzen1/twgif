'use strict';

// 构建：把 src/ 下的 ESM 源码打包成单个 IIFE，并拼上 src/meta.txt 里的油猴脚本头，
// 输出根目录 twgif.user.js（Greasy Fork / 测试脚本都直接引用这个路径）。
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const outFile = path.join(root, 'twgif.user.js');

async function main() {
  const meta = fs.readFileSync(path.join(root, 'src', 'meta.txt'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
  const result = await esbuild.build({
    entryPoints: [path.join(root, 'src', 'main.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    charset: 'utf8',
    legalComments: 'none',
    write: false,
    logLevel: 'warning',
  });
  const code = result.outputFiles[0].text.replace(/\r\n/g, '\n');
  const out = meta + '\n\n' + code;
  fs.writeFileSync(outFile, out, 'utf8');
  console.log('built ' + path.relative(root, outFile) + ' (' + out.length + ' chars)');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
