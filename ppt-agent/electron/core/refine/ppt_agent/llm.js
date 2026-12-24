'use strict';
// PPT_Agent 大模型接入层（v3.20 起只是通用模块 agent-model 的一层薄包装）：
// 连接、协议、加密保存 API Key、联网开关、测试连接都在 ../agent-model（技能 agent-model-connection 的参考实现）；
// 这里只指定 PPT_Agent 的配置位置（config.pptAgent）、User-Agent 与提示文字。
const am = require('../../agent-model');

class PptAgentLlm extends am.ModelConnection {
  constructor(service) {
    super({
      getConfig: () => service.config.pptAgent || {},
      log: { info: (...a) => service.log.info(...a), warn: (...a) => service.log.warn(...a) },
      userAgent: `PPT_Agent/${service.appVersion || ''}`,
      text: { name: 'PPT_Agent 大模型', where: '设置 → PPT_Agent', network: '允许连接内网大模型' },
    });
    this.svc = service;
  }
  agentCfg() { return this.svc.config.pptAgent || {}; }
}

module.exports = { PptAgentLlm, DEFAULTS: am.DEFAULTS, seal: am.seal, unseal: am.unseal, describe: am.describe, protocolOf: am.protocolOf, isLocal: am.isLocal };
