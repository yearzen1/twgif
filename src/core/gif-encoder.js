// GIF 编码器：中位切分量化 + 最近色映射 + LZW + GIF89a 写入，纯算法零依赖

// 中位切分量化，返回最多 maxColors 个 [r,g,b]
export function quantize(samples, maxColors) {
  if (!samples.length) return [[0, 0, 0]];

  // 缓存每个色盒的通道跨度，只在切出子盒时重算；结果与每轮全量重扫一致
  const boxRanges = box => {
    let minR = 255, minG = 255, minB = 255, maxR = 0, maxG = 0, maxB = 0;
    for (const p of box) {
      if (p[0] < minR) minR = p[0];
      if (p[0] > maxR) maxR = p[0];
      if (p[1] < minG) minG = p[1];
      if (p[1] > maxG) maxG = p[1];
      if (p[2] < minB) minB = p[2];
      if (p[2] > maxB) maxB = p[2];
    }
    return [maxR - minR, maxG - minG, maxB - minB];
  };

  const boxes = [{ items: samples.slice(), ranges: boxRanges(samples) }];

  while (boxes.length < maxColors) {
    let bestIdx = -1, bestRange = -1, bestCh = 0;

    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.items.length < 2) continue;
      const range = box.ranges;
      for (let c = 0; c < 3; c++) {
        if (range[c] > bestRange) { bestRange = range[c]; bestIdx = i; bestCh = c; }
      }
    }

    if (bestIdx < 0 || bestRange <= 0) break;

    const items = boxes[bestIdx].items;
    items.sort((a, b) => a[bestCh] - b[bestCh]);
    const mid = items.length >> 1;
    const left = items.slice(0, mid);
    const right = items.slice(mid);
    boxes.splice(bestIdx, 1,
      { items: left, ranges: boxRanges(left) },
      { items: right, ranges: boxRanges(right) });
  }

  return boxes.filter(b => b.items.length).map(({ items: box }) => {
    let r = 0, g = 0, b = 0;
    for (const p of box) { r += p[0]; g += p[1]; b += p[2]; }
    return [Math.round(r / box.length), Math.round(g / box.length), Math.round(b / box.length)];
  }).slice(0, maxColors);
}

// 最近色映射：5bit/通道缓存；map 供逐像素调用，cache/remap 供热循环内联查表
export function makeMapper(palette) {
  const cache = new Int16Array(32768).fill(-1);
  const len = palette.length;

  function remap(r, g, b) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < len; i++) {
      const p = palette[i];
      const dr = r - p[0], dg = g - p[1], db = b - p[2];
      const d = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function map(r, g, b) {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let idx = cache[key];
    if (idx >= 0) return idx;
    idx = remap(r, g, b);
    cache[key] = idx;
    return idx;
  }
  map.cache = cache;
  map.remap = remap;
  return map;
}

// 可复用的 LZW 哈希表（编码同步执行，不会重入）；16384 槽对应最多 4096 个词条
const LZW_HASH_SIZE = 16384;
const LZW_HASH_MASK = LZW_HASH_SIZE - 1;
const lzwKeys = new Int32Array(LZW_HASH_SIZE);
const lzwVals = new Int32Array(LZW_HASH_SIZE);

// GIF LZW 编码，返回原始字节（Uint8Array）
export function lzwEncode(indices, minCodeSize) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  lzwKeys.fill(-1);

  const out = new Uint8Array(indices.length * 2 + 4096);
  let pos = 0, acc = 0, accBits = 0;

  function emit(code) {
    acc |= code << accBits;
    accBits += codeSize;
    while (accBits >= 8) {
      out[pos++] = acc & 0xff;
      acc >>>= 8;
      accBits -= 8;
    }
  }

  emit(clear);

  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = (prefix << 8) | k;
    let h = (key ^ (key >> 10)) & LZW_HASH_MASK;

    for (;;) {
      const tk = lzwKeys[h];
      if (tk === key) { prefix = lzwVals[h]; break; }
      if (tk === -1) {
        emit(prefix);

        if (next === 4096) {
          emit(clear);
          lzwKeys.fill(-1);
          next = eoi + 1;
          codeSize = minCodeSize + 1;
        } else {
          if (next >= (1 << codeSize)) codeSize++;
          lzwKeys[h] = key;
          lzwVals[h] = next++;
        }
        prefix = k;
        break;
      }
      h = (h + 1) & LZW_HASH_MASK;
    }
  }

  emit(prefix);
  emit(eoi);
  if (accBits > 0) out[pos++] = acc & 0xff;
  return out.subarray(0, pos);
}

export class GifWriter {
  constructor(width, height, palette) {
    this.width = width;
    this.height = height;
    this.palette = palette;
    let bits = 2;
    while ((1 << bits) < palette.length) bits++;
    this.bits = bits;
    this._header = this.makeHeader();
    this.parts = [this._header];
  }

  makeHeader() {
    const pal = this.palette;
    const bits = this.bits;
    const size = 1 << bits;

    const buf = [];
    const str = s => { for (let i = 0; i < s.length; i++) buf.push(s.charCodeAt(i)); };

    str('GIF89a');
    buf.push(this.width & 0xff, (this.width >> 8) & 0xff);
    buf.push(this.height & 0xff, (this.height >> 8) & 0xff);
    buf.push(0x80 | 0x70 | (bits - 1)); // 全局色表 + 8bit 色深
    buf.push(0, 0);

    for (let i = 0; i < size; i++) {
      const c = pal[i] || [0, 0, 0];
      buf.push(c[0], c[1], c[2]);
    }

    // 无限循环
    buf.push(0x21, 0xff, 0x0b);
    str('NETSCAPE2.0');
    buf.push(0x03, 0x01, 0x00, 0x00, 0x00);

    return new Uint8Array(buf);
  }

  addFrame(indices, delayCs) {
    const bits = this.bits;
    const data = lzwEncode(indices, bits);
    const blocks = Math.ceil(data.length / 255);
    // 8 字节图形控制扩展 + 11 字节图像描述符/minCodeSize + 数据子块 + 结束 0
    const out = new Uint8Array(19 + data.length + blocks + 1);
    let o = 0;

    // 图形控制扩展：disposal=1，无透明
    out[o++] = 0x21; out[o++] = 0xf9; out[o++] = 0x04; out[o++] = 0x04;
    out[o++] = delayCs & 0xff; out[o++] = (delayCs >> 8) & 0xff;
    out[o++] = 0x00; out[o++] = 0x00;

    // 图像描述符
    out[o++] = 0x2c;
    out[o++] = 0; out[o++] = 0; out[o++] = 0; out[o++] = 0;
    out[o++] = this.width & 0xff; out[o++] = (this.width >> 8) & 0xff;
    out[o++] = this.height & 0xff; out[o++] = (this.height >> 8) & 0xff;
    out[o++] = 0x00;
    out[o++] = bits;

    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      out[o++] = n;
      out.set(data.subarray(i, i + n), o);
      o += n;
    }
    out[o++] = 0;

    this.parts.push(out);
  }

  finish() {
    this.parts.push(new Uint8Array([0x3b]));
    let total = 0;
    for (const p of this.parts) total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of this.parts) { out.set(p, off); off += p.length; }
    return out;
  }
}
