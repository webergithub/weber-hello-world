'use strict';
// ④ 做 PPT：工作模式（分步 / 一次生成、技能、MCP 工具）、挑选现有页面
const fs = require('fs');
const path = require('path');
const { dialog, shell } = require('electron');
const ctx = require('../app/ctx');
const { forward } = require('./forward');
const { pickFile } = require('./dialogs');

module.exports = (service) => {
  const { work, deck, mcp } = service;
  const step = (name) => (id, ...args) => work.step(name, id, ...args); // 分步生成的某一步
  return {
    // 工作模式
    ...forward(service, 'workStart workTemplateInfo workOutline'),
    ...forward(work, `state cancel pause resume runs run deleteRuns setConfig doc docSave uploadSlides uploadSlide templatePrompts fileHistory refProbe setStyle
      skillGet skillTemplate skillSave skillCopy skillDelete skillRestore`, 'work'),
    ...forward(work, { workSkills: 'skillList' }),
    workOriginal: step('makeOriginal'),
    workAnalyze: step('pipeAnalyze'),
    workResearch: step('pipeResearch'),
    workRefAdd: step('refAdd'),
    workRefSet: step('refSet'),
    workWrite: step('pipeWrite'),
    workBuild: step('pipeBuild'),
    workSkillImport: async () => { const f = await pickFile('导入技能', 'skill'); return f && work.skillImport(f); },
    workSkillsDir: () => { const d = path.join(service.dataDir, 'work-skills'); fs.mkdirSync(d, { recursive: true }); return shell.openPath(d); },
    workOpenDir: (id) => { const r = work.run(id); if (r && r.dir) shell.openPath(path.join(service.dataDir, r.dir)); },
    // MCP 服务（参数里可能有密钥，见 index.js 的 SECRET）
    ...forward(mcp, 'list summary save preview test remove find', 'mcp'),
    mcpImport: (src, pick) => mcp.importFrom(src || {}, Array.isArray(pick) ? pick : null),
    mcpEnable: (id, on, seen) => mcp.setEnabled(id, !!on, seen),
    mcpTools: (id, names, on) => mcp.setTools(id, names || [], !!on),
    mcpPickFile: async () => { const f = await pickFile('导入 MCP 服务', 'mcp', 'all'); return f && mcp.offer(f); },
    mcpExport: async (ids) => {
      const r = await dialog.showSaveDialog(ctx.win, { title: '导出 MCP 配置', defaultPath: 'mcp-servers.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (r.canceled || !r.filePath) return null;
      fs.writeFileSync(r.filePath, mcp.exportJson(Array.isArray(ids) && ids.length ? ids : null), 'utf8');
      return r.filePath;
    },
    // 挑选现有页面（原智能生成）
    ...forward(service, 'smartCandidates generateDeck unifyDeck genHistorySave'),
    ...forward(deck, 'state plan cancel skills saveSkill copySkill deleteSkill restoreSkill', 'deck'),
    ...forward(deck, { deckSkillTemplate: 'template', deckSetSkill: 'setActive', deckReport: 'writeReport', genHistory: 'history', genHistoryGet: 'historyGet', genHistoryDelete: 'historyDelete' }),
    deckImportSkill: async () => { const f = await pickFile('导入 PPT Skill', 'skill'); return f && deck.importSkill(f); },
    // 相同内容的上次结果（v3.39）
    ...forward(service.last, { lastRun: 'find' }),
  };
};
