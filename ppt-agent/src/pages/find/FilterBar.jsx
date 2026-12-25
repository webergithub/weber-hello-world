import React from 'react';
import { FILTERS, filtering } from './filterResults';

/** 原文语言、底色多选；都不选 = 不限 */
export default function FilterBar({ value, onChange }) {
  const toggle = (key, k) => { const s = new Set(value[key] || []); if (s.has(k)) s.delete(k); else s.add(k); onChange({ ...value, [key]: [...s] }); };
  return (
    <div className={`sr-filter ${filtering(value) ? 'on' : ''}`} data-tour="search-filter">
      {FILTERS.map((g) => (
        <span key={g.key} className="sf-group"><span className="muted small">{g.label}</span>
          {g.options.map(([k, l]) => <label key={k} className="chk" data-filter={k}><input type="checkbox" checked={(value[g.key] || []).includes(k)} onChange={() => toggle(g.key, k)} /> {l}</label>)}
        </span>
      ))}
      {filtering(value) && <button className="btn tiny ghost" onClick={() => onChange({})}>清除过滤</button>}
    </div>
  );
}
