'use strict';
// 选择文件 / 目录、保存对话框（各步骤共用）
const fs = require('fs');
const path = require('path');
const { app, dialog } = require('electron');
const ctx = require('../app/ctx');
const boot = require('../app/bootstrap');

const TYPES = {
  ppt: ['PowerPoint', 'pptx pptm ppsx potx ppt'],
  docs: ['PPT / Word / PDF', 'pptx pptm ppsx potx ppt docx docm doc pdf'],
  refs: ['PPT / Word / PDF / Markdown / 文本', 'pptx pptm potx docx pdf md markdown txt'],
  script: ['脚本 / 程序', 'js cjs mjs py ps1 bat cmd exe'],
  skill: ['技能', 'md skill zip'],
  glossary: ['词条（文本 / CSV）', 'txt csv tsv'],
  mcp: ['MCP 配置', 'json jsonc'],
  all: ['所有文件', '*'],
  // 保存
  pptx: ['PowerPoint', 'pptx'], docx: ['Word', 'docx'], md: ['Markdown', 'md'], html: ['HTML', 'html'], svg: ['SVG 图片', 'svg'], png: ['PNG 图片', 'png'], log: ['日志', 'log txt'], txt: ['文本', 'txt'], json: ['JSON', 'json'],
};
const filter = (k) => ({ name: TYPES[k][0], extensions: TYPES[k][1].split(' ') });

/** 选一个文件，取消时返回 null；types 可以有多组（第一组是默认） */
async function pickFile(title, ...types) {
  const r = await dialog.showOpenDialog(ctx.win, { title, properties: ['openFile'], filters: types.map(filter) });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}
/** 选多个文件；kind = 'docs' PPT / Word / PDF 都可选，'refs' 另外可选 Markdown / 文本；默认只选 PPT */
async function selectFiles(title, kind) {
  const r = await dialog.showOpenDialog(ctx.win, { title: title || '选择 PPT 文件', properties: ['openFile', 'multiSelections'], filters: [filter(kind === 'refs' || kind === 'docs' ? kind : 'ppt')] });
  return r.canceled ? [] : r.filePaths;
}
async function selectDir(title, single) {
  const r = await dialog.showOpenDialog(ctx.win, { title: title || '选择要解析的 PPT / Word 目录', properties: single ? ['openDirectory', 'createDirectory'] : ['openDirectory', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
}
/** 保存对话框：按用途（key）记住上一次选择的目录 */
async function saveFile(defaultName, kind = 'pptx', key = 'export') {
  const last = (boot.read().lastDirs || {})[key];
  const dir = last && fs.existsSync(last) ? last : app.getPath('documents');
  const r = await dialog.showSaveDialog(ctx.win, { title: key === 'convert' ? '保存处理结果' : '导出', defaultPath: path.join(dir, defaultName), filters: [filter(TYPES[kind] ? kind : 'pptx')] });
  if (r.canceled) return null;
  boot.update((b) => { b.lastDirs = { ...(b.lastDirs || {}), [key]: path.dirname(r.filePath) }; });
  return r.filePath;
}

module.exports = { pickFile, selectFiles, selectDir, saveFile };
