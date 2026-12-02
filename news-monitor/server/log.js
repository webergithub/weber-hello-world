// One log file for the whole app (JSON lines). Every operation goes through here.
// Errors carry their stack so the file alone is enough to analyse a problem.
import fs from 'node:fs';
import { LOG_FILE, LOG_FALLBACK_FROM } from './paths.js';
import { emit } from './events.js';

const LEVELS = ['debug', 'info', 'warn', 'error'];
const MAX_BYTES = 20 * 1024 * 1024; const KEEP_BYTES = 5 * 1024 * 1024;

// keep the single file bounded: when it grows past 20 MB keep the newest 5 MB (whole lines)
function trim() {
  try {
    const st = fs.statSync(LOG_FILE); if (st.size <= MAX_BYTES) return;
    const fd = fs.openSync(LOG_FILE, 'r'); const buf = Buffer.alloc(KEEP_BYTES); fs.readSync(fd, buf, 0, KEEP_BYTES, st.size - KEEP_BYTES); fs.closeSync(fd);
    const text = buf.toString('utf8'); fs.writeFileSync(LOG_FILE, text.slice(text.indexOf('\n') + 1));
  } catch { /* ignore */ }
}
trim(); setInterval(trim, 3600e3).unref?.();

export const logFile = () => ({ file: LOG_FILE, fallbackFrom: LOG_FALLBACK_FROM || null });

/** Log an error with its stack (and cause chain). */
export function logError(module, err, message = '', ctx = {}) {
  const e = err instanceof Error ? err : new Error(String(err));
  const cause = e.cause ? ` ← ${e.cause.message || e.cause}` : '';
  return log('error', module, `${message ? `${message}：` : ''}${e.message}${cause}`, { ...ctx, stack: e.stack, code: e.code });
}

export function log(level, module, message, ctx = {}) {
  const entry = { time: new Date().toISOString(), level, module, message, ...ctx };
  try { fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n'); } catch { /* disk issue: keep running */ }
  if (level !== 'debug') emit('log', entry);
  if (process.env.NM_LOG_STDOUT) console.log(`[${level}] ${module}: ${message}`);
  return entry;
}

export function readLog({ level, q, topicId, limit = 2000 } = {}) {
  let lines = [];
  try { lines = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(Boolean); } catch { return []; }
  const minIdx = level ? LEVELS.indexOf(level) : 0;
  const out = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    let e; try { e = JSON.parse(lines[i]); } catch { continue; }
    if (LEVELS.indexOf(e.level) < minIdx) continue;
    if (topicId && String(e.topicId) !== String(topicId)) continue;
    if (q && !JSON.stringify(e).toLowerCase().includes(q.toLowerCase())) continue;
    out.push(e);
  }
  return out.reverse();
}

export function clearLog() { fs.writeFileSync(LOG_FILE, ''); }
