import React from 'react';
import { api } from '../api';
import { useApp } from '../store';
import { LANGS, Lang, applyLang } from '../i18n';

/** 界面语言选择（中文 / English / Türkçe / Deutsch / Français / Español），语言名称始终以本语言显示。 */
export function LangSelect({ compact }: { compact?: boolean }) {
  const { state, refresh } = useApp();
  const cur = (state?.settings.lang || 'zh') as Lang;
  const set = async (l: Lang) => { applyLang(l); await api('PUT', '/api/settings', { lang: l }); refresh(); };
  if (compact) return <select className="input sm lang-select" data-no-i18n value={cur} aria-label="Language" onChange={(e) => set(e.target.value as Lang)}>{LANGS.map((l) => <option key={l.id} value={l.id}>🌐 {l.label}</option>)}</select>;
  return <div className="seg" data-no-i18n>{LANGS.map((l) => <button key={l.id} className={cur === l.id ? 'on' : ''} onClick={() => set(l.id)}>{l.label}</button>)}</div>;
}
