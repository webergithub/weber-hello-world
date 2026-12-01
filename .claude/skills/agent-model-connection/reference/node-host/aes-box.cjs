'use strict';
// agent-model 宿主扩展 · AES 加密盒：给没有 Electron safeStorage 的进程（Node 后台服务、Electron 子进程）用。
// 与 safeStorage 同接口（isEncryptionAvailable / encryptString / decryptString），直接赋给 conn.box，
// keys.js 照常输出 "safe:" 前缀。主密钥（32 字节 hex）由宿主提供：桌面版由主进程用 safeStorage
// 保护后通过环境变量传入；否则保存在数据目录下仅本人可读的文件里。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function createAesBox({ masterKey, keyFile } = {}) {
  let key;
  if (masterKey && /^[0-9a-f]{64}$/i.test(masterKey)) key = Buffer.from(masterKey, 'hex');
  else if (keyFile) {
    if (!fs.existsSync(keyFile)) { fs.mkdirSync(path.dirname(keyFile), { recursive: true }); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
    key = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex');
  } else throw new Error('createAesBox: 需要 masterKey 或 keyFile');
  return {
    isEncryptionAvailable: () => true,
    encryptString(plain) {
      const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), data]);
    },
    decryptString(buf) {
      const b = Buffer.from(buf); const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
  };
}
module.exports = { createAesBox };
