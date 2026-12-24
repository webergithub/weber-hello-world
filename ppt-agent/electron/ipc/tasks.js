'use strict';
// ① 收资料：添加目录、解析任务、定时监测
const { localRoots } = require('../core/service');
const { forward } = require('./forward');

module.exports = (service) => ({
  ...forward(service, `docTypes addTask addAllLocalTask tasks taskDetail taskDetailPage subtaskFiles taskTree dirFiles history queueState
    startTask pauseTask resumeTask cancelTask startAll moveTask deleteTasks reparseFiles setTaskWatch watchInfo`),
  localRoots: () => localRoots(),
  runWatch: (ids) => service.runWatch('手动增量扫描', ids || null),
});
