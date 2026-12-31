'use strict';
// 本地资源协议 ppta://（只读）：截图 thumb、页面图片 media、PDF 原文件 src、pdf.js 的字符映射与字体 pdfjs
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { net, protocol } = require('electron');
const ctx = require('./ctx');

const MEDIA_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const none = () => new Response('not found', { status: 404 });
const sendFile = (p) => net.fetch(pathToFileURL(p).toString());

/** 必须在程序就绪之前调用 */
const register = () => protocol.registerSchemesAsPrivileged([{ scheme: 'ppta', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

const HOSTS = {
  // 中文 PDF 需要 cMap：ppta://pdfjs/cmaps/...、ppta://pdfjs/standard_fonts/...
  pdfjs(name) {
    const root = path.dirname(path.dirname(require.resolve('pdfjs-dist/build/pdf.mjs')));
    const rel = name.replace(/^\/+/, ''), p = path.normalize(path.join(root, rel));
    if (!/^(cmaps|standard_fonts|wasm|iccs)[\\/]/.test(rel) || !p.startsWith(root) || !fs.existsSync(p)) return none();
    return new Response(fs.readFileSync(p), { headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } });
  },
  // PDF 原文件：ppta://src/<文件 id>，只提供资料库中 PDF 类型的文件
  src(name) {
    const f = ctx.service.store.getFile(Number(name.replace(/^\//, '')));
    return !f || f.kind !== 'pdf' || !fs.existsSync(f.path) ? none() : sendFile(f.path);
  },
  thumb: (name) => cached(ctx.service.thumbDir, name) || none(),
  // 页面图片不再复制到数据目录：按“文件 key / 部件路径”直接从原 PPT / Word 中读取
  async media(name) {
    const hit = cached(ctx.service.mediaDir, name); if (hit) return hit;
    const [, key, part] = name.split('/');
    if (!key || !part) return none();
    const buf = await ctx.service.readMedia(key, part).catch(() => null);
    return buf ? new Response(buf, { headers: { 'content-type': MEDIA_TYPES[path.extname(part).toLowerCase()] || 'application/octet-stream', 'cache-control': 'max-age=3600' } }) : none();
  },
};
/** 数据目录中的文件；超出目录范围的一律不给 */
function cached(base, name) {
  const p = path.normalize(path.join(base, name));
  if (!p.startsWith(base)) return none();
  return fs.existsSync(p) ? sendFile(p) : null;
}

/** ready：资料库打开后才能取文件，先到的请求等着 */
function serve(ready) {
  protocol.handle('ppta', async (req) => {
    await ready;
    const u = new URL(req.url);
    return Object.prototype.hasOwnProperty.call(HOSTS, u.host) ? HOSTS[u.host](decodeURIComponent(u.pathname)) : none();
  });
}

module.exports = { register, serve };
