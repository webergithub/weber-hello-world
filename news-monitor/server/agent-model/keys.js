'use strict';
// agent-model · API Key 加密保存：有 Electron safeStorage（Windows DPAPI / macOS 钥匙串 / Linux libsecret）时加密为 "safe:"，
// 否则只做编码 "b64:"（测试或不支持加密的环境）。明文 Key 只在内存中短暂出现，配置文件、界面、日志都不出现明文。
function seal(box, plain) {
  plain = String(plain || '').trim();
  if (!plain) return '';
  try { if (box && box.isEncryptionAvailable()) return 'safe:' + box.encryptString(plain).toString('base64'); } catch { /* fall through */ }
  return 'b64:' + Buffer.from(plain, 'utf8').toString('base64');
}
function unseal(box, enc) {
  if (!enc) return '';
  try {
    if (enc.startsWith('safe:')) return box ? box.decryptString(Buffer.from(enc.slice(5), 'base64')) : '';
    if (enc.startsWith('b64:')) return Buffer.from(enc.slice(4), 'base64').toString('utf8');
  } catch { /* ignore */ }
  return '';
}
module.exports = { seal, unseal };
