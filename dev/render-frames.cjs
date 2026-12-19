'use strict';

// 把 out.gif 的第 0 帧和中间帧导出成 PNG，便于肉眼确认画面没有花掉
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { parseGif } = require('./gif-info.cjs');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePNG(width, height, rgb) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    rgb.copy(raw, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = __dirname;
const buf = fs.readFileSync(path.join(dir, 'out.gif'));
const gif = parseGif(buf);

function saveFrame(index, name) {
  const f = gif.frames[index];
  const rgb = Buffer.alloc(f.width * f.height * 3);
  for (let i = 0; i < f.indices.length; i++) {
    const c = gif.palette[f.indices[i]] || [0, 0, 0];
    rgb[i * 3] = c[0];
    rgb[i * 3 + 1] = c[1];
    rgb[i * 3 + 2] = c[2];
  }
  const out = path.join(dir, name);
  fs.writeFileSync(out, encodePNG(f.width, f.height, rgb));
  console.log('saved', out, f.width + 'x' + f.height, 'frame', index);
}

saveFrame(0, 'frame0.png');
saveFrame(Math.floor(gif.frames.length / 2), 'frame-mid.png');
