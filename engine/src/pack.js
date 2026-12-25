// 统一地图资源解包：base64(deflate-raw) → 各数据段
export async function unpack(m) {
  const bin = Uint8Array.from(atob(m.bin), (c) => c.charCodeAt(0));
  const buf = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
  const u8 = new Uint8Array(buf), sec = m.meta.sec;
  const get = (k) => sec[k] && u8.subarray(sec[k].o, sec[k].o + sec[k].n);
  const grid = (k) => {                       // 逆二维差分
    const s = sec[k]; if (!s) return null;
    const a = get(k).slice(), w = s.w, h = s.h;
    for (let j = 0; j < h; j++) for (let i = 1, o = j * w; i < w; i++) a[o + i] = (a[o + i] + a[o + i - 1]) & 255;
    for (let o = w; o < w * h; o++) a[o] = (a[o] + a[o - w]) & 255;
    return { w, h, a };
  };
  return { v: m.v, meta: m.meta, get, grid, view: (k) => new DataView(buf, sec[k].o, sec[k].n) };
}
