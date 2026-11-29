// One log file for the whole app (JSON lines). Every operation goes through here.
import fs from 'node:fs';
import { LOG_FILE } from './paths.js';
import { emit } from './events.js';

const LEVELS = ['debug', 'info', 'warn', 'error'];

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
