import React, { useEffect, useRef, useState } from 'react';
import { GET, POST, Settings, api } from '../api';
import { useApp } from '../store';
import { PageHelp, Switch } from '../components/ui';
import { fmtTime } from '../lib/format';
import { DEFAULT_KEYS } from './ItemPages';
import { LangSelect } from '../components/LangSelect';

const SECTIONS = [['desktop', '🖥', '桌面与托盘'], ['ai', '🔌', '大模型'], ['schedule', '🕘', '定时任务'], ['crawl', '🕸', '采集参数'], ['digest', '🗞', '每日要闻'], ['theme', '🎨', '外观'], ['shortcuts', '⌨', '快捷键'], ['data', '💾', '数据目录'], ['welcome', '👋', '欢迎与引导'], ['feedback', '💬', '反馈邮箱']];
const KEY_LABEL: Record<string, string> = { prevItem: '详情页：上一条', nextItem: '详情页：下一条', back: '返回上一页' };

const F = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <div className="field"><label>{label}</label><div>{children}{hint && <div className="hint">{hint}</div>}</div></div>;

export function SettingsPage({ params = {} }: { params?: Record<string, any> }) {
  const { state, refresh, toast, go } = useApp();
  const [s, setS] = useState<Settings | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const [active, setActive] = useState(params.section || 'desktop');
  const clicked = useRef<{ k: string; until: number } | null>(null);
  // highlight the section in view (scroll spy); a nav click wins until its smooth scroll has settled
  useEffect(() => {
    const page = document.querySelector('.settings-page'); if (!page) return;
    const onScroll = () => {
      const c = clicked.current; if (c && Date.now() < c.until) return;
      if (c && page.scrollTop + page.clientHeight >= page.scrollHeight - 2) return; // at the bottom: keep the clicked one
      clicked.current = null;
      // the section that occupies most of the visible area (short last sections no longer steal the highlight)
      const view = page.getBoundingClientRect(); let cur = SECTIONS[0][0]; let best = -1;
      for (const [k] of SECTIONS) {
        const el = document.getElementById('sec-' + k); if (!el) continue;
        const r = el.getBoundingClientRect(); const vis = Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top + 60);
        if (vis > best + 8) { best = vis; cur = k; }
      }
      setActive(cur);
    };
    page.addEventListener('scroll', onScroll); return () => page.removeEventListener('scroll', onScroll);
  });
  const jump = (k: string) => { clicked.current = { k, until: Date.now() + 900 }; setActive(k); document.getElementById('sec-' + k)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  useEffect(() => { GET<Settings>('/api/settings').then(setS); }, []);
  useEffect(() => { if (params.section) setTimeout(() => jump(params.section), 50); }, [params.section, s === null]); // eslint-disable-line
  useEffect(() => {
    if (!recording) return;
    const h = (e: KeyboardEvent) => { e.preventDefault(); e.stopPropagation(); if (e.key !== 'Escape') setS((x) => x && ({ ...x, shortcuts: { ...(x.shortcuts || {}), [recording]: e.key } })); setRecording(null); };
    document.addEventListener('keydown', h, true); return () => document.removeEventListener('keydown', h, true);
  }, [recording]);
  if (!s) return <div className="page"><div className="muted">正在加载…</div></div>;
  const up = <K extends keyof Settings>(k: K, v: Partial<Settings[K]>) => setS({ ...s, [k]: { ...(s[k] as any), ...v } });
  const save = async () => {
    await api('PUT', '/api/settings', s);
    await refresh(); toast('success', '设置已保存', { category: '设置' });
  };
  const keys = { ...DEFAULT_KEYS, ...(s.shortcuts || {}) };
  const num = (v: number, on: (n: number) => void, w = 100) => <input className="input" type="number" style={{ width: w }} value={v} onChange={(e) => on(Number(e.target.value))} />;

  return (
    <div className="page settings-page">
      <div className="page-head"><h1>设置</h1><span className="spacer" /><button className="btn primary" onClick={save}>保存设置</button></div>
      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start' }}>
        <nav className="side-nav card">
          {SECTIONS.map(([k, ic, l]) => <a key={k} className={active === k ? 'on' : ''} onClick={() => jump(k)}><span className="ic">{ic}</span><span className="tx">{l}</span></a>)}
        </nav>
        <div style={{ flex: 1, minWidth: 0, maxWidth: 860 }}>
          <DesktopSection />

          <div className="card" id="sec-ai" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>大模型</div>
            <F label="当前状态"><span className={`st ${state?.ai.ready ? 'st-ok' : 'st-wait'}`}>{state?.ai.ready ? `可用：${state.ai.engine}` : state?.ai.reason}</span></F>
            <F label="模型连接" hint="服务商、API Key、测试、按功能分配模型、调用记录"><button className="btn sm primary" onClick={() => go({ name: 'model' })}>打开“模型连接”</button></F>
          </div>

          <div className="card" id="sec-schedule" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0, '--mc': 'var(--m-tool)' } as any}>定时任务</div>
            <F label="每日定时检查"><Switch on={s.schedule.enabled} onChange={(v) => up('schedule', { enabled: v })} /></F>
            <F label="运行时间" hint="应用（后台服务）需保持运行；错过时间会在下次启动后补跑当天的检查"><input className="input" type="time" value={s.schedule.time} onChange={(e) => up('schedule', { time: e.target.value })} /></F>
            <F label="下次运行">{state?.schedule.next ? fmtTime(state.schedule.next) : '未开启'}<span className="muted small">（{state?.schedule.sources || 0} 个已建基线的监测源）</span></F>
            <F label="上次运行">{s.schedule.lastRunDate || '从未'}</F>
            <F label="新闻检索间隔" hint={`新闻检索与订阅源（${state?.schedule.newsSources || 0} 个）除每日检查外，再按此间隔检查，当天的最新报道当天就能看到；没有新内容时不打扰${state?.schedule.nextNews ? `。下次：${fmtTime(state.schedule.nextNews)}` : ''}`}>
              <div className="seg">{[0, 2, 4, 6, 12].map((h) => <button key={h} className={(s.schedule.newsEveryHours ?? 4) === h ? 'on' : ''} onClick={() => up('schedule', { newsEveryHours: h })}>{h ? `每 ${h} 小时` : '只随每日检查'}</button>)}</div></F>
            <F label="检查后更新全景图" hint="每个任务每天一次：把新采集的资料补充进全景图（新事实、资料与模块的关联），还没有全景图的任务自动建立；已翻译的语言随之更新。也可在全景图页面点“↻ 更新”手动刷新"><Switch on={s.panorama?.auto !== false} onChange={(v) => up('panorama', { auto: v })} /></F>
          </div>

          <div className="card" id="sec-digest" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>每日要闻</div>
            <F label="要闻条数上限" hint="每张每日要闻卡片最多列出的要闻条数">{num(s.digest?.maxItems ?? 20, (n) => up('digest', { maxItems: Math.max(1, Math.min(100, n)) } as any), 90)}</F>
            <F label="总结字数上限" hint="要闻精髓（总结）的最多字数">{num(s.digest?.maxChars ?? 300, (n) => up('digest', { maxChars: Math.max(50, Math.min(2000, n)) } as any), 90)}</F>
            <F label="只选强相关动态" hint="AI 识别为非强相关的动态不进入要闻（未识别的仍可入选）"><Switch on={s.digest?.onlyRelevant ?? true} onChange={(v) => up('digest', { onlyRelevant: v } as any)} /></F>
            <F label="检查后自动生成" hint="每次检查后更新当天的每日要闻（各主题与全部主题）"><Switch on={s.digest?.auto ?? true} onChange={(v) => up('digest', { auto: v } as any)} /></F>
          </div>

          <div className="card" id="sec-crawl" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>采集参数</div>
            <F label="请求间隔（毫秒）" hint="同一网站两次请求的最小间隔，避免给对方造成压力">{num(s.crawl.delayMs, (n) => up('crawl', { delayMs: n }))}</F>
            <F label="基线：每源最多页面">{num(s.crawl.maxPages, (n) => up('crawl', { maxPages: n }))}</F>
            <F label="基线：抓取深度" hint="0 只抓入口页；1 包含入口页的链接；2 再深一层">{num(s.crawl.maxDepth, (n) => up('crawl', { maxDepth: n }))}</F>
            <F label="基线：每源最多文档">{num(s.crawl.maxDocs, (n) => up('crawl', { maxDocs: n }))}</F>
            <F label="单个文档上限（MB）">{num(s.crawl.maxDocMB, (n) => up('crawl', { maxDocMB: n }))}</F>
            <F label="请求超时（秒）">{num(s.crawl.timeoutSec, (n) => up('crawl', { timeoutSec: n }))}</F>
            <F label="遵守 robots.txt"><Switch on={s.crawl.respectRobots} onChange={(v) => up('crawl', { respectRobots: v })} /></F>
            <F label="新内容截图" hint={state?.screenshot.ok ? '使用 Playwright Chromium' : state?.screenshot.reason}><Switch on={s.crawl.screenshots} onChange={(v) => up('crawl', { screenshots: v })} /></F>
            <F label="页面内容变化通知"><div className="row"><Switch on={s.crawl.notifyPageChange} onChange={(v) => up('crawl', { notifyPageChange: v })} /><span className="muted small">新增至少</span>{num(s.crawl.changeMinLines, (n) => up('crawl', { changeMinLines: n }), 70)}<span className="muted small">行才算更新</span></div></F>
            <F label="User-Agent"><input className="input" style={{ width: '100%' }} value={s.crawl.userAgent} onChange={(e) => up('crawl', { userAgent: e.target.value })} /></F>
          </div>

          <div className="card" id="sec-theme" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>外观</div>
            <F label="界面语言" hint="同时用于 AI 生成的内容（要闻、汇编、全景图）"><LangSelect /></F>
            <F label="配色"><div className="seg">{(['light', 'dark', 'system'] as const).map((t) => <button key={t} className={s.theme === t ? 'on' : ''} onClick={() => { setS({ ...s, theme: t }); api('PUT', '/api/settings', { theme: t }).then(refresh); }}>{{ light: '浅色', dark: '深色', system: '跟随系统' }[t]}</button>)}</div></F>
          </div>

          <div className="card" id="sec-shortcuts" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>快捷键</div>
            {Object.keys(DEFAULT_KEYS).map((k) => {
              const conflict = Object.entries(keys).some(([o, v]) => o !== k && v === (keys as any)[k]);
              return <F key={k} label={KEY_LABEL[k]}><div className="row"><span className="kbd">{(keys as any)[k]}</span><button className="btn xs" onClick={() => setRecording(k)}>{recording === k ? '请按下新按键…（Esc 取消）' : '录制'}</button>{conflict && <span className="small" style={{ color: 'var(--danger)' }}>与其他快捷键冲突</span>}</div></F>;
            })}
            <F label="预设"><div className="row"><button className="btn xs" onClick={() => setS({ ...s, shortcuts: { ...DEFAULT_KEYS } })}>← → 切换条目（默认）</button><button className="btn xs" onClick={() => setS({ ...s, shortcuts: { prevItem: 'ArrowUp', nextItem: 'ArrowDown', back: 'Backspace' } })}>↑ ↓ 切换条目</button></div></F>
          </div>

          <DataDirSection dataDir={state?.dataDir || ''} />


          <div className="card" id="sec-welcome" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>欢迎与引导</div>
            <F label="启动时显示欢迎页"><Switch on={s.welcome.showOnStart} onChange={(v) => up('welcome', { showOnStart: v })} /></F>
            <F label="操作引导"><button className="btn sm" onClick={() => window.dispatchEvent(new Event('nm-tour'))}>重新播放引导</button></F>
          </div>

          <div className="card" id="sec-feedback" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>反馈发件邮箱</div>
            <F label="发件邮箱" hint="未配置时，反馈会先保存在本地队列"><span className="wip">建设中</span></F>
          </div>
          <div style={{ height: 40 }} />
        </div>
      </div>
      <PageHelp title="设置" guideAnchor="设置">
        <ul><li>修改后点击右上角“保存设置”；主题切换立即生效。</li><li>大模型的服务商、Key 与测试在侧栏“工具 → 🔌 模型连接”。</li><li>数据目录：可切换到其他目录或把数据迁移到新目录（应用会重新启动一次）；使用过多个目录时，启动前会询问本次使用哪个。</li><li>定时检查依赖后台服务保持运行。</li></ul>
      </PageHelp>
    </div>
  );
}

function DesktopSection() {
  const [d, setD] = useState<{ closeAction: 'ask' | 'tray' | 'quit'; openAtLogin: boolean; portable?: boolean; appDir?: string } | null>(null);
  useEffect(() => { window.desktop?.info().then(setD); }, []);
  if (!window.desktop) return <div className="card" id="sec-desktop"><div className="section-rule" style={{ marginTop: 0 }}>桌面与托盘</div><F label="开机自动启动" hint="当前在浏览器中运行（本机服务）：请使用桌面版（绿色版 exe 或 zip）开启；或用系统“任务计划程序”在登录时运行 npm start。"><Switch on={false} disabled onChange={() => {}} /></F></div>;
  if (!d) return null;
  return (
    <div className="card" id="sec-desktop">
      <div className="section-rule" style={{ marginTop: 0 }}>桌面与托盘</div>
      <F label="运行方式" hint={d.portable ? '绿色版：程序、默认数据目录和日志在应用文件夹里；设置与 API Key 保存在系统用户文件夹，安装版和所有绿色版共用，换新版本无需重新配置' : '安装版：设置与 API Key 保存在系统用户文件夹（绿色版共用），日志在安装目录'}>{d.portable ? <span><span className="st st-ok">绿色版</span> <code className="small">{d.appDir}</code></span> : <span className="st st-wait">安装版</span>}</F>
      <F label="关闭窗口时" hint="最小化到托盘后，定时检查继续运行；单击托盘图标重新打开"><div className="seg">{(['ask', 'tray', 'quit'] as const).map((k) => <button key={k} className={d.closeAction === k ? 'on' : ''} onClick={async () => { await window.desktop!.setCloseAction(k); setD({ ...d, closeAction: k }); }}>{{ ask: '每次询问', tray: '最小化到托盘', quit: '退出应用' }[k]}</button>)}</div></F>
      <F label="开机自动启动" hint="开机后在托盘中静默运行，保证每日定时检查"><Switch on={d.openAtLogin} onChange={async (v) => { await window.desktop!.setOpenAtLogin(v); setD({ ...d, openAtLogin: v }); }} /></F>
    </div>
  );
}

const fmtBytes = (n?: number | null) => (n == null ? '—' : n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const dirState = (d: DirInfo) => (!d.exists ? '不存在（将新建）' : d.hasData ? '已有数据' : d.empty ? '空目录' : '无监测数据');

/** 数据目录：当前目录（大小 / 可用空间）、切换、迁移、历史、启动时询问。桌面版功能；浏览器 / 命令行模式用 NM_DATA_DIR。 */
function DataDirSection({ dataDir }: { dataDir: string }) {
  const { confirm, toast } = useApp();
  type Dirs = Awaited<ReturnType<NonNullable<Window['desktop']>['dataDirs']>>;
  const [d, setD] = useState<Dirs | null>(null);
  const [busy, setBusy] = useState('');
  const load = () => window.desktop?.dataDirs().then(setD);
  useEffect(() => { load(); }, []);
  if (!window.desktop) {
    return (
      <div className="card" id="sec-data" style={{ marginTop: 12 }}>
        <div className="section-rule" style={{ marginTop: 0 }}>数据目录</div>
        <F label="当前目录"><div className="row"><code className="small">{dataDir}</code><button className="btn xs" onClick={() => POST('/api/reveal', { path: '' })}>📂 在资源管理器中显示</button></div></F>
        <DataContents />
        <F label="切换目录" hint="浏览器 / 命令行模式下，启动前设置环境变量 NM_DATA_DIR 指定目录；桌面版可在这里直接切换">—</F>
      </div>
    );
  }
  if (!d) return <div className="card" id="sec-data" style={{ marginTop: 12 }}><div className="muted">正在读取数据目录…</div></div>;

  const go = async (dir: string, mode: 'open' | 'copy') => {
    setBusy(mode);
    try {
      const p = await window.desktop!.planDataDir(dir, mode);
      if (!p.ok) { toast('warn', p.reason || '不能使用该目录', { category: '数据目录' }); return; }
      const text = mode === 'copy'
        ? `把当前数据（${fmtBytes(p.size)}）复制到：\n${p.target}\n\n复制完成后使用新目录；原目录保留不删除。\n应用将重新启动。`
        : p.hasData ? `切换到已有数据的目录：\n${p.target}\n\n当前目录的数据保留，可随时切换回来。应用将重新启动。`
          : `该目录还没有监测数据：\n${p.target}\n\n切换后将从空白开始（当前数据保留，可随时切换回来）。应用将重新启动。`;
      if (!(await confirm(text, { ok: mode === 'copy' ? '迁移并重启' : '切换并重启' }))) return;
      const r = await window.desktop!.switchDataDir(dir, mode);
      if (r.ok) toast('info', '正在重新启动…', { category: '数据目录' }); else toast('warn', r.reason || '切换失败', { category: '数据目录' });
    } finally { setBusy(''); }
  };
  const pickThen = async (mode: 'open' | 'copy') => { const t = await window.desktop!.pickDir(); if (t) await go(t.path, mode); };
  return (
    <div className="card" id="sec-data" style={{ marginTop: 12 }}>
      <div className="section-rule" style={{ marginTop: 0 }}>数据目录</div>
      <F label="当前目录"><div className="row"><code className="small">{d.current.path}</code><button className="btn xs" onClick={() => window.desktop!.openDataDir()}>📂 在资源管理器中显示</button></div></F>
      <DataContents />
      <F label="占用 / 可用"><span>{fmtBytes(d.current.size)} <span className="muted">/ 磁盘可用 {fmtBytes(d.current.free)}</span></span></F>
      <F label="切换目录" hint="打开另一个数据目录（已有数据则直接使用，空目录则从空白开始）；当前数据保留，可随时切换回来">
        <button className="btn sm" disabled={!!busy} onClick={() => pickThen('open')}>📁 切换到其他目录…</button>
      </F>
      <F label="迁移数据" hint="把当前全部数据复制到新目录并改用它（例如换到空间更大的磁盘）；原目录保留">
        <button className="btn sm" disabled={!!busy} onClick={() => pickThen('copy')}>📦 迁移到新目录…</button>
      </F>
      <F label="启动时询问" hint="使用过两个以上目录时，启动前让你选择本次使用哪个"><Switch on={d.askOnStart} onChange={async (v) => { await window.desktop!.setAskDataDir(v); load(); }} /></F>
      {d.history.length > 0 && (
        <F label="用过的目录" hint="切换回去，或只移除记录（不删除文件）">
          <div className="dir-list">
            {d.history.map((r) => (
              <div key={r.path} className={`dir-row ${r.current ? 'cur' : ''}`}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="path-wrap" title={r.path}>{r.current ? <b>{r.path}</b> : r.path}</div>
                  <div className="muted small">{r.current ? '' : `${dirState(r)} · `}最近使用 {fmtTime(r.lastUsed)} · 可用 {fmtBytes(r.free)}</div>
                </div>
                {r.current ? <span className="st st-run">当前使用</span> : (
                  <span className="row" style={{ gap: 4, flexShrink: 0 }}>
                    <button className="btn xs" disabled={!!busy} onClick={() => go(r.path, 'open')}>切换</button>
                    <button className="btn xs ghost" onClick={async () => { await window.desktop!.forgetDataDir(r.path); load(); }}>移除记录</button>
                  </span>
                )}
              </div>
            ))}
          </div>
        </F>
      )}
    </div>
  );
}

/** 数据目录里有什么：数据库 + 每个任务一个文件夹（任务/<任务名>）；设置文件在应用旁边，不随数据目录变化 */
function DataContents() {
  const { state, go: goView, toast } = useApp();
  const [root, setRoot] = useState('');
  useEffect(() => { GET<{ root: string }>('/api/workspace-root').then((r) => setRoot(r.root)); }, []);
  return (
    <>
      <F label="任务文件夹" hint="每个监测任务一个子文件夹：任务清单 topic.json、生成的跟踪词 / 监测范围 / 小结、下载的文档、截图、网站结构与新动态报告。它们都在数据目录里，切换 / 迁移数据目录时一起切换 / 迁移"><div className="row"><code className="small">{root}</code><button className="btn xs" onClick={() => POST('/api/reveal', { path: '任务' })}>📂</button></div></F>
      <F label="导入历史" hint="导入历史设置：按分组读取旧版本的设置文件。导入历史任务：选择一个任务文件夹，自动关联它原来所属的数据目录，连同采集记录、网站结构图、AI 识别与收藏导入（复制或原位置关联）"><div className="row" style={{ gap: 6 }}><button className="btn sm" onClick={() => goView({ name: 'import-settings' })}>⚙ 导入历史设置…</button><button className="btn sm" onClick={() => goView({ name: 'import-tasks' })}>📥 导入历史任务…</button></div></F>
      {window.desktop && <F label="任务空间文件" hint="让 .nmtask（任务空间）和 .nmpack（任务包）文件双击时用本应用打开（仅 Windows，仅当前用户，不需要管理员权限）"><button className="btn sm" onClick={async () => { const r = await window.desktop!.associateFiles(); toast(r.ok ? 'success' : 'warn', r.ok ? '已关联 .nmtask / .nmpack 文件，双击即可打开任务' : `未关联：${r.reason}`, { category: '设置' }); }}>🔗 关联 .nmtask / .nmpack 文件</button></F>}
      <F label="设置文件" hint="应用设置、大模型连接、数据目录位置与桌面偏好保存在系统用户文件夹：安装版和所有绿色版共用，新版本解压到任何位置打开即沿用，无需重新配置；切换数据目录不影响设置"><div className="row"><code className="small">{state?.settingsFile?.file}</code><button className="btn xs" onClick={() => POST('/api/reveal', { path: '@settings' })}>📂</button></div></F>
    </>
  );
}
