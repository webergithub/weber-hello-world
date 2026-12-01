// agent-model-connection · encrypted key store.
// AES-256-GCM. The master key comes from the host (Electron passes one protected by the OS
// keychain / DPAPI through safeStorage as MC_MASTER_KEY); without it a local key file
// with owner-only permissions is used. Keys are never returned to the UI.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createSecretStore({ file, masterKey = process.env.MC_MASTER_KEY, keyFile }) {
  let key;
  if (masterKey && /^[0-9a-f]{64}$/i.test(masterKey)) key = Buffer.from(masterKey, 'hex');
  else {
    const kf = keyFile || path.join(path.dirname(file), '.mc-master.key');
    if (!fs.existsSync(kf)) fs.writeFileSync(kf, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    key = Buffer.from(fs.readFileSync(kf, 'utf8').trim(), 'hex');
  }
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
  const write = (o) => fs.writeFileSync(file, JSON.stringify(o, null, 1), { mode: 0o600 });
  const enc = (plain) => {
    const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
  };
  const dec = (s) => {
    const [v, iv, tag, data] = String(s).split(':'); if (v !== 'v1') return '';
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64')); d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
  };
  return {
    has: (name) => !!read()[name],
    get(name) { const v = read()[name]; if (!v) return ''; try { return dec(v); } catch { return ''; } },
    set(name, value) { const o = read(); if (value) o[name] = enc(value); else delete o[name]; write(o); },
    /** true when stored keys can be decrypted with the current master key */
    healthy() { const o = read(); return Object.values(o).every((v) => { try { dec(v); return true; } catch { return false; } }); },
  };
}
