'use strict';
// 启动选择窗口：在打开资料库之前选定数据目录，选完直接进入主界面（不需要重启）；关闭窗口 = 退出程序
const { BrowserWindow, dialog, ipcMain, nativeTheme } = require('electron');
const ctx = require('./ctx');
const boot = require('./bootstrap');
const { PREFS, BG, loadUi } = require('./window');

function chooseDataDir(current) {
  ctx.booting = true;
  return new Promise((resolve) => {
    let done = false;
    const w = new BrowserWindow({
      width: 760, height: 580, minWidth: 600, minHeight: 460, title: 'PPT智能体 · 选择数据目录', backgroundColor: BG(nativeTheme.shouldUseDarkColors), autoHideMenuBar: true, show: false,
      webPreferences: { ...PREFS },
    });
    w.setMenu(null);
    const finish = (dir) => {
      if (done) return;
      done = true;
      ipcMain.removeHandler('boot');
      resolve(dir);
      if (!w.isDestroyed()) w.destroy(); // 立即消失（close 要等主进程空下来，期间是一个没有内容的框）
    };
    const api = {
      info: () => ({
        version: require('../core/base/version').release, current: { ...boot.dirInfo(current), current: true },
        history: (boot.read().dataDirHistory || []).filter((d) => !boot.same(d, current)).map(boot.dirInfo),
        defaultDir: boot.defaultDir(), lastEstimate: boot.lastEstimate(),
      }),
      selectDir: async () => {
        const r = await dialog.showOpenDialog(w, { title: '选择保存解析数据的目录', properties: ['openDirectory', 'createDirectory'] });
        return r.canceled || !r.filePaths[0] ? null : boot.dirInfo(r.filePaths[0]);
      },
      choose: (dir, remember) => {
        if (!dir) throw new Error('请选择数据目录');
        try { boot.mustWrite(dir); } catch { throw new Error('该目录无法写入，请选择其他目录'); }
        boot.update((b) => { if (!process.env.PPTA_DATA_DIR) b.dataDir = dir; if (remember) b.askDataDir = false; });
        finish(dir);
        return true;
      },
      quit: () => { finish(null); return true; },
    };
    ipcMain.handle('boot', async (_e, method, args = []) => {
      if (!Object.prototype.hasOwnProperty.call(api, method)) throw new Error('未知接口 ' + method);
      return api[method](...args);
    });
    w.once('ready-to-show', () => w.show());
    w.on('closed', () => finish(null));
    loadUi(w, 'boot-datadir');
  });
}

module.exports = { chooseDataDir };
