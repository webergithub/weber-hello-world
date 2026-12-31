'use strict';
// ④ 找与问：智能搜索、LLMWiki 问答（会话与项目）、全局搜索
const { forward } = require('./forward');

module.exports = (service) => ({
  ...forward(service, { search: 'searchQuery', answer: 'ragAnswer' }),
  ...forward(service, 'searchHistory searchHistoryResult searchHistoryDelete searchHistoryClear'),
  ...forward(service.wiki, 'query askState askAct threads thread deleteThreads projects projectSave projectDelete moveToProject', 'wiki'),
  ...forward(service.gs, 'search open', 'gs'),
  lastOpened: (ids) => service.store.lastOpened(ids || []),
  recordView: (id) => { service.recordView(id); return true; },
  gsSync: (push) => { service.gs.sync(push); return true; },
});
