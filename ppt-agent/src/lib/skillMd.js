// SKILL.md 文本 ↔ 表单字段（界面用；校验与写文件由后端 skillstore 负责）
const unq = (v) => { v = String(v || '').trim(); if (/^".*"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } } return v; };
export function parseSkillText(text) {
  const src = String(text || '').replace(/\r\n/g, '\n');
  const m = src.match(/^---\n([\s\S]*?)\n---[ \t]*\n?([\s\S]*)$/);
  const fm = {}; const metadata = {}; let inMeta = false;
  for (const line of (m ? m[1] : '').split('\n')) {
    const sub = line.match(/^\s+([\w-]+)\s*:\s*(.*)$/);
    if (inMeta && sub) { metadata[sub[1]] = unq(sub[2]); continue; }
    const kv = line.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    inMeta = kv[1] === 'metadata' && !kv[2].trim();
    if (!inMeta) fm[kv[1]] = unq(kv[2]);
  }
  return {
    name: fm.name || '', description: fm.description || '', whenToUse: fm.whenToUse || '', metadata, body: (m ? m[2] : src).trim(),
    modelInvocable: !/^(true|yes|on|1)$/i.test(fm['disable-model-invocation'] || ''), userInvocable: !/^(false|no|off|0)$/i.test(fm['user-invocable'] || ''),
  };
}
export function skillText(f) {
  const q = (v) => (/[:#"'\n]|^\s|\s$|^$|^\d+(\.\d+)?$|^(on|off|yes|no|true|false)$/i.test(String(v)) ? JSON.stringify(String(v)) : String(v));
  const meta = Object.entries(f.metadata || {}).filter(([, v]) => v !== '' && v != null);
  return ['---', `name: ${f.name}`, `description: ${q(f.description)}`, ...(f.whenToUse ? [`whenToUse: ${q(f.whenToUse)}`] : []), ...(f.modelInvocable === false ? ['disable-model-invocation: true'] : []), ...(f.userInvocable === false ? ['user-invocable: false'] : []), ...(meta.length ? ['metadata:', ...meta.map(([k, v]) => `  ${k}: ${q(v)}`)] : []), '---', '', String(f.body || '').trim(), ''].join('\n');
}
