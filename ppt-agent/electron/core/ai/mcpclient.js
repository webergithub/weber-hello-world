'use strict';
// MCP（Model Context Protocol）客户端（v3.41）：JSON-RPC 2.0，两种连接方式——
//   stdio：启动本机程序，按行收发 JSON（经 procs 登记，程序退出时一并结束）；
//   http ：Streamable HTTP（POST，答复为 JSON 或 SSE）；服务只支持旧的 HTTP + SSE 时自动改用（type = sse 时直接使用）。
// 只用到工具（tools/list、tools/call）；服务端发来的 ping 正常答复，其他请求（采样、文件夹等）一律回“不支持”。
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const procs = require('../base/procs');

const isWin = process.platform === 'win32';
const PROTOCOL = '2025-06-18';
const MAX_MSG = 32 * 1024 * 1024;
const ERR_KEEP = 6000;
const ACCEPT = 'application/json, text/event-stream';

// 本机程序只拿到运行所需的环境变量（与 MCP 官方 SDK 相同的做法），其余要在“环境变量”里写明
const ENV_KEEP = isWin
  ? ['APPDATA', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'OS', 'PATH', 'PATHEXT', 'PROCESSOR_ARCHITECTURE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERNAME', 'USERPROFILE', 'WINDIR']
  : ['HOME', 'LANG', 'LC_ALL', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'TMPDIR', 'USER'];
const ENV_NET = ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'NPM_CONFIG_REGISTRY', 'PIP_INDEX_URL', 'UV_INDEX_URL'];
function baseEnv(src = process.env) {
  const keep = new Set([...ENV_KEEP, ...ENV_NET]); const out = {};
  for (const [k, v] of Object.entries(src)) if (keep.has(k.toUpperCase()) && v != null && !String(v).startsWith('()')) out[k] = v;
  return out;
}
const envOf = (env, k) => { const n = Object.keys(env).find((x) => x.toUpperCase() === k); return n ? env[n] : ''; };

/** Windows：按 PATH + PATHEXT 找到程序（npx → npx.cmd）；找不到返回 null */
function which(cmd, env, cwd, win = isWin) {
  const P = win ? path.win32 : path;
  const exts = win ? (envOf(env, 'PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const names = win && !exts.some((e) => cmd.toLowerCase().endsWith(e.toLowerCase())) ? exts.map((e) => cmd + e) : [cmd];
  const dirs = /[\\/]/.test(cmd) ? [P.isAbsolute(cmd) ? '' : cwd || process.cwd()] : envOf(env, 'PATH').split(win ? ';' : ':').filter(Boolean);
  for (const d of dirs) for (const n of names) { const f = d ? P.join(d.replace(/^"|"$/g, ''), n) : n; try { if (fs.statSync(f).isFile()) return f; } catch { /* 下一个 */ } }
  return null;
}
// .cmd / .bat 只能经 cmd.exe 启动：参数先按 C 运行库规则加引号，再转义 cmd 的特殊字符（同 cross-spawn，批处理会再解析一次，所以转义两遍）
const META = /([()\][%!^"`<>&|;, *?])/g;
function cmdArg(a) { let s = String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1'); s = `"${s}"`.replace(META, '^$1'); return s.replace(META, '^$1'); }
function winCommand(file, args, comspec) {
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args, opts: {} };
  return { file: comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[path.win32.normalize(file).replace(META, '^$1'), ...args.map(cmdArg)].join(' ')}"`], opts: { windowsVerbatimArguments: true } };
}

/** 逐块读入的 SSE → 事件 { event, data, id } */
function sseParser(on) {
  let buf = '', ev = { event: '', data: [], id: '' };
  return (chunk) => {
    buf += chunk;
    if (buf.length > MAX_MSG) throw new Error('服务返回的内容过大');
    for (;;) {
      const m = /\r\n|\n|\r(?!$)/.exec(buf);
      if (!m) return;
      const line = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
      if (!line) { if (ev.data.length) on({ event: ev.event || 'message', data: ev.data.join('\n'), id: ev.id }); ev = { event: '', data: [], id: ev.id }; continue; }
      if (line[0] === ':') continue;
      const i = line.indexOf(':'); const k = i < 0 ? line : line.slice(0, i); const v = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (k === 'data') ev.data.push(v); else if (k === 'event') ev.event = v; else if (k === 'id') ev.id = v;
    }
  };
}

class StdioLink {
  constructor(o) { this.o = o; this.err = ''; this.child = null; this.closed = false; }
  async open() {
    const { command, args = [], cwd } = this.o;
    const env = { ...baseEnv(), ...(this.o.env || {}) };
    if (cwd && !fs.existsSync(cwd)) throw new Error(`工作目录不存在：${cwd}`);
    let run = { file: command, args, opts: {} };
    if (isWin) { const f = which(command, env, cwd); if (!f) throw this.missing(); run = winCommand(f, args, envOf(env, 'COMSPEC')); }
    const c = spawn(run.file, run.args, { cwd: cwd || undefined, env, windowsHide: true, detached: !isWin, stdio: ['pipe', 'pipe', 'pipe'], ...run.opts });
    this.child = c;
    await new Promise((res, rej) => { c.once('spawn', res); c.once('error', (e) => rej(e.code === 'ENOENT' ? this.missing() : new Error(`程序无法启动：${e.message}`))); });
    procs.track(c, `MCP ${this.o.name || ''}`.trim());
    c.on('error', () => {});
    c.stdin.on('error', () => {}); // 程序已退出时写入会报错，由 exit 处理
    c.stderr.setEncoding('utf8'); c.stderr.on('data', (d) => { this.err = (this.err + d).slice(-ERR_KEEP); });
    let buf = ''; c.stdout.setEncoding('utf8');
    c.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { this.err = (`${this.err}${line}\n`).slice(-ERR_KEEP); continue; } // 有的程序把日志也写到标准输出
        this.o.onMessage(m);
      }
      if (buf.length > MAX_MSG) this.close('程序输出的内容过大');
    });
    c.once('close', (code, sig) => { if (!this.closed) { this.closed = true; this.o.onClose(new Error(`程序已退出（${sig || `代码 ${code}`}）${this.tail()}`)); } });
  }
  missing() { return new Error(`找不到命令“${this.o.command}”：请先安装它，或填写程序的完整路径${/^(npx|npm|node)$/i.test(this.o.command) ? '（需要 Node.js）' : /^(uvx|uv)$/i.test(this.o.command) ? '（需要 uv）' : ''}`); }
  tail() { const t = this.err.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).filter((l) => l.trim() && !/^npm (notice|warn)|A complete log of this run/i.test(l.trim())).slice(-6).join('\n').slice(-600); return t ? `：${t}` : ''; }
  async send(m) { if (this.closed || !this.child) throw new Error('程序没有在运行'); this.child.stdin.write(`${JSON.stringify(m)}\n`); }
  close(why) {
    if (this.closed) return;
    this.closed = true;
    const c = this.child;
    if (c && c.pid && c.exitCode === null) { try { c.stdin.end(); } catch { /* ignore */ } const t = setTimeout(() => { if (c.exitCode === null) procs.killTree(c.pid); }, 1500); if (t.unref) t.unref(); c.once('exit', () => clearTimeout(t)); }
    if (why) this.o.onClose(new Error(why));
  }
}

const netErr = (e) => { const c = e && e.cause && (e.cause.code || e.cause.message); return new Error(`连接失败：${c || (e && e.message) || e}`); };
class HttpLink {
  constructor(o) { this.o = o; this.session = null; this.version = null; this.closed = false; this.ac = new AbortController(); this.legacy = o.type === 'sse'; this.post = this.legacy ? null : o.url; this.err = ''; }
  fetch(url, init) { return (this.o.fetchImpl || globalThis.fetch)(url, init); }
  headers(extra = {}) { return { ...(this.o.headers || {}), ...(this.session ? { 'Mcp-Session-Id': this.session } : {}), ...(this.version ? { 'MCP-Protocol-Version': this.version } : {}), ...extra }; }
  async open() { if (this.legacy) await this.openSse(); }
  /** 请求；只跟随同一站点内的跳转，避免把请求头里的密钥带到别的站点 */
  async req(url, init) {
    let u = url;
    for (let i = 0; i < 4; i++) {
      let r; try { r = await this.fetch(u, { ...init, redirect: 'manual' }); } catch (e) { if (init.signal && init.signal.aborted) throw e; throw netErr(e); }
      if (![301, 302, 303, 307, 308].includes(r.status)) return r;
      const to = new URL(r.headers.get('location') || '', u);
      if (to.origin !== new URL(u).origin) throw new Error(`服务要求跳转到另一个站点（${to.origin}），请直接填写该地址`);
      u = to.href; if (r.body) r.body.cancel().catch(() => {});
    }
    throw new Error('服务跳转次数过多');
  }
  async fail(r) {
    let t = ''; try { t = (await r.text()).replace(/\s+/g, ' ').trim().slice(0, 300); } catch { /* 没有正文 */ }
    const e = new Error(r.status === 401 || r.status === 403 ? `服务拒绝访问（${r.status}）：请在“请求头”中填写有效的授权信息，例如 Authorization` : `服务返回 ${r.status}${t ? `：${t}` : ''}`);
    e.status = r.status; return e;
  }
  async stream(body, on) {
    const dec = new TextDecoder(); const feed = sseParser(on); const rd = body.getReader();
    for (;;) { const { done, value } = await rd.read(); if (done) return; feed(dec.decode(value, { stream: true })); }
  }
  async openSse() {
    const r = await this.req(this.o.url, { method: 'GET', headers: this.headers({ Accept: 'text/event-stream' }), signal: this.ac.signal });
    if (!r.ok) throw await this.fail(r);
    if (!/text\/event-stream/i.test(r.headers.get('content-type') || '')) throw new Error('这个地址不是 MCP 服务（没有返回事件流）');
    await new Promise((res, rej) => {
      this.stream(r.body, (e) => {
        if (e.event === 'endpoint') { const u = new URL(e.data.trim(), this.o.url); if (u.origin !== new URL(this.o.url).origin) { rej(new Error('服务给出的收发地址在另一个站点，已拒绝')); return; } this.post = u.href; res(); return; }
        this.deliver(e.data);
      }).then(() => { rej(new Error('连接被服务关闭')); this.drop(new Error('连接被服务关闭')); }, (e) => { rej(e); this.drop(netErr(e)); });
    });
  }
  drop(e) { if (!this.closed) { this.closed = true; this.o.onClose(e); } }
  deliver(text) { let m; try { m = JSON.parse(text); } catch { return; } for (const x of Array.isArray(m) ? m : [m]) this.o.onMessage(x); }
  /** 发一条消息；signal 只中断这一次请求 */
  async send(m, signal) {
    if (this.closed) throw new Error('连接已关闭');
    const sg = signal ? AbortSignal.any([signal, this.ac.signal]) : this.ac.signal;
    const r = await this.req(this.post, { method: 'POST', headers: this.headers({ 'Content-Type': 'application/json', Accept: ACCEPT }), body: JSON.stringify(m), signal: sg });
    const sid = r.headers.get('mcp-session-id'); if (sid) this.session = sid;
    if (!r.ok) throw await this.fail(r);
    if (this.legacy || r.status === 202 || r.status === 204) { if (r.body) r.body.cancel().catch(() => {}); return; }
    const ct = r.headers.get('content-type') || '';
    if (/text\/event-stream/i.test(ct)) { await this.stream(r.body, (e) => this.deliver(e.data)); if (m.id != null && m.method) this.o.onMessage({ id: m.id, error: { code: -32000, message: '服务没有给出结果就结束了答复' } }); return; }
    const t = await r.text();
    if (/json/i.test(ct)) { if (t.length > MAX_MSG) throw new Error('服务返回的内容过大'); this.deliver(t); return; }
    if (m.id != null && m.method) throw new Error('这个地址不是 MCP 服务（返回的不是 JSON）');
  }
  close() {
    if (this.closed) return; this.closed = true;
    if (this.session && !this.legacy) this.fetch(this.post, { method: 'DELETE', headers: this.headers(), signal: AbortSignal.timeout(3000) }).catch(() => {});
    this.ac.abort();
  }
  tail() { return ''; }
}

class McpClient {
  /** cfg = { name, type: stdio|http|sse, command, args, env, cwd, url, headers }；opts = { version, fetchImpl, onClose, onToolsChanged } */
  constructor(cfg, opts = {}) { this.cfg = cfg; this.opts = opts; this.seq = 0; this.wait = new Map(); this.link = null; this.server = null; this.last = Date.now(); this.dead = false; }
  make(type) {
    const o = { ...this.cfg, type, fetchImpl: this.opts.fetchImpl, onMessage: (m) => this.onMessage(m), onClose: (e) => { if (this.link === l) this.onClose(e); } };
    const l = type === 'stdio' ? new StdioLink(o) : new HttpLink(o);
    return l;
  }
  async connect({ signal, timeoutMs = 60000 } = {}) {
    const init = async (type) => {
      this.link = this.make(type);
      await this.link.open();
      const r = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'PPT-Agent', version: this.opts.version || '0' } }, { signal: sg });
      this.link.version = r.protocolVersion || PROTOCOL;
      this.server = { name: (r.serverInfo && (r.serverInfo.title || r.serverInfo.name)) || '', version: (r.serverInfo && r.serverInfo.version) || '', protocol: this.link.version, hasTools: !!(r.capabilities && r.capabilities.tools), instructions: String(r.instructions || '').slice(0, 4000) };
      await this.link.send({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch((e) => { if (type === 'stdio') throw e; });
    };
    const deadline = AbortSignal.timeout(timeoutMs);
    const sg = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let off; const cut = new Promise((_, rej) => { off = () => rej(new Error(signal && signal.aborted ? '已中止' : `${Math.round(timeoutMs / 1000)} 秒内没有连上${this.link ? this.link.tail() : ''}`)); sg.addEventListener('abort', off, { once: true }); });
    const go = async () => {
      if (this.cfg.type === 'stdio' || this.cfg.type === 'sse') return init(this.cfg.type);
      try { return await init('http'); } catch (e) {
        if (sg.aborted || ![400, 404, 405, 406, 415].includes(e.status)) throw e;
        const old = this.link; this.link = null; old.close();
        try { return await init('sse'); } catch { throw e; } // 两种方式都不行时报第一次的错误
      }
    };
    const p = go();
    try { await Promise.race([p, cut]); } catch (e) { p.catch(() => {}); this.close(); throw e; } finally { sg.removeEventListener('abort', off); }
    return this.server;
  }
  onMessage(m) {
    this.last = Date.now();
    if (!m || typeof m !== 'object') return;
    if (m.method) {
      if (m.id != null) this.link.send(m.method === 'ping' ? { jsonrpc: '2.0', id: m.id, result: {} } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not supported by this client' } }).catch(() => {});
      else if (m.method === 'notifications/tools/list_changed' && this.opts.onToolsChanged) this.opts.onToolsChanged();
      return;
    }
    const w = this.wait.get(m.id);
    if (!w) return;
    this.wait.delete(m.id);
    if (m.error) w.rej(Object.assign(new Error(String(m.error.message || '服务返回错误').slice(0, 1000)), { code: m.error.code })); else w.res(m.result || {});
  }
  onClose(e) { if (this.dead) return; this.dead = true; for (const w of this.wait.values()) w.rej(e); this.wait.clear(); if (this.opts.onClose) this.opts.onClose(e); }
  async request(method, params, { signal, timeoutMs = 120000 } = {}) {
    if (this.dead || !this.link) throw new Error('连接已关闭');
    const id = ++this.seq; const link = this.link; this.last = Date.now();
    const deadline = AbortSignal.timeout(timeoutMs);
    const sg = signal ? AbortSignal.any([signal, deadline]) : deadline;
    if (sg.aborted) throw new Error('已中止');
    return new Promise((resolve, reject) => {
      const done = (f) => (x) => { sg.removeEventListener('abort', stop); this.wait.delete(id); this.last = Date.now(); f(x); };
      const stop = () => { if (method !== 'initialize') link.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'cancelled' } }).catch(() => {}); done(reject)(new Error(signal && signal.aborted ? '已中止' : `${Math.round(timeoutMs / 1000)} 秒内没有答复`)); };
      sg.addEventListener('abort', stop, { once: true });
      this.wait.set(id, { res: done(resolve), rej: done(reject) });
      link.send({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }, sg).catch((e) => { const w = this.wait.get(id); if (w) w.rej(e); });
    });
  }
  async listTools(o) {
    const out = []; let cursor;
    for (let i = 0; i < 50; i++) { const r = await this.request('tools/list', cursor ? { cursor } : {}, { timeoutMs: 60000, ...o }); out.push(...(Array.isArray(r.tools) ? r.tools : [])); cursor = r.nextCursor; if (!cursor) break; }
    return out.filter((t) => t && typeof t.name === 'string' && t.name);
  }
  callTool(name, args, o) { return this.request('tools/call', { name, arguments: args || {} }, o); }
  get busy() { return this.wait.size > 0; }
  close() { if (this.link) this.link.close(); this.onClose(new Error('连接已关闭')); }
}

module.exports = { McpClient, sseParser, baseEnv, which, winCommand, cmdArg, PROTOCOL };
