// Server-sent events hub. Events are batched (~150 ms) so a busy crawl never floods the UI.
const clients = new Set();
let queue = [];
let timer = null;
let seq = 0;

export function addClient(res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write('retry: 3000\n\n');
  clients.add(res);
  res.on('close', () => clients.delete(res));
}

export function emit(type, data) {
  queue.push({ seq: ++seq, type, data });
  if (!timer) timer = setTimeout(flush, 150);
}

function flush() {
  timer = null;
  if (!queue.length) return;
  // keep only the latest progress per run; keep everything else
  const latest = new Map();
  const out = [];
  for (const e of queue) {
    if (e.type === 'run.progress') latest.set(e.data.id, e);
    else out.push(e);
  }
  out.push(...latest.values());
  queue = [];
  const payload = `data: ${JSON.stringify(out)}\n\n`;
  for (const c of clients) c.write(payload);
}

setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000).unref();
