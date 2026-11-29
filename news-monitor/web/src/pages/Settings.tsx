import React, { useEffect, useState } from 'react';
import { GET, POST, Provider, Settings, api } from '../api';
import { useApp } from '../store';
import { PageHelp, Switch } from '../components/ui';
import { fmtTime } from '../lib/format';
import { DEFAULT_KEYS } from './ItemPages';

const SECTIONS = [['ai', '🤖 AI 接口'], ['schedule', '🕘 定时任务'], ['crawl', '🕸 采集参数'], ['theme', '🎨 外观'], ['shortcuts', '⌨ 快捷键'], ['data', '💾 数据目录'], ['welcome', '👋 欢迎与引导'], ['feedback', '💬 反馈邮箱']];
const KEY_LABEL: Record<string, string> = { prevItem: '详情页：上一条', nextItem: '详情页：下一条', back: '返回上一页' };

const F = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <div className="field"><label>{label}</label><div>{children}{hint && <div className="hint">{hint}</div>}</div></div>;

export function SettingsPage({ params = {} }: { params?: Record<string, any> }) {
  const { state, refresh, toast, confirm } = useApp();
  const [s, setS] = useState<Settings | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [key, setKey] = useState('');
  const [test, setTest] = useState<{ ok: boolean; checks: { name: string; ok: boolean; detail: string }[] } | null>(null);
  const [testing, setTesting] = useState(false);
  const [recording, setRecording] = useState<string | null>(null);
  useEffect(() => { GET<Settings>('/api/settings').then(setS); GET<Provider[]>('/api/ai/providers').then(setProviders); }, []);
  useEffect(() => { if (params.section) setTimeout(() => document.getElementById('sec-' + params.section)?.scrollIntoView({ behavior: 'smooth' }), 50); }, [params.section, s === null]); // eslint-disable-line
  useEffect(() => {
    if (!recording) return;
    const h = (e: KeyboardEvent) => { e.preventDefault(); e.stopPropagation(); if (e.key !== 'Escape') setS((x) => x && ({ ...x, shortcuts: { ...(x.shortcuts || {}), [recording]: e.key } })); setRecording(null); };
    document.addEventListener('keydown', h, true); return () => document.removeEventListener('keydown', h, true);
  }, [recording]);
  if (!s) return <div className="page"><div className="muted">正在加载…</div></div>;
  const up = <K extends keyof Settings>(k: K, v: Partial<Settings[K]>) => setS({ ...s, [k]: { ...(s[k] as any), ...v } });
  const save = async () => {
    await api('PUT', '/api/settings', s);
    if (key) { await POST('/api/settings/ai-key', { key }); setKey(''); }
    await refresh(); toast('success', '设置已保存', { category: '设置' });
  };
  const pickProvider = (id: string) => { const p = providers.find((x) => x.id === id); if (!p) return; up('ai', { provider: id, protocol: p.protocol, baseUrl: p.baseUrl || s.ai.baseUrl, model: p.models[0] || s.ai.model }); };
  const enableAi = async (v: boolean) => {
    if (v && !(await confirm(`启用 AI 后，跟踪词、监测源名称以及采集到的网页正文会发送到：\n${s.ai.baseUrl || '（未填写接口地址）'}\n用于解析与摘要。确定启用？`))) return;
    up('ai', { enabled: v });
  };
  const runTest = async () => { setTesting(true); setTest(null); try { setTest(await POST('/api/ai/test', { ai: s.ai, key: key || undefined })); } finally { setTesting(false); } };
  const prov = providers.find((x) => x.id === s.ai.provider);
  const keys = { ...DEFAULT_KEYS, ...(s.shortcuts || {}) };
  const num = (v: number, on: (n: number) => void, w = 100) => <input className="input" type="number" style={{ width: w }} value={v} onChange={(e) => on(Number(e.target.value))} />;

  return (
    <div className="page">
      <div className="page-head"><h1>设置</h1><span className="spacer" /><button className="btn primary" onClick={save}>保存设置</button></div>
      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start' }}>
        <div className="card toc" style={{ position: 'sticky', top: 0, width: 170, flexShrink: 0, padding: 8 }}>
          {SECTIONS.map(([k, l]) => <a key={k} onClick={() => document.getElementById('sec-' + k)?.scrollIntoView({ behavior: 'smooth' })}>{l}</a>)}
        </div>
        <div style={{ flex: 1, minWidth: 0, maxWidth: 860 }}>
          <div className="card" id="sec-ai">
            <div className="section-rule" style={{ marginTop: 0 }}>AI 接口</div>
            <F label="允许连接模型接口"><div className="row"><Switch on={s.ai.enabled} onChange={enableAi} /><span className="muted small">{state?.ai.ready ? `就绪：${state.ai.engine}` : state?.ai.reason}</span></div></F>
            <F label="服务商"><select className="input" value={s.ai.provider} onChange={(e) => pickProvider(e.target.value)}>{providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></F>
            <F label="接口协议"><div className="seg">{(['openai', 'anthropic'] as const).map((p) => <button key={p} className={s.ai.protocol === p ? 'on' : ''} onClick={() => up('ai', { protocol: p })}>{p === 'openai' ? 'OpenAI 兼容' : 'Anthropic Messages'}</button>)}</div></F>
            <F label="接口地址"><input className="input" style={{ width: '100%' }} value={s.ai.baseUrl} onChange={(e) => up('ai', { baseUrl: e.target.value })} /></F>
            <F label="模型"><input className="input" list="models" style={{ width: 280 }} value={s.ai.model} onChange={(e) => up('ai', { model: e.target.value })} /><datalist id="models">{prov?.models.map((m) => <option key={m} value={m} />)}</datalist></F>
            <F label="API Key" hint={prov?.local ? '本地接口无需 Key' : 'Key 仅保存在本机数据目录，不会显示或回传到界面'}>
              <div className="row"><input className="input" type="password" style={{ width: 280 }} placeholder={s.ai.hasKey ? '已保存（留空则不修改）' : '粘贴 API Key'} value={key} onChange={(e) => setKey(e.target.value)} />
                {s.ai.hasKey && <button className="btn sm" onClick={async () => { await POST('/api/settings/ai-key', { key: '' }); setS({ ...s, ai: { ...s.ai, hasKey: false } }); refresh(); }}>清除</button>}
                <button className="btn sm" onClick={runTest} disabled={testing}>🔌 {testing ? '测试中…' : '测试'}</button></div>
            </F>
            <F label="超时（秒）">{num(s.ai.timeoutSec, (n) => up('ai', { timeoutSec: n }))}</F>
            {test && (
              <div className={`callout ${test.ok ? '' : 'warn'}`} style={{ display: 'block' }}>
                {test.checks.map((c) => <div key={c.name}>{c.ok ? '✅' : '❌'} <b>{c.name}</b>：{c.detail}</div>)}
                <div className="small muted" style={{ marginTop: 4 }}>测试使用当前表单中的值（未保存也可测试）。</div>
              </div>
            )}
          </div>

          <div className="card" id="sec-schedule" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0, '--mc': 'var(--m-tool)' } as any}>定时任务</div>
            <F label="每日定时检查"><Switch on={s.schedule.enabled} onChange={(v) => up('schedule', { enabled: v })} /></F>
            <F label="运行时间" hint="应用（后台服务）需保持运行；错过时间会在下次启动后补跑当天的检查"><input className="input" type="time" value={s.schedule.time} onChange={(e) => up('schedule', { time: e.target.value })} /></F>
            <F label="下次运行">{state?.schedule.next ? fmtTime(state.schedule.next) : '未开启'}<span className="muted small">（{state?.schedule.sources || 0} 个已建基线的监测源）</span></F>
            <F label="上次运行">{s.schedule.lastRunDate || '从未'}</F>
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
            <F label="主题"><div className="seg">{(['light', 'dark', 'system'] as const).map((t) => <button key={t} className={s.theme === t ? 'on' : ''} onClick={() => { setS({ ...s, theme: t }); api('PUT', '/api/settings', { theme: t }).then(refresh); }}>{{ light: '浅色', dark: '深色', system: '跟随系统' }[t]}</button>)}</div></F>
          </div>

          <div className="card" id="sec-shortcuts" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>快捷键</div>
            {Object.keys(DEFAULT_KEYS).map((k) => {
              const conflict = Object.entries(keys).some(([o, v]) => o !== k && v === (keys as any)[k]);
              return <F key={k} label={KEY_LABEL[k]}><div className="row"><span className="kbd">{(keys as any)[k]}</span><button className="btn xs" onClick={() => setRecording(k)}>{recording === k ? '请按下新按键…（Esc 取消）' : '录制'}</button>{conflict && <span className="small" style={{ color: 'var(--danger)' }}>与其他快捷键冲突</span>}</div></F>;
            })}
            <F label="预设"><div className="row"><button className="btn xs" onClick={() => setS({ ...s, shortcuts: { ...DEFAULT_KEYS } })}>← → 切换条目（默认）</button><button className="btn xs" onClick={() => setS({ ...s, shortcuts: { prevItem: 'ArrowUp', nextItem: 'ArrowDown', back: 'Backspace' } })}>↑ ↓ 切换条目</button></div></F>
          </div>

          <div className="card" id="sec-data" style={{ marginTop: 12 }}>
            <div className="section-rule" style={{ marginTop: 0 }}>数据目录</div>
            <F label="当前目录"><div className="row"><code className="small">{state?.dataDir}</code><button className="btn xs" onClick={() => POST('/api/reveal', { path: '' })}>📂 在资源管理器中显示</button></div></F>
            <F label="切换目录" hint="当前版本可在启动前设置环境变量 NM_DATA_DIR 指定目录"><span className="wip">建设中</span></F>
          </div>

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
        <ul><li>修改后点击右上角“保存设置”；主题切换立即生效。</li><li>AI 接口支持 OpenAI 兼容协议（DeepSeek、通义千问、Kimi、智谱、OpenAI、Ollama 等）与 Anthropic Messages 协议；“测试”使用当前未保存的表单值。</li><li>定时检查依赖后台服务保持运行。</li></ul>
      </PageHelp>
    </div>
  );
}
