'use strict';
// ③ 炼知识：PPT_Agent 文档总结、LLMWiki 炼丹、写作经验、全景图
const { shell } = require('electron');
const { forward } = require('./forward');
const { pickFile } = require('./dialogs');

module.exports = (service) => ({
  // PPT_Agent 文档总结
  ...forward(service, 'summaryStart summaryListPage pluginCheck pluginEnable pluginExample pptAgentTasks pptAgentTaskFiles pptAgentRun pptAgentSetScopes pptAgentSetConfig pptAgentTest'),
  ...forward(service.summary, { pluginState: 'state', summaryPause: 'pause', summaryResume: 'resume', summaryCancel: 'cancel', summaryClear: 'clearFinished', summaryList: 'list' }),
  selectScript: () => pickFile('选择智能总结脚本', 'script', 'all'),
  // LLMWiki 炼丹
  ...forward(service, 'wikiIngest wikiIngestQueue wikiQueueFiles wikiFileBrief wikiPendingFiles wikiLint wikiFix wikiArchive wikiSourcesPage'),
  ...forward(service.wiki, 'state setConfig cancel queue queueAdd queueRemove queueClear pages explore filterInfo lastLint sourceDetail runs logs schema saveSchema', 'wiki'),
  ...forward(service.wiki, { wikiPage: 'readPage', wikiSources: 'sourcesList' }),
  wikiOpenDir: () => shell.openPath(service.wiki.dir),
  // 写作经验（炼丹越多，生成越好）
  ...forward(service, 'craftPagesPage'),
  ...forward(service.craft, 'overview detail toggle probe build', 'craft'),
  // 全景图
  ...forward(service, 'panoBuild'),
  ...forward(service.pano, 'list get state cancel export archSvg', 'pano'),
  ...forward(service.pano, { panoDelete: 'remove', panoRead: 'markRead' }),
  panoTranslate: (id, opts) => { service.pano.translateLater(id, opts || {}); return service.pano.trState(service.pano.load(id)); }, // 只加入后台队列，不等翻译完成（v3.34）
});
