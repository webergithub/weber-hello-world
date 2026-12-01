// agent-model-connection · provider presets.
// Each preset only pre-fills the form; every field stays editable. Never default to one vendor.
export const PROTOCOLS = {
  openai: 'OpenAI 兼容（/chat/completions）',
  anthropic: 'Anthropic Messages（/v1/messages）',
  command: '本地脚本（stdin JSON → stdout 文本）',
};

export const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', models: ['deepseek-chat', 'deepseek-reasoner'], keyHint: 'platform.deepseek.com → API Keys' },
  { id: 'qwen', name: '通义千问（阿里云百炼）', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max', 'qwen-turbo'], keyHint: '百炼控制台 → API-KEY' },
  { id: 'kimi', name: 'Kimi（月之暗面）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k2-0905-preview', 'moonshot-v1-32k'], keyHint: 'platform.moonshot.cn → API Key 管理' },
  { id: 'zhipu', name: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4-plus', 'glm-4-flash'], keyHint: 'open.bigmodel.cn → API Keys' },
  { id: 'doubao', name: '豆包（火山方舟）', protocol: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], keyHint: '方舟控制台 → API Key；模型填推理接入点 ID' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4o'], keyHint: 'platform.openai.com → API keys' },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], keyHint: 'console.anthropic.com → API Keys' },
  { id: 'azure', name: 'Azure OpenAI（兼容端点）', protocol: 'openai', baseUrl: 'https://<resource>.openai.azure.com/openai/v1', models: [], keyHint: 'Azure 门户 → 密钥和终结点' },
  { id: 'ollama', name: 'Ollama（本地）', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', models: ['qwen2.5:14b', 'llama3.1'], local: true, keyHint: '本地接口无需 Key' },
  { id: 'lmstudio', name: 'LM Studio（本地）', protocol: 'openai', baseUrl: 'http://localhost:1234/v1', models: [], local: true, keyHint: '本地接口无需 Key' },
  { id: 'command', name: '本地脚本', protocol: 'command', baseUrl: '', models: [], local: true, keyHint: '填写命令，如 python my_llm.py' },
  { id: 'custom', name: '自定义', protocol: 'openai', baseUrl: '', models: [], keyHint: '' },
];

export const isLocalUrl = (url) => /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?(\/|$)/i.test(url || '');
export const hostOf = (url) => { try { return new URL(url).host; } catch { return url || ''; } };
