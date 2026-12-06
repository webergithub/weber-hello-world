'use strict';
// The app's global settings file, next to the application (same folder as NewsMonitor.log):
//   desktop: beside NewsMonitor.exe (path set by the main process via NM_SETTINGS_FILE); otherwise the app folder.
// Sections: app (theme, schedule, crawl, …), ai (model connection; the key stays sealed), desktop (window, tray,
// data folder choice + history). It is independent of the data folder, so switching data folders keeps settings.
// Shared by the Electron main process (CommonJS) and the service (ESM imports this file).
const fs = require('node:fs');
const path = require('node:path');

const APP_ROOT = path.resolve(__dirname, '..');
let resolved = null;

function writableFile(file) {
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, ''); return true; } catch { return false; }
}
/** { file, fallbackFrom } — falls back to the user data folder only when the app folder is not writable */
function location() {
  if (resolved) return resolved;
  const want = path.resolve(process.env.NM_SETTINGS_FILE || path.join(APP_ROOT, 'NewsMonitor.settings.json'));
  if (writableFile(want)) resolved = { file: want, fallbackFrom: null };
  else {
    const alt = path.join(process.env.NM_SETTINGS_FALLBACK_DIR || process.env.NM_DATA_DIR || APP_ROOT, 'NewsMonitor.settings.json');
    resolved = { file: alt, fallbackFrom: want };
  }
  return resolved;
}

function load() {
  const { file } = location();
  try { const t = fs.readFileSync(file, 'utf8'); return t.trim() ? JSON.parse(t) : {}; } catch { return {}; }
}
function save(obj) {
  const { file } = location();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...obj, version: 1 }, null, 2));
  fs.renameSync(tmp, file);
}
const section = (name) => load()[name] || {};
/** replace a whole section */
function setSection(name, value) { const all = load(); all[name] = value; save(all); }
/** shallow-merge keys into a section; undefined removes a key */
function patchSection(name, patch) {
  const all = load(); const cur = { ...(all[name] || {}) };
  for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete cur[k]; else cur[k] = v; }
  all[name] = cur; save(all); return cur;
}
const has = (name) => Object.prototype.hasOwnProperty.call(load(), name);

module.exports = { location, load, save, section, setSection, patchSection, has };
