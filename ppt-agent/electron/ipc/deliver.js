'use strict';
// ⑤ 交付：导出 PPT / Markdown、PPT 处理（底色 / 字体 / 翻译）、讲解词
const { forward } = require('./forward');
const { pickFile } = require('./dialogs');

module.exports = (service) => ({
  ...forward(service, 'exportSlides mdExportFiles mdExportResolve mdExport'),
  // PPT 处理
  ...forward(service.proc, 'file page resolve fonts texts pairs importNow', 'proc'),
  ...forward(service.ptasks, 'submit list pages redo resume choose remove archive', 'ptask'), // PPT 处理的任务
  ...forward(service.procFiles, 'list use remove', 'procFiles'), // 上传过的文件
  ...forward(service.fix, 'get page choose redo make', 'fix'), // AI 校验字体和排版
  ...forward(service, 'listPptx convertHistory convertHistoryResult convertHistoryDelete getConvertRules setConvertRules resetConvertRules'),
  // 讲解词：生成（讲解技能）、翻译、写回 PPT 备注
  ...forward(service, 'generateNotes notesGenFile notesSkillDir translateNotes writeBackNotes writeBackNotesBatch notesChanges notesWritebackHistory'),
  ...forward(service.notesGen, { notesGenState: 'state', notesGenSetConfig: 'setConfig', notesGenHistory: 'history', notesGenCancel: 'cancel' }),
  ...forward(service.notesGen, 'skillGet skillTemplate skillSave skillCopy skillDelete skillRestore', 'notes'),
  notesSkillImport: async (category) => { const f = await pickFile('导入讲解技能', 'skill'); return f && service.notesGen.skillImport(f, category); },
});
