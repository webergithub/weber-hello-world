'use strict';
// agent-model：通用的大模型连接与配置模块（技能 agent-model-connection 的参考实现）。
// 用法（主进程）：
//   const am = require('./agent-model');
//   const conn = new am.ModelConnection({ getConfig: () => config.ai, log, userAgent: 'MyApp/1.0', text: { where: '设置 → 大模型' } });
//   conn.box = safeStorage; conn.fetchImpl = (u, o) => net.fetch(u, o);           // Electron：加密 Key、走系统代理
//   const ai = new am.TaskGateway({ connection: conn, log, fake: () => process.env.MYAPP_FAKE_LLM === '1' }).register(PROMPTS);
//   await ai.require('summarize', { text });                                     // 功能代码只按任务调用
//   setConfig({ ai: am.sanitizePatch(conn, patchFromUi).patch });                // 保存配置（明文 Key → 加密）
//   ui 拿 am.publicConfig(config.ai) 与 conn.state()；测试按钮调 conn.test({ ...表单, once })
const { ModelConnection, DEFAULTS, PROTOCOLS, protocolOf, isLocal, hostOf, describe, sanitizePatch, publicConfig, transport } = require('./connection');
const { TaskGateway, parseJson } = require('./gateway');
const { seal, unseal } = require('./keys');

module.exports = { ModelConnection, TaskGateway, DEFAULTS, PROTOCOLS, PROVIDERS: transport.PROVIDERS, protocolOf, isLocal, hostOf, describe, sanitizePatch, publicConfig, parseJson, seal, unseal, transport };
