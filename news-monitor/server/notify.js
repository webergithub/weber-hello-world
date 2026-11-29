import { run, now, get } from './db.js';
import { emit } from './events.js';
import { log } from './log.js';

/** Every notification is stored (time, category, level, message, jump target) and pushed live. */
export function notify({ category, level = 'info', message, target = {}, topicId = null }) {
  const r = run('INSERT INTO notifications(time, category, level, message, target, topic_id) VALUES(?,?,?,?,?,?)', now(), category, level, message, JSON.stringify(target), topicId);
  const row = get('SELECT * FROM notifications WHERE id = ?', r.lastInsertRowid);
  emit('notification', { ...row, target });
  log(level === 'error' ? 'error' : 'info', 'notify', message, { topicId });
  return row;
}
