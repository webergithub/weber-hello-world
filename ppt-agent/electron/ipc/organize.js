'use strict';
// ② 整理：资料库、标签、词条、相似分组、统计
const fs = require('fs');
const { forward } = require('./forward');
const { pickFile, saveFile } = require('./dialogs');

module.exports = (service) => ({
  ...forward(service, `library libraryPage fileDetail slideDetail related categories updateSlideText recycleFiles recycleList restoreRecycled purgeRecycled
    groups groupsPage rescanGroups computeRelationsNow tagEdit tagBlock tagFileRows
    stats overview analytics analyticsPage snap snapInfo dataRev`),
  ...forward(service, { rebuild: 'rebuildAll', repairText: 'repairTextEncoding' }),
  ...forward(service.utags, 'catalog colors saveDef rename restore ops undo', 'tag'),
  ...forward(service.utags, 'tagFiles'),
  ...forward(service, 'glossaryList glossarySave glossaryEnable glossaryDelete glossaryRestore glossaryApply'),
  glossaryExportFile: async (ids) => {
    const out = await saveFile(`PPT智能体_词条_${new Date().toISOString().slice(0, 10)}.txt`, 'txt', 'glossary');
    if (out) fs.writeFileSync(out, '\uFEFF分类|中文同义词|English synonyms\r\n' + service.glossaryExport(ids), 'utf8');
    return out;
  },
  glossaryImportFile: async () => {
    const file = await pickFile('导入词条', 'glossary');
    return file && { ...service.glossaryImport(fs.readFileSync(file, 'utf8')), file };
  },
});
