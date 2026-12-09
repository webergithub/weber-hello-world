// Shown once when the app starts on settings it did not make itself (desktop): new settings, settings imported from
// an older version's file, or the shared settings in the user folder last used by another version / green copy.
// The default is always to keep (import) them; “使用新设置” backs the file up, starts fresh and restarts.
import React, { useState } from 'react';
import { POST } from '../api';
import { useApp } from '../store';
import { fmtTime } from '../lib/format';

export type SettingsStatus = { kind: 'new' | 'migrated' | 'existing' | 'same'; from?: string | null; file?: string; last?: { version: string; dir: string; at?: string } | null; current: { version: string; dir: string; portable: boolean };
  summary?: { dataDir: string; model: string; hasKey: boolean; schedule?: string; theme?: string; topics: number } };

export function SettingsStartup({ st, onDone }: { st: SettingsStatus; onDone: () => void }) {
  const { go, confirm, refresh, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const ack = async (then?: () => void) => { setBusy(true); try { await POST('/api/settings/ack'); await refresh(); onDone(); then?.(); } finally { setBusy(false); } };
  const fresh = async () => {
    if (!(await confirm('改用新设置？\n当前设置文件会备份到同一文件夹（*.bak.json），然后应用重新启动；数据目录回到默认位置，大模型连接需要重新配置。', { ok: '使用新设置并重启', danger: true }))) return;
    setBusy(true);
    try { const r = await POST<{ backup: string }>('/api/settings/reset'); toast('info', `原设置已备份到 ${r.backup}，正在重新启动…`, { category: '设置' }); if (window.desktop?.relaunch) await window.desktop.relaunch(); else { await refresh(); onDone(); } }
    finally { setBusy(false); }
  };
  const s = st.summary;
  const title = { new: '新设置', migrated: '已导入旧版本的设置', existing: '沿用本机已有的设置', same: '' }[st.kind];
  return (
    <div className="modal-back">
      <div className="modal" style={{ width: 600 }}>
        <div className="modal-head"><b>⚙ {title}</b><span className="grow" /><button className="icon-btn" title="关闭（沿用当前设置）" disabled={busy} onClick={() => ack()}>✕</button></div>
        <div className="modal-body">
          {st.kind === 'new' && <p>本机系统用户文件夹中还没有设置文件，已为你创建<b>新的设置</b>。以后安装版和所有绿色版都会共用这份设置，换新版本时不用重新配置。</p>}
          {st.kind === 'migrated' && <p>系统用户文件夹中还没有设置，已<b>默认导入</b>旧版本的设置：<br /><code className="small path-wrap">{st.from}</code><br />以后安装版和所有绿色版都会共用这份设置。</p>}
          {st.kind === 'existing' && <p>检测到系统用户文件夹中已有设置{st.last ? <>（上次由 <b>v{st.last.version}</b> 在 <code className="small path-wrap">{st.last.dir}</code> 使用{st.last.at ? `，${fmtTime(st.last.at)}` : ''}）</> : '（由更早的版本创建）'}。本版本（v{st.current.version}{st.current.portable ? ' 绿色版' : ''}）已<b>默认导入并沿用</b>这些设置。</p>}
          {s && st.kind !== 'new' && (
            <div className="kv small" style={{ margin: '8px 0' }}>
              <span>数据目录</span><b className="path-wrap">{s.dataDir || '默认位置'}</b>
              <span>大模型</span><b>{s.model || '未配置'}{s.model ? (s.hasKey ? ' · Key 已保存' : ' · 无 Key') : ''}</b>
              <span>定时检查</span><b>{s.schedule || '—'}</b>
              <span>任务</span><b>{s.topics} 个</b>
            </div>
          )}
          <div className="muted small">设置文件：<span className="path-wrap">{st.file}</span></div>
        </div>
        <div className="modal-foot" style={{ flexWrap: 'wrap', gap: 6 }}>
          {st.kind === 'new' ? <>
            <button className="btn" disabled={busy} onClick={() => ack(() => go({ name: 'import-settings' }))}>从旧版本导入设置…</button>
            <button className="btn primary" disabled={busy} autoFocus onClick={() => ack()}>开始使用</button>
          </> : <>
            <button className="btn ghost" disabled={busy} onClick={fresh}>不沿用，使用新设置…</button>
            <button className="btn" disabled={busy} onClick={() => ack(() => go({ name: 'import-settings' }))}>从其他文件导入…</button>
            <button className="btn" disabled={busy} onClick={() => ack(() => go({ name: 'settings' }))}>查看设置</button>
            <button className="btn primary" disabled={busy} autoFocus onClick={() => ack()}>{st.kind === 'migrated' ? '好的，沿用导入的设置' : '沿用（推荐）'}</button>
          </>}
        </div>
      </div>
    </div>
  );
}
