import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.NM_DATA_DIR || path.join(APP_ROOT, 'data'));
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const SHOTS_DIR = path.join(DATA_DIR, 'screenshots');
export const DB_FILE = path.join(DATA_DIR, 'monitor.db');
export const SECRET_FILE = path.join(DATA_DIR, '.secrets.json');

for (const d of [DATA_DIR, FILES_DIR, SHOTS_DIR]) fs.mkdirSync(d, { recursive: true });

// The one log file of the app, next to the application (desktop: beside NewsMonitor.exe, set by the main
// process; otherwise the app folder). Falls back to the data folder only when that place is not writable.
function pickLogFile() {
  const want = path.resolve(process.env.NM_LOG_FILE || path.join(APP_ROOT, 'NewsMonitor.log'));
  try { fs.mkdirSync(path.dirname(want), { recursive: true }); fs.appendFileSync(want, ''); return { file: want, fallback: false }; }
  catch { return { file: path.join(DATA_DIR, 'NewsMonitor.log'), fallback: want }; }
}
const picked = pickLogFile();
export const LOG_FILE = picked.file;
export const LOG_FALLBACK_FROM = picked.fallback;
// v0.1–v0.3 kept data/app.log: fold it into the single log once
const legacyLog = path.join(DATA_DIR, 'app.log');
if (fs.existsSync(legacyLog) && legacyLog !== LOG_FILE) {
  try { fs.appendFileSync(LOG_FILE, fs.readFileSync(legacyLog)); fs.unlinkSync(legacyLog); } catch { /* keep going */ }
}
