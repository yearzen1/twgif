'use strict';

// 极简 GIF 解析器：用于验证脚本输出的 GIF 结构、帧数和像素内容
function lzwDecode(bytes, minCodeSize, pixelCount) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  let dict = [];
  let bitPos = 0;

  function reset() {
    dict = [];
    for (let i = 0; i < clear; i++) dict[i] = [i];
    dict[clear] = [];
    dict[eoi] = [];
    next = eoi + 1;
    codeSize = minCodeSize + 1;
  }
  reset();

  function read() {
    let c = 0;
    for (let i = 0; i < codeSize; i++) {
      const b = bytes[bitPos >> 3];
      c |= ((b >> (bitPos & 7)) & 1) << i;
      bitPos++;
    }
    return c;
  }

  const out = [];
  let prev = null;

  for (;;) {
    if (out.length >= pixelCount) break;
    if ((bitPos >> 3) > bytes.length + 2) throw new Error('LZW 数据提前结束');
    const code = read();
    if (code === clear) { reset(); prev = null; continue; }
    if (code === eoi) break;

    let entry;
    if (code < next && dict[code]) entry = dict[code];
    else if (prev) entry = prev.concat(prev[0]);
    else throw new Error('非法 LZW 码: ' + code);

    for (let i = 0; i < entry.length; i++) out.push(entry[i]);

    if (prev) {
      dict[next++] = prev.concat(entry[0]);
      if (next === (1 << codeSize) && codeSize < 12) codeSize++;
    }
    prev = entry;
  }

  if (out.length < pixelCount) throw new Error('像素不足: ' + out.length + '/' + pixelCount);
  return Uint8Array.from(out.slice(0, pixelCount));
}

function parseGif(buf) {
  let p = 0;
  const str = n => {
    const s = buf.toString('latin1', p, p + n);
    p += n;
    return s;
  };

  const magic = str(6);
  if (magic !== 'GIF89a' && magic !== 'GIF87a') throw new Error('不是 GIF: ' + magic);

  const width = buf.readUInt16LE(p); p += 2;
  const height = buf.readUInt16LE(p); p += 2;
  const packed = buf[p++];
  const bg = buf[p++];
  p++; // aspect

  const palette = [];
  if (packed & 0x80) {
    const gctSize = 1 << ((packed & 7) + 1);
    for (let i = 0; i < gctSize; i++) {
      palette.push([buf[p], buf[p + 1], buf[p + 2]]);
      p += 3;
    }
  }

  const frames = [];
  let gce = null;

  while (p < buf.length) {
    const block = buf[p++];
    if (block === 0x3b) break;

    if (block === 0x21) {
      const label = buf[p++];
      if (label === 0xf9) {
        const size = buf[p++];
        p++; // packed
        gce = { delay: buf.readUInt16LE(p) };
        p += size - 1;
        p++; // terminator
      } else {
        while (buf[p] !== 0) {
          const n = buf[p++];
          p += n;
        }
        p++;
      }
    } else if (block === 0x2c) {
      p += 4; // left, top
      const fw = buf.readUInt16LE(p); p += 2;
      const fh = buf.readUInt16LE(p); p += 2;
      const ip = buf[p++];
      if (ip & 0x80) p += 3 * (1 << ((ip & 7) + 1));
      const minCode = buf[p++];
      const data = [];
      while (buf[p] !== 0) {
        const n = buf[p++];
        for (let i = 0; i < n; i++) data.push(buf[p + i]);
        p += n;
      }
      p++; // terminator

      frames.push({
        width: fw,
        height: fh,
        delay: gce ? gce.delay : 0,
        indices: lzwDecode(Uint8Array.from(data), minCode, fw * fh),
      });
      gce = null;
    } else {
      throw new Error('未知块 0x' + block.toString(16) + ' @' + (p - 1));
    }
  }

  return { width, height, palette, frames };
}

module.exports = { parseGif };
