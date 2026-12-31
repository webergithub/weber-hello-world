// 本地技能库（v3.24）：按 DeepSeek Harness（MIT）的 skill / skill-filesystem / tool-skill 约定实现——
//   · 技能 = <根目录>/<分类>/<name>/SKILL.md（分类是一级文件夹，便于归类保存）；文件以 YAML front matter 开头：
//     必填 name（kebab-case）与 description，可选 whenToUse、metadata、disable-model-invocation、user-invocable；
//     两个开关只接受 true/false、yes/no、on/off、1/0（不分大小写），写错时整个技能跳过并记警告，不会悄悄放开。
//   · 目录（catalog）与正文分开：发现阶段只解析 front matter 得到摘要，每次加载都重新读取文件，所以改了正文不需要缓存失效。
//   · 给大模型的是目录（<available_skills> 中每行 `name`: description）+ `skill` 工具，模型按需用准确的名字加载；
//     加载结果为 <skill_content name="…"><skill_instructions>正文</skill_instructions></skill_content>。
//     用户直接指定的技能不经工具，直接把 <skill_content> 放进对话（与 DSH 中用户调用技能相同）。
//   · disable-model-invocation: true 的技能不进模型目录、模型不能加载（用户仍可直接指定）；user-invocable: false 的不在界面上供用户选择。
// 内置技能写在代码里（provider = builtin）。v3.33 起可以修改：修改后的内容存为 <root>/<分类>/<同名>/SKILL.md，
//   加载时覆盖代码中的那一份（builtin: true, modified: true）；名字不能改（改名请复制），删掉覆盖文件 = 恢复内置。
const fs = require('fs');
const path = require('path');

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BOOL = { true: true, yes: true, on: true, 1: true, false: false, no: false, off: false, 0: false };

const unquote = (v) => {
  v = String(v == null ? '' : v).trim();
  if (/^".*"$/.test(v)) { try { return JSON.parse(v); } catch { return v.slice(1, -1); } }
  if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  return v;
};
const quote = (v) => {
  const s = String(v == null ? '' : v);
  return !s || /^[\s\-?:,[\]{}#&*!|>'"%@`]|[:#]\s|\s$|^(true|false|yes|no|on|off|null|~|\d+(\.\d+)?)$/i.test(s) || /[\n\r]/.test(s) ? JSON.stringify(s) : s;
};

/** 解析 SKILL.md：front matter（一层键值 + metadata 下一层键值）+ 正文 */
function parseSkillMd(text) {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const m = src.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/);
  if (!m) return { ok: false, error: '缺少 front matter（文件要以 --- 开头的 name / description 段开始）', body: src.trim() };
  const fm = {}; const metadata = {};
  let inMeta = false;
  for (const line of m[1].split('\n')) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const sub = line.match(/^\s+([\w-]+)\s*:\s*(.*)$/);
    if (inMeta && sub) { metadata[sub[1]] = unquote(sub[2]); continue; }
    const kv = line.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    inMeta = kv[1] === 'metadata' && !kv[2].trim();
    if (!inMeta) fm[kv[1]] = unquote(kv[2]);
  }
  return { ok: true, fm, metadata, body: m[2].trim() };
}

/** 校验并整理为技能定义；不合法时返回 { error } */
function toSkill(parsed, extra = {}) {
  if (!parsed.ok) return { error: parsed.error };
  const { fm, metadata, body } = parsed;
  const name = String(fm.name || '').trim();
  if (!NAME_RE.test(name) || name.length > 64) return { error: `name「${name}」不合法：只能用小写字母、数字和连字符（kebab-case），最多 64 个字符` };
  const description = String(fm.description || '').trim();
  if (!description) return { error: 'description 不能为空' };
  const flag = (k, dflt) => {
    if (!(k in fm) || fm[k] === '') return { v: dflt };
    const v = BOOL[String(fm[k]).toLowerCase()];
    return v === undefined ? { error: `${k} 的值「${fm[k]}」不合法（只能是 true/false、yes/no、on/off、1/0）` } : { v };
  };
  const dmi = flag('disable-model-invocation', false); const ui = flag('user-invocable', true);
  if (dmi.error) return { error: dmi.error };
  if (ui.error) return { error: ui.error };
  return { name, description, whenToUse: String(fm.whenToUse || '').trim(), metadata, body, modelInvocable: !dmi.v, userInvocable: ui.v, ...extra };
}

/** 由技能定义生成 SKILL.md 文本 */
function skillMd(s) {
  const lines = ['---', `name: ${s.name}`, `description: ${quote(s.description)}`];
  if (s.whenToUse) lines.push(`whenToUse: ${quote(s.whenToUse)}`);
  if (s.modelInvocable === false) lines.push('disable-model-invocation: true');
  if (s.userInvocable === false) lines.push('user-invocable: false');
  const meta = Object.entries(s.metadata || {}).filter(([, v]) => v !== '' && v != null);
  if (meta.length) { lines.push('metadata:'); for (const [k, v] of meta) lines.push(`  ${k}: ${quote(v)}`); }
  lines.push('---', '', String(s.body || '').trim(), '');
  return lines.join('\n');
}

const escText = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
const escAttr = (s) => escText(s).replace(/"/g, '&quot;');
const catalogDesc = (s, max = 240) => { const t = String(s.description || '').replace(/\s+/g, ' ').trim() + (s.whenToUse ? `（适用：${String(s.whenToUse).replace(/\s+/g, ' ').trim()}）` : ''); return t.length > max ? t.slice(0, max - 1) + '…' : t; };

/** 模型看到的技能目录（DSH tool-skill 的 renderCatalogMessage 格式） */
function renderCatalog(skills) {
  return [
    '<system-reminder>',
    skills.length ? 'A skill is a reusable set of task-specific instructions. The following skills are available in this session:' : 'No skills could be confirmed in this discovery attempt.',
    '',
    '<available_skills>',
    ...skills.map((s) => `- \`${s.name}\`: ${escText(catalogDesc(s))}`),
    '</available_skills>',
    '',
    skills.length
      ? "If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded."
      : 'Wait for an updated catalog before calling the `skill` tool. Do not infer skill instructions from an empty catalog.',
    'A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.',
    '</system-reminder>',
  ].join('\n');
}
/** 加载后的技能内容（DSH skill 的 renderSkillContent 格式） */
function renderSkillContent(s) {
  return [
    `<skill_content name="${escAttr(s.name)}">`,
    '<skill_resources>',
    s.dir ? `Base directory for this skill: ${s.dir}` : `Resources for this skill are managed by provider "${escText(s.provider || 'builtin')}".`,
    'Load referenced resources only as needed.',
    '</skill_resources>',
    '',
    '<skill_instructions>',
    s.body,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n');
}
/** `skill` 工具的声明（与 DSH tool-skill 相同的名字、说明与参数） */
const SKILL_TOOL = {
  name: 'skill',
  description: 'Load the full instructions for a skill. Call it before acting on a task that names or clearly matches a skill in the session skill catalog.',
  inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'The exact skill name from the available skills list.' } }, required: ['name'], additionalProperties: false },
};

const safeCat = (c) => String(c || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/^\.+/, '').trim().slice(0, 40) || '未分类';

/** 技能文件的文本：.md（SKILL.md）或 .skill / .zip（其中的 SKILL.md） */
async function skillFileText(file) {
  if (!/\.(skill|zip)$/i.test(file)) return fs.readFileSync(file, 'utf8');
  const zip = await require('../base/zip').openZip(file);
  try {
    const n = zip.names().find((x) => /(^|\/)SKILL\.md$/i.test(x));
    if (!n) throw new Error('压缩包中没有 SKILL.md');
    return await zip.text(n);
  } finally { zip.close(); }
}

class SkillStore {
  /** root：本地技能根目录；builtin：[{ category, text }]（内置技能的 SKILL.md 文本）；log：{ warn } */
  constructor({ root, builtin = [], log = null }) {
    this.root = root; this.log = log;
    this.builtin = builtin.map((b) => { const s = toSkill(parseSkillMd(b.text), { category: b.category, provider: 'builtin', builtin: true, dir: null, path: null }); if (s.error) throw new Error(`内置技能有误：${s.error}`); return s; });
  }

  /** 扫描：内置 + <root>/<分类>/<name>/SKILL.md；与内置同名的文件 = 用户修改过的内置技能（写错时仍用原来的内置并列入 bad） */
  scan() {
    const out = [...this.builtin]; const bad = [];
    const seen = new Set(out.map((s) => s.name));
    let cats = [];
    try { cats = fs.readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort(); } catch { /* 还没有本地技能 */ }
    for (const cat of cats) {
      let names = [];
      try { names = fs.readdirSync(path.join(this.root, cat), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { continue; }
      for (const dn of names) {
        const file = path.join(this.root, cat, dn, 'SKILL.md');
        if (!fs.existsSync(file)) continue;
        let s;
        try { const st = fs.statSync(file); s = toSkill(parseSkillMd(fs.readFileSync(file, 'utf8')), { category: cat, provider: 'filesystem', builtin: false, dir: path.dirname(file), path: file, mtime: Math.round(st.mtimeMs) }); } catch (e) { s = { error: e.message }; }
        if (!s.error) {
          const i = out.findIndex((x) => x.name === s.name && x.builtin && !x.modified);
          if (i >= 0) { out[i] = { ...s, builtin: true, modified: true }; continue; }
        }
        if (!s.error && seen.has(s.name)) s = { error: `与已有技能「${s.name}」重名` };
        if (s.error) { bad.push({ path: file, category: cat, error: s.error }); if (this.log) this.log.warn(`[技能] 跳过 ${file}：${s.error}`); continue; }
        seen.add(s.name); out.push(s);
      }
    }
    return { skills: out, bad };
  }
  list() { return this.scan().skills; }
  /** 给模型的目录：只含允许模型调用的技能，按名字排序 */
  modelCatalog() { return this.list().filter((s) => s.modelInvocable).sort((a, b) => (a.name < b.name ? -1 : 1)); }
  /** 加载（每次重新读取文件）；forModel = 模型经 skill 工具加载时，不允许加载 disable-model-invocation 的技能 */
  load(name, { forModel = false } = {}) {
    const s = this.list().find((x) => x.name === name);
    if (!s) return null;
    if (forModel && !s.modelInvocable) return null;
    return s;
  }
  categories() { const set = new Set(this.list().filter((s) => !s.builtin || s.modified).map((s) => s.category)); try { for (const d of fs.readdirSync(this.root, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) set.add(d.name); } catch { /* ignore */ } return [...set].sort(); }

  isBuiltin(name) { return this.builtin.some((b) => b.name === name); }
  /** 保存：text = 完整 SKILL.md；category = 分类；orig = 修改前的名字（改名 / 换分类时删除旧的文件夹）；orig 为内置技能时存为覆盖文件 */
  save({ text, category, orig = null }) {
    const s = toSkill(parseSkillMd(text));
    if (s.error) throw new Error(s.error);
    if (!String(s.body || '').trim()) throw new Error('技能正文不能为空');
    const all = this.list();
    if (this.isBuiltin(orig) && s.name !== orig) throw new Error(`内置技能的标识「${orig}」不能改，需要另外一个请先复制`);
    if (this.isBuiltin(s.name) && orig !== s.name) throw new Error(`「${s.name}」是内置技能的名字，请换一个`);
    if (s.name !== orig && all.some((x) => x.name === s.name)) throw new Error(`已经有名为「${s.name}」的技能`);
    const cat = safeCat(category);
    const dir = path.join(this.root, cat, s.name);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.SKILL.md.${process.pid}.tmp`);
    fs.writeFileSync(tmp, skillMd(s), 'utf8');
    fs.renameSync(tmp, path.join(dir, 'SKILL.md'));
    const old = orig && all.find((x) => x.name === orig && x.dir);
    if (old && old.dir && path.resolve(old.dir) !== path.resolve(dir)) this.removeDir(old.dir);
    return this.load(s.name);
  }
  /** 只删除技能自己的文件夹（必须在根目录之内），分类文件夹空了一并删除 */
  removeDir(dir) {
    const r = path.resolve(this.root) + path.sep;
    if (!path.resolve(dir).startsWith(r)) throw new Error('路径不在技能目录中');
    fs.rmSync(dir, { recursive: true, force: true });
    const cat = path.dirname(dir);
    try { if (path.resolve(cat).startsWith(r) && !fs.readdirSync(cat).length) fs.rmdirSync(cat); } catch { /* ignore */ }
  }
  remove(name) {
    const s = this.list().find((x) => x.name === name);
    if (!s) throw new Error('技能不存在');
    if (!s.dir) throw new Error('内置技能不能删除');
    this.removeDir(s.dir); // 修改过的内置技能：删掉修改 = 恢复内置
  }
  /** 复制（内置或自定义）为新的自定义技能：名字加 -copy、-copy-2… */
  copy(name, category) {
    const s = this.load(name);
    if (!s) throw new Error('技能不存在');
    const names = new Set(this.list().map((x) => x.name));
    let n = `${s.name}-copy`.slice(0, 60); let k = 2;
    while (names.has(n)) n = `${s.name}-copy-${k++}`.slice(0, 64);
    const meta = { ...(s.metadata || {}) };
    if (meta.title) meta.title = `${meta.title}（副本）`;
    return this.save({ text: skillMd({ ...s, name: n, metadata: meta }), category: category || (s.builtin ? (s.metadata && s.metadata.kind === 'style' ? '视觉风格' : '我的技能') : s.category) });
  }
  /** 导入（见 skillFileText）；重名时自动加后缀 */
  async importFile(file, category) {
    const text = await skillFileText(file);
    const p = toSkill(parseSkillMd(text));
    if (p.error) throw new Error(`导入失败：${p.error}`);
    const names = new Set(this.list().map((x) => x.name));
    let n = p.name; let k = 2;
    while (names.has(n)) n = `${p.name}-${k++}`;
    return this.save({ text: skillMd({ ...p, name: n }), category: category || p.metadata.category || '导入' });
  }
}

/**
 * 技能的管理动作（工作模式与讲解词共用，混入各自的类）：查看 / 保存 / 复制 / 导入 / 删除 / 恢复内置；删掉与恢复前的内容都进回收站。
 * 使用的类提供 skillSpec() → { store, kind（回收站类型）, tag（日志前缀）, view(技能)（界面用的摘要）, list()（删除后返回）,
 *   check(技能)（保存前检查）, renamed(旧名, 新名), removed(名字) }，后三个可省略。
 */
const skillActions = {
  skillGet(name) {
    const { store, view } = this.skillSpec(); const s = store.load(name);
    if (!s) throw new Error('技能不存在');
    return { ...view(s), text: skillMd(s), body: s.body, metadata: s.metadata, userInvocable: s.userInvocable };
  },
  skillSave({ text, category, orig = null } = {}) {
    const { store, tag, check, renamed } = this.skillSpec();
    const next = toSkill(parseSkillMd(text));
    if (!next.error && check) check(next);
    const s = store.save({ text, category, orig });
    if (orig && orig !== s.name && renamed) renamed(orig, s.name);
    this.svc.log.info(`${tag} 保存技能 ${s.category}/${s.name}${s.builtin ? '（内置，已修改）' : ''}`);
    return this.skillGet(s.name);
  },
  skillCopy(name, category) {
    const { store, tag } = this.skillSpec(); const s = store.copy(name, category);
    this.svc.log.info(`${tag} 复制技能 ${name} → ${s.category}/${s.name}`);
    return this.skillGet(s.name);
  },
  async skillImport(file, category) {
    const { store, tag } = this.skillSpec(); const s = await store.importFile(file, category);
    this.svc.log.info(`${tag} 导入技能 ${file} → ${s.category}/${s.name}`);
    return this.skillGet(s.name);
  },
  skillDelete(name) {
    const { store, tag, removed, list } = this.skillSpec(); const s = store.load(name);
    if (!s) throw new Error('技能不存在');
    if (s.builtin) throw new Error('内置技能不能删除');
    this.skillToTrash(s, '');
    if (removed) removed(name);
    this.svc.log.info(`${tag} 删除技能 ${name}`);
    return list();
  },
  /** 恢复内置：把修改过的内容移到回收站，重新使用程序自带的版本 */
  skillRestore(name) {
    const { store, tag } = this.skillSpec(); const s = store.load(name);
    if (!s || !s.builtin) throw new Error('只有内置技能可以恢复');
    if (s.modified) { this.skillToTrash(s, '，修改过的内置技能'); this.svc.log.info(`${tag} 恢复内置技能 ${name}`); }
    return this.skillGet(name);
  },
  skillToTrash(s, note) {
    const { store, kind, view } = this.skillSpec();
    this.svc.trash.put({ kind, title: `${view(s).title}（${s.name}${note}）`, detail: `分类：${s.category}`, files: [s.dir] });
    store.removeDir(s.dir); // 技能文件夹已移走，这里只清理空的分类文件夹
  },
};

module.exports = { SkillStore, skillActions, skillFileText, parseSkillMd, toSkill, skillMd, renderCatalog, renderSkillContent, SKILL_TOOL, NAME_RE, safeCat };
