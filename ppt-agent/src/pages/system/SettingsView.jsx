import React, { useEffect, useRef, useState } from 'react';
import { restoreNotices, dismissedCount } from '../../ui/Notice';
import { api } from '../../lib/api';
import { isActive } from '../../lib/format';
import { useApp } from '../../app/ctx';
import KeymapEditor from './KeymapEditor';
import WatchSettings from '../collect/WatchSettings';
import PluginSettings from '../refine/PluginSettings';
import OfficeProcs from './OfficeProcs';
import PerfSettings from './PerfSettings';
import PptAgentSettings from '../refine/PptAgentSettings';
import GlossarySettings from '../organize/GlossarySettings';
import WorkSettings from '../make/WorkSettings';
import { LANG_NAMES } from '../viewer/Panels';
import { NotesGenSettings } from '../deliver/NotesGen';
import MenuLayoutEditor from './MenuLayoutEditor';
import RefreshBar from '../../ui/RefreshBar';
import { WaitBtn, WaitTip, firstWait, jobWait, pending, useJobs, usePending } from '../../ui/waits';
import { usePageData } from '../../lib/usePageData';

// 设置（v3.21）：左侧固定的导航卡片列出全部条目（图标列 + 文字列对齐），右侧一页滚动；当前条目随滚动高亮，点击平滑滚动
export const SET_SECS = [
  ['types', '📄', '解析文档类型', '常规'], ['startup', '🚀', '开机启动与后台处理', '常规'], ['watch', '⏰', '定时监测更新', '常规'], ['perf', '⚡', '资源与优先级', '常规'], ['procs', '🧹', '后台 Office 进程', '常规'],
  ['thumbs', '🖼', '页面截图', '常规'], ['maint', '🛠', '相似分组与维护', '常规'], ['langs', '🌐', '讲解词小语种', '常规'],
  ['theme', '🎨', '界面主题', '界面'], ['menu', '🧭', '菜单布局', '界面'], ['keys', '⌨️', '快捷键与滚轮', '界面'], ['close', '🚪', '关闭窗口时', '界面'], ['notices', '🔔', '已关闭的提示栏', '界面'],
  ['mail', '✉', '反馈邮件', '反馈'], ['agent', '🤖', 'PPT_Agent', '大模型'], ['plugin', '📜', 'AI 调用脚本', '大模型'], ['wikiwork', '🧰', 'LLMWiki 工作模式', '大模型'], ['notesgen', '🧩', '讲解词生成', '大模型'], ['glossary', '📖', '词条', '词条'],
  ['datadir', '💾', '数据保存目录', '数据'], ['data', '🗄', '数据', '数据'],
];
// 旧的 focus 名称 → 条目
const FOCUS_SEC = { split: 'perf', ai: 'agent', general: 'types', ui: 'theme', datadir: 'datadir' };
const LAST = { sec: null, top: 0 };
const topOf = (box, el) => el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;

const fmtGB = (n) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : `${Math.round((n || 0) / 1048576)} MB`);

// 图形加速（v3.40.1）：保存在 bootstrap.json，重启后生效
function GpuSwitch() {
  const app = useApp();
  const [st, setSt] = useState(null);
  useEffect(() => { api.gpuInfo().then(setSt).catch(() => {}); }, []);
  if (!st) return null;
  return <label className="chk"><input type="checkbox" checked={st.on} onChange={(e) => api.gpuSet(e.target.checked).then((r) => { setSt(r); app.toast('重启后生效'); }).catch((x) => app.toast(x.message, 'error'))} /> 使用图形加速</label>;
}

// 开机启动（v3.28）：登记在系统中（主进程 autoStartInfo / autoStartSet），不在 config 中
function AutoStart() {
  const app = useApp();
  const [st, setSt] = useState(null);
  useEffect(() => { api.autoStartInfo().then(setSt).catch(() => {}); }, []);
  if (!st) return null;
  const put = async (patch, msg) => { const prev = st; setSt({ ...st, ...patch }); try { setSt(await api.autoStartSet(patch)); if (msg) app.toast(msg); } catch (e) { setSt(prev); app.toast(e.message, 'error'); } };
  return (
    <div className="autostart" data-autostart>
      <label className="chk"><input type="checkbox" disabled={!st.supported} checked={!!st.enabled} onChange={(e) => put({ enabled: e.target.checked }, e.target.checked ? '已设置为开机时自动启动' : '已取消开机启动')} /> 开机时自动启动{!st.supported ? <span className="tag small">当前运行方式不支持</span> : null}</label>
      <label className="chk sub"><input type="checkbox" disabled={!st.supported || !st.enabled} checked={!!st.hidden} onChange={(e) => put({ hidden: e.target.checked })} /> 开机启动时最小化到右下角图标栏</label>
      {st.supported && st.enabled ? <div className="muted small mono-path" title={st.exe}>{st.exe}</div> : null}
    </div>
  );
}

const NO_ROWS = [];
export default function SettingsView({ focus }) {
  const app = useApp();
  // 切换数据目录会重启程序：有任务在进行时不能切换（v3.39）
  const live = useJobs();
  const parsing = (app.tasks || []).find((t) => isActive(t));
  const repairing = usePending('repair');
  const dirWait = firstWait([parsing && { text: `正在解析「${parsing.name}」`, view: { type: 'tmonitor', tab: 'live', taskId: parsing.id } }, jobWait(live.find((x) => ['running', 'pausing', 'stopping'].includes(x.status)))]);
  const [closedN, setClosedN] = useState(() => dismissedCount());
  const [mailBusy, setMailBusy] = useState(false);
  // v3.34：表单直接用已读到的设置显示，其余状态先显示上次保存的
  const fb = usePageData('set.feedback', () => api.feedbackStatus(), { light: true });
  const fbSt = fb.data, setFbSt = fb.setData;
  const [cfg, setCfg] = useState(() => app.config || null);
  const en = usePageData('set.engines', () => api.engines(false), { light: true });
  const eng = en.data, setEng = en.setData;
  const stats = usePageData('stats', () => api.stats(), { light: true }).data;
  const types = usePageData('set.types', () => api.docTypes(), { light: true }).data || NO_ROWS;
  const di = usePageData('set.datadir', () => api.dataDirInfo(), { light: true });
  const dd = di.data, setDd = di.setData;
  const llmForm = useRef(null); // 大模型设置表单里没保存的内容，由“保存设置”一起保存
  const [newDir, setNewDir] = useState('');
  useEffect(() => { if (!cfg) api.getConfig().then(setCfg); }, []);
  // 导航：focus 定位到条目；滚动时高亮当前条目（scroll spy），点击后保持高亮直到用户再次滚动
  const bodyRef = useRef(null);
  const [cur, setCur] = useState(() => FOCUS_SEC[focus] || focus || LAST.sec || 'types');
  const lock = useRef(null);
  const userMoved = useRef(false); // 用户自己滚动 / 点击后不再自动对齐
  const secs = SET_SECS.filter(([k]) => k !== 'procs' || (eng && eng.procsCheck));
  const goSec = (k, smooth = true) => {
    const box = bodyRef.current; const el = box && box.querySelector(`[data-sec="${k}"]`);
    setCur(k); LAST.sec = k;
    if (!el) return;
    const top = Math.max(0, Math.min(topOf(box, el) - 8, box.scrollHeight - box.clientHeight));
    lock.current = { top, until: Date.now() + 2500 }; // 平滑滚动到位（或滚不到那么远）之前不跟随滚动改高亮
    box.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  };
  useEffect(() => {
    if (!cfg) return undefined;
    const k = FOCUS_SEC[focus] || focus;
    if (!(k && SET_SECS.some(([x]) => x === k))) { if (bodyRef.current && LAST.top) bodyRef.current.scrollTop = LAST.top; return undefined; }
    goSec(k, false);
    // 上方的设置块异步加载后会变高（v3.22）：用户没有滚动时重新对齐到目标条目
    const realign = () => { const box = bodyRef.current; const el = box && box.querySelector(`[data-sec="${k}"]`); if (!el || userMoved.current) return; const top = Math.max(0, Math.min(topOf(box, el) - 8, box.scrollHeight - box.clientHeight)); if (Math.abs(top - box.scrollTop) > 4) { lock.current = { top, until: Date.now() + 2500 }; box.scrollTop = top; setCur(k); LAST.sec = k; } };
    userMoved.current = false;
    const ts = [250, 700, 1500].map((ms) => setTimeout(realign, ms));
    return () => ts.forEach(clearTimeout);
  }, [!!cfg, focus]);
  const onScroll = () => {
    const box = bodyRef.current; if (!box) return;
    LAST.top = box.scrollTop;
    const L = lock.current;
    if (L) {
      const near = Math.abs(box.scrollTop - L.top) <= 2;
      if (!L.reached) { if (near) L.reached = true; if (near || Date.now() < L.until) return; }
      else if (near) return; // 已滚到位：保持点击的条目高亮（页面滚不到那么远时也一样），用户再滚动才重新跟随
      lock.current = null;
    }
    let k = null;
    for (const el of box.querySelectorAll('[data-sec]')) { if (topOf(box, el) - box.scrollTop <= 60) k = el.dataset.sec; else break; }
    if (k && k !== cur) { setCur(k); LAST.sec = k; }
  };
  if (!cfg) return null;
  const sec = (k) => ({ 'data-sec': k, className: focus === k ? 'flash-sec' : '' });
  const set = (patch) => setCfg({ ...cfg, ...patch });
  // 只提交在这一页改过的项（v4.9）：整份提交会用打开页面时的旧内容盖掉别处刚保存的设置
  const save = async () => {
    try {
      if (llmForm.current) await llmForm.current();
      const base = app.config || {}; const c = await api.setConfig(Object.fromEntries(Object.entries(cfg).filter(([k, v]) => k !== 'pptAgent' && k !== 'ai' && JSON.stringify(v) !== JSON.stringify(base[k]))));
      setCfg(c); app.setConfig(c); app.toast('设置已保存');
    } catch (e) { app.toast(e.message, 'error'); }
  };
  // 立即生效的小项（鼠标滚轮）：保存后同步本页状态，避免之后“保存设置”用旧值覆盖
  const saveNow = async (patch, msg) => { const c = await api.setConfig(patch); setCfg((cur) => ({ ...cur, ...patch, ...c })); app.setConfig(c); if (msg) app.toast(msg); };
  const wheel = cfg.wheel || { page: true, ctrlZoom: true };
  const mail = cfg.mail || {};
  const setM = (patch) => setCfg({ ...cfg, mail: { ...mail, ...patch } });
  return (
    <div className="view">
      <div className="view-head"><div className="vh-title">⚙️ 设置</div><div className="spacer" /><RefreshBar /><button className="btn primary" onClick={save}>保存设置</button></div>
      <div className="settings-wrap">
      <nav className="set-nav">
        {secs.map(([k, icon, label, group], i) => <React.Fragment key={k}>
          {(i === 0 || secs[i - 1][3] !== group) && <div className="sn-group">{group}</div>}
          <button className={`sn-item ${cur === k ? 'on' : ''}`} data-nav={k} onClick={() => goSec(k)}><span className="sn-ic">{icon}</span><span className="sn-tx">{label}</span></button>
        </React.Fragment>)}
      </nav>
      <div className="tab-body scroll pad settings" ref={bodyRef} onScroll={onScroll} onWheel={() => { userMoved.current = true; if (lock.current && lock.current.reached) lock.current = null; }} onMouseDown={() => { userMoved.current = true; }} onKeyDown={() => { userMoved.current = true; }}>
        <section {...sec('types')}>
          <h3>解析文档类型（多选）</h3>
          <p className="muted">选择要扫描、解析和检索的文档类型。修改后对之后开始的解析任务生效；已解析的文档仍可检索。</p>
          <div className="row wrap">
            {types.map((t) => {
              const on = (cfg.docTypes || []).includes(t.key);
              return (
                <label key={t.key} className={`type-chip ${on ? 'on' : ''}`}>
                  <input type="checkbox" checked={on} onChange={() => {
                    const next = on ? cfg.docTypes.filter((k) => k !== t.key) : [...(cfg.docTypes || []), t.key];
                    if (!next.length) { app.toast('至少保留一种文档类型', 'error'); return; }
                    set({ docTypes: next });
                  }} />
                  <b>{t.label}</b> <span className="muted small">{t.exts.join(' ')}</span>
                </label>
              );
            })}
          </div>
        </section>
        <section {...sec('startup')}>
          <h3>开机启动与后台处理</h3>
          <AutoStart />
          <GpuSwitch />
          <label className="chk"><input type="checkbox" checked={!!(cfg.startup || {}).autoProcess} onChange={(e) => saveNow({ startup: { autoProcess: e.target.checked } }, e.target.checked ? '下次启动后自动继续后台处理' : '启动时不自动处理文档')} /> 启动后自动继续后台处理</label>
          <div className="row"><button className="btn" onClick={async () => { try { await api.computeRelationsNow(); app.toast('正在后台计算页面关联', 'info', { label: '查看运行日志', link: { type: 'view', view: { type: 'logs' } } }); } catch (e) { app.toast(e.message, 'error'); } }}>🔗 补算页面关联</button></div>
        </section>
        <section {...sec('watch')}>
          <h3>定时监测更新（增量解析）</h3>
          <p className="muted">对开启监测的任务（如“本机全部文档”），每天在设定的时间自动重新扫描：新增的文档自动解析入库，修改过的文档重新解析并替换旧结果，原文件已删除的移入回收站（仅移出资料库，可还原），未变化的直接跳过。需要程序在运行（可最小化到右下角图标栏）。修改立即生效。</p>
          <WatchSettings />
        </section>
        <section {...sec('perf')}>
          <h3>资源与优先级</h3>
          <PerfSettings />
        </section>
        {eng && eng.procsCheck ? (
          <section {...sec('procs')}>
            <h3>后台 Word / PowerPoint 进程</h3>
            <OfficeProcs />
          </section>
        ) : null}
        <section {...sec('thumbs')}>
          <h3>页面截图（PPT 原始页预览）</h3>
          <p className="muted">优先使用 PowerPoint 导出每页截图（保真度最高），其次 LibreOffice；均不可用时使用内置版式渲染。截图也会用于更准确地判断黑底/白底。</p>
          <div className="row"><label>截图引擎</label>
            <select className="input" value={cfg.thumbnails} onChange={(e) => set({ thumbnails: e.target.value })}>
              <option value="auto">自动（PowerPoint → LibreOffice）</option><option value="powerpoint">仅 PowerPoint</option><option value="libreoffice">仅 LibreOffice</option><option value="off">关闭（只用内置渲染，速度最快）</option>
            </select>
          </div>
          <div className="row"><label>截图宽度</label><input className="input" type="number" value={cfg.thumbWidth} onChange={(e) => set({ thumbWidth: Number(e.target.value) || 1280 })} /></div>
          {eng && <div className="engines">
            <span className={`tag ${eng.powerpoint ? 'ok' : ''}`}>PowerPoint：{eng.powerpoint ? '可用' : '未检测到'}</span>
            <span className={`tag ${eng.soffice ? 'ok' : ''}`}>LibreOffice：{eng.soffice || '未检测到'}</span>
            <span className={`tag ${eng.ffmpeg ? 'ok' : ''}`}>ffmpeg（仅提取字幕流）：{eng.ffmpeg || '未检测到'}</span>
            <button className="btn tiny" onClick={() => api.engines(true).then(setEng)}>重新检测</button>
          </div>}
        </section>
        <section {...sec('maint')}>
          <h3>相似分组与维护</h3>
          <div className="row"><label>内容相似阈值</label><input className="input" type="number" step="0.01" min="0.5" max="0.99" value={cfg.similarityThreshold} onChange={(e) => set({ similarityThreshold: Number(e.target.value) })} /></div>
          <div className="row"><label /><button className="btn" onClick={async () => { await save(); await api.rebuild(); app.bump(); app.toast('已重新计算标签、分组与黑白底对应关系'); }}>重新计算标签 / 分组 / 黑白底对应</button></div>
                  <div className="row"><label /><WaitBtn className="btn" waits={repairing} onClick={async () => { try { const r = await pending('repair', '正在检查并修复', () => api.repairText()); app.bump(); app.toast(r.files || r.slides ? `已修复乱码：文件名 / 标题 / 作者 ${r.files} 个，页面文字 ${r.slides} 页` : `检查了 ${r.checked} 个文档，没有发现乱码`); } catch (e) { app.toast(e.message, 'error'); } }}>🔤 修复乱码文字</WaitBtn></div>
        </section>
          <section {...sec('langs')}>
            <h3>讲解词小语种</h3>
            <div className="row wrap">{Object.entries(LANG_NAMES).filter(([k]) => k !== 'zh' && k !== 'en').map(([k, v]) => {
              const cur = Array.isArray(cfg.minorLangs) ? cfg.minorLangs : [];
              const on = cur.includes(k);
              return <label key={k} className={`type-chip small ${on ? 'on' : ''}`}><input type="checkbox" checked={on} onChange={() => { const next = on ? cur.filter((x) => x !== k) : [...cur, k]; setCfg((c) => ({ ...c, minorLangs: next })); saveNow({ minorLangs: next }, `${on ? '已移除' : '已添加'}小语种：${v}`); }} />{v}</label>;
            })}</div>
          </section>
        <section {...sec('theme')}>
          <h3>界面主题</h3>
          <div className="seg">
            {[['dark', '🌙 黑色'], ['light', '☀️ 白色'], ['system', '🖥 跟随系统']].map(([k, v]) => <button key={k} className={(cfg.uiTheme || 'system') === k ? 'on' : ''} onClick={() => { set({ uiTheme: k }); app.setTheme(k); }}>{v}</button>)}
          </div>
        </section>
        <section {...sec('menu')}>
          <h3>菜单布局</h3>
          <MenuLayoutEditor />
        </section>
        <section {...sec('keys')}>
          <h3>快捷键（逐页浏览 / 对比窗口）</h3>
          <p className="muted">每个动作可设置多个按键组合；例如选择预设“↑ ↓ 翻页 · ← → 切换文件”即可用上下键翻 PPT 页、左右键切换文件。修改立即生效。</p>
          <KeymapEditor />
          <h4>鼠标滚轮</h4>
          <label className="chk"><input type="checkbox" checked={wheel.page !== false} onChange={(e) => saveNow({ wheel: { ...wheel, page: e.target.checked } }, e.target.checked ? '已开启滚轮翻页' : '已关闭滚轮翻页')} /> 滚轮翻页（在 PPT 页面上滚动鼠标滚轮翻到上一页 / 下一页；页面放大时滚轮用于移动画面）</label>
          <label className="chk"><input type="checkbox" checked={wheel.ctrlZoom !== false} onChange={(e) => saveNow({ wheel: { ...wheel, ctrlZoom: e.target.checked } }, e.target.checked ? '已开启 Ctrl + 滚轮缩放' : '已关闭 Ctrl + 滚轮缩放')} /> Ctrl + 滚轮放大 / 缩小页面（以鼠标位置为中心无级缩放）</label>
        </section>
        <section {...sec('close')}>
          <h3>关闭窗口时</h3>
          <div className="seg">
            {[['ask', '每次询问'], ['minimize', '最小化到右下角图标栏'], ['quit', '完全退出']].map(([k, v]) => <button key={k} className={(cfg.closeAction || 'ask') === k ? 'on' : ''} onClick={() => set({ closeAction: k })}>{v}</button>)}
          </div>
          <p className="muted small">在关闭提示框中勾选“记住我的选择”会自动设置这里；改完点击右上角“保存设置”生效。</p>
        </section>
        <section {...sec('notices')}>
          <h3>已关闭的提示栏</h3>
          <div className="row"><span className="muted">已关闭 {closedN} 条提示</span><button className="btn" disabled={!closedN} onClick={() => { restoreNotices(); setClosedN(0); app.toast('已恢复显示全部关闭过的提示栏'); }}>↺ 恢复显示</button></div>
        </section>
        <section {...sec('mail')}>
          <h3>💬 反馈邮件发送设置</h3>
          <p className="muted">左下角“💬 意见反馈”会通过这里配置的发件邮箱在后台发送给开发者。应用不内置任何邮箱账号；未配置或发送失败时反馈先保存在本机，配置好后自动补发{fbSt && fbSt.queued ? `（当前待发送 ${fbSt.queued} 条）` : ''}。密码一般填写邮箱的“授权码 / 客户端专用密码”。</p>
          <div className="row"><label>SMTP 服务器</label><input className="input" value={mail.host || ''} placeholder="如 smtp.qq.com / smtp.163.com / smtp.office365.com" onChange={(e) => setM({ host: e.target.value.trim() })} />
            <label className="short">端口</label><input className="input num" type="number" value={mail.port || ''} onChange={(e) => setM({ port: Number(e.target.value) })} />
            <div className="seg small"><button className={mail.secure !== false ? 'on' : ''} onClick={() => setM({ secure: true, port: mail.port === 587 ? 465 : mail.port || 465 })}>SSL（465）</button><button className={mail.secure === false ? 'on' : ''} onClick={() => setM({ secure: false, port: mail.port === 465 ? 587 : mail.port || 587 })}>STARTTLS（587）</button></div></div>
          <div className="row"><label>账号</label><input className="input" value={mail.user || ''} placeholder="登录邮箱的账号" onChange={(e) => setM({ user: e.target.value.trim(), from: mail.from || '' })} />
            <label className="short">密码</label><input className="input" type="password" value={mail.pass || ''} placeholder="授权码" onChange={(e) => setM({ pass: e.target.value })} /></div>
          <div className="row"><label>发件地址</label><input className="input" value={mail.from || ''} placeholder="默认与账号相同" onChange={(e) => setM({ from: e.target.value.trim() })} />
            <button className="btn primary" onClick={async () => { await saveNow({ mail: { ...mail, from: mail.from || mail.user } }, '发件邮箱已保存（待发送的反馈会自动补发）'); setFbSt(await api.feedbackStatus()); }}>保存发件邮箱</button>
            <button className="btn" disabled={mailBusy || !mail.host} onClick={async () => { setMailBusy(true); try { await api.testMail({ ...mail, from: mail.from || mail.user }); app.toast('测试邮件已发送到发件邮箱，请查收'); } catch (e) { app.toast('测试失败：' + e.message, 'error'); } finally { setMailBusy(false); } }}>{mailBusy ? '发送中…' : '发送测试邮件'}</button></div>
        </section>
        <section {...sec('agent')}>
          <h3>🤖 PPT_Agent · 大模型接入</h3>
          <PptAgentSettings saver={llmForm} />
        </section>
        <section {...sec('plugin')}>
          <h3>AI 调用脚本（不联网时可用自己的脚本代替内网大模型）</h3>
          <PluginSettings />
        </section>
        <section {...sec('wikiwork')}>
          <h3>🧰 LLMWiki 工作模式</h3>
          <WorkSettings />
        </section>
        <section {...sec('notesgen')}>
          <h3>🧩 讲解词生成</h3>
          <NotesGenSettings />
        </section>
        <section {...sec('glossary')}>
          <h3>📖 词条</h3>
          <GlossarySettings />
        </section>
        <section {...sec('datadir')}>
          <h3>数据保存目录（解析结果 · 数据库 · 本地 RAG 索引）</h3>
          <p className="muted">解析出的页面、Markdown、标签、全文索引与向量都保存在本地 SQLite 数据库中，检索完全在本机进行（本地 RAG）。可把数据目录放到空间更大的磁盘。切换后程序会自动重启。</p>
          {dd && dd.free != null && <p className="small muted">磁盘剩余 {fmtGB(dd.free)}{dd.space ? ` · ${dd.space.tasks} 个任务预计共需约 ${fmtGB(dd.space.need)}` : ''}{dd.space && dd.space.need > dd.free * 0.9 ? <span className="tag warn">空间可能不够</span> : null}</p>}
          {dd && <p>当前目录：<code>{dd.current}</code>{dd.env ? '（由环境变量 PPTA_DATA_DIR 指定）' : dd.bootstrap ? '（自定义）' : dd.portable ? '（便携版默认：exe 同级目录）' : '（默认）'}</p>}
          <div className="row"><label>新目录</label><input className="input wide" value={newDir} placeholder="选择或输入目录路径" onChange={(e) => setNewDir(e.target.value)} />
            <button className="btn" onClick={async () => { const r = await api.selectDir('选择数据保存目录', true); if (r && r[0]) setNewDir(r[0]); }}>浏览…</button></div>
          <div className="row"><label />
            <button className="btn primary" disabled={!newDir || !!dirWait} onClick={async () => {
              if (!confirm(`把现有数据（数据库、Markdown、截图、日志）迁移到：\n${newDir}\n\n完成后程序将自动重启。`)) return;
              try { await api.setDataDir(newDir, 'migrate'); app.toast('正在迁移并重启…'); } catch (e) { app.toast(e.message, 'error'); }
            }}>迁移数据到新目录</button>
            <button className="btn" disabled={!newDir || !!dirWait} onClick={async () => {
              if (!confirm(`直接使用目录：\n${newDir}\n（若该目录已有本工具的数据则沿用，否则从空库开始；原目录数据保留不动）`)) return;
              try { await api.setDataDir(newDir, 'use'); app.toast('正在切换并重启…'); } catch (e) { app.toast(e.message, 'error'); }
            }}>直接使用该目录</button>
            {dd && dd.bootstrap && <button className="btn ghost" disabled={!!dirWait} onClick={() => confirm('恢复为默认数据目录并重启？') && api.resetDataDir().catch((e) => app.toast(e.message, 'error'))}>恢复默认</button>}
            <WaitTip w={dirWait} />
          </div>
          {dd && (
            <>
              <label className="chk"><input type="checkbox" checked={dd.ask !== false} onChange={async (e) => { await api.setDataDirAsk(e.target.checked); setDd({ ...dd, ask: e.target.checked }); app.toast(e.target.checked ? '下次启动时询问数据目录' : '启动时不再询问，直接使用当前目录'); }} /> 启动时询问使用哪个数据目录（取消勾选 = 记住当前选择）</label>
              {dd.history && dd.history.length > 0 && (
                <div className="dd-hist">
                  <div className="muted small">使用过的数据目录：</div>
                  {dd.history.map((h) => (
                    <div key={h.dir} className="dd-hrow">
                      <code className="ellipsis" title={h.dir}>{h.dir}</code>
                      {h.current ? <span className="tag ok">当前</span> : !h.exists ? <span className="tag warn">已不存在</span> : h.hasData ? <span className="tag">有数据</span> : <span className="tag">空</span>}
                      <div className="spacer" />
                      {!h.current && h.exists && <button className="btn tiny" disabled={!!dirWait} onClick={async () => { if (!confirm(`切换到数据目录：\n${h.dir}\n\n程序将自动重启。`)) return; try { await api.setDataDir(h.dir, 'use'); app.toast('正在切换并重启…'); } catch (err) { app.toast(err.message, 'error'); } }}>切换到此目录</button>}
                      {!h.current && <button className="btn tiny ghost" onClick={async () => { await api.removeDataDirHistory(h.dir); setDd(await api.dataDirInfo()); }}>移除记录</button>}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
        <section {...sec('data')}>
          <h3>数据</h3>
          {stats && <p>数据目录：<code>{stats.dataDir}</code>（数据库、Markdown、截图缓存、唯一的运行日志 ppt-agent.log）<br />已解析 {stats.files} 个文件、{stats.slides} 页；重复 {stats.duplicates}；失败 {stats.failed}；任务 {stats.tasks} 个。</p>}
          <button className="btn" onClick={() => api.openDataDir()}>打开数据目录</button>
        </section>
        <div className="set-tail" />
      </div>
      </div>
    </div>
  );
}
