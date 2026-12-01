// agent-model-connection · wire protocols. Each adapter: chat({ profile, key, system, user, maxTokens, signal }) → { text, tokens }.
import { spawn } from 'node:child_process';

async function openaiChat({ profile, key, system, user, maxTokens, signal }) {
  const url = profile.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (key) { headers.Authorization = `Bearer ${key}`; if (/azure\.com/i.test(profile.baseUrl)) headers['api-key'] = key; }
  const res = await fetch(url, {
    method: 'POST', signal, headers,
    body: JSON.stringify({ model: profile.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
  });
  if (!res.ok) throw httpError(res.status, await res.text());
  const data = await res.json();
  return { text: data.choices?.[0]?.message?.content || '', tokens: data.usage?.total_tokens || 0 };
}

async function anthropicChat({ profile, key, system, user, maxTokens, signal }) {
  let Anthropic;
  try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch { throw new Error('缺少依赖 @anthropic-ai/sdk（npm i @anthropic-ai/sdk）'); }
  const client = new Anthropic({ apiKey: key || 'none', baseURL: profile.baseUrl || undefined, maxRetries: 1 });
  const official = !profile.baseUrl || /api\.anthropic\.com/i.test(profile.baseUrl);
  const body = { model: profile.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] };
  let resp;
  try {
    // On the official API, opt into server-side refusal fallbacks.
    resp = official
      ? await client.beta.messages.create({ ...body, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
      : await client.messages.create(body, { signal });
  } catch (e) {
    if (e instanceof Anthropic.APIError && e.status) throw httpError(e.status, e.message);
    throw e;
  }
  if (resp.stop_reason === 'refusal') throw new Error('模型拒绝回答（refusal）');
  const text = resp.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { text, tokens: (resp.usage?.input_tokens || 0) + (resp.usage?.output_tokens || 0) };
}

/** Local script: receives {system,user,model,maxTokens} as JSON on stdin, prints the reply text on stdout. */
function commandChat({ profile, system, user, maxTokens, signal }) {
  return new Promise((resolve, reject) => {
    if (!profile.command) return reject(new Error('未填写脚本命令'));
    const child = spawn(profile.command, { shell: true, windowsHide: true, detached: process.platform !== 'win32' });
    let out = ''; let err = '';
    const kill = () => { try { if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F']); else process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
    signal?.addEventListener('abort', () => { kill(); reject(new DOMException('aborted', 'AbortError')); }, { once: true });
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve({ text: out.trim(), tokens: 0 }) : reject(new Error(`脚本退出码 ${code}：${err.trim().slice(0, 300)}`))));
    child.stdin.end(JSON.stringify({ system, user, model: profile.model, maxTokens }));
  });
}

export const ADAPTERS = { openai: openaiChat, anthropic: anthropicChat, command: commandChat };

/** List models offered by the endpoint (best effort). */
export async function listModels({ profile, key, signal }) {
  if (profile.protocol === 'anthropic') {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    const client = new Anthropic({ apiKey: key || 'none', baseURL: profile.baseUrl || undefined, maxRetries: 0 });
    const out = []; for await (const m of client.models.list({}, { signal })) out.push(m.id); return out;
  }
  if (profile.protocol === 'openai') {
    const res = await fetch(profile.baseUrl.replace(/\/+$/, '') + '/models', { signal, headers: key ? { Authorization: `Bearer ${key}` } : {} });
    if (!res.ok) throw httpError(res.status, await res.text());
    const j = await res.json(); return (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
  }
  return [];
}

function httpError(status, body) { const e = new Error(`HTTP ${status}: ${String(body).slice(0, 300)}`); e.status = status; return e; }

/** Human hint for a failed call. */
export function hintFor(err) {
  const msg = String(err?.message || err); const s = err?.status;
  if (s === 401 || s === 403 || /401|403|unauthori|invalid.*key|authentication/i.test(msg)) return 'Key 无效、过期或没有该模型的权限';
  if (s === 404 || /404|not.?found|does not exist/i.test(msg)) return '接口地址或模型名不正确（检查是否需要 /v1 后缀）';
  if (s === 429 || /429|rate|quota|余额|insufficient/i.test(msg)) return '请求过于频繁或额度不足';
  if (s >= 500) return '服务端故障，稍后重试';
  if (/timeout|timed out|aborted due to timeout/i.test(msg)) return '超时：网络慢或模型响应慢，可调大超时';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return '域名解析失败：检查地址或网络';
  if (/ECONNREFUSED/i.test(msg)) return '连接被拒绝：本地服务未启动或端口不对';
  if (/fetch failed|ECONNRESET|socket|proxy|certificate/i.test(msg)) return '网络不通、被代理拦截或证书问题（需要代理时设置 HTTPS_PROXY）';
  return '';
}
