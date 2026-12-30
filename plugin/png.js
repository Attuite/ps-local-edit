// Lossless RGB/RGBA PNG. Write stored DEFLATE blocks directly into the final
// IDAT chunk so large captures never need full-size scanline or zlib copies.
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function pngRGBA(width, height, pixels, components = 4) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![3, 4].includes(components) || pixels.length !== width * height * components) {
    throw new Error('PNG 像素格式或尺寸不支持。');
  }
  const stride = width * components;
  const rawSize = height * (stride + 1);
  const zSize = rawSize + Math.ceil(rawSize / 65535) * 5 + 6;
  if (zSize > 0x7fffffff) throw new Error('选区过大，无法编码为单块 PNG，请缩小选区。');
  const out = new Uint8Array(8 + 25 + 12 + zSize + 12);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  let pos = 8, crcStart;
  function begin(type, length) {
    view.setUint32(pos, length);
    pos += 4;
    crcStart = pos;
    for (let i = 0; i < 4; i++) out[pos++] = type.charCodeAt(i);
  }
  function end() {
    let crc = 0xffffffff;
    for (let i = crcStart; i < pos; i++) crc = crcTable[(crc ^ out[i]) & 255] ^ (crc >>> 8);
    view.setUint32(pos, crc ^ 0xffffffff);
    pos += 4;
  }
  begin('IHDR', 13);
  view.setUint32(pos, width);
  view.setUint32(pos + 4, height);
  out[pos + 8] = 8;
  out[pos + 9] = components === 4 ? 6 : 2;
  pos += 13;
  end();

  begin('IDAT', zSize);
  out[pos++] = 0x78;
  out[pos++] = 0x01;
  let a = 1, b = 0, column = 0, src = 0;
  for (let remaining = rawSize; remaining > 0;) {
    const size = Math.min(remaining, 65535);
    remaining -= size;
    out[pos++] = remaining === 0 ? 1 : 0;
    view.setUint16(pos, size, true);
    view.setUint16(pos + 2, ~size, true);
    pos += 4;
    const limit = pos + size;
    while (pos < limit) {
      // The filter byte belongs to the row, even if a block splits that row.
      if (column === 0) {
        out[pos++] = 0;
        column++;
      }
      const count = Math.min(limit - pos, stride + 1 - column);
      out.set(pixels.subarray(src, src + count), pos);
      pos += count;
      src += count;
      column += count;
      if (column === stride + 1) column = 0;
    }
    // Reduce Adler-32 once per block. Both sums stay exact JS integers.
    for (let i = limit - size; i < limit; i++) { a += out[i]; b += a; }
    a %= 65521;
    b %= 65521;
  }
  view.setUint32(pos, (b << 16) | a);
  pos += 4;
  end();
  begin('IEND', 0);
  end();
  return out.buffer;
}
module.exports = {pngRGBA};
