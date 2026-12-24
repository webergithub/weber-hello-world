'use strict';
// 界面可以调用的全部接口（window.ppta.call），按使用故事线分文件：收资料 → 整理 → 炼知识 → 找与问 → 做 PPT → 交付 + 底座
const crashlog = require('../core/base/crashlog');
const ctx = require('../app/ctx');

const STEPS = ['tasks', 'organize', 'refine', 'find', 'make', 'deliver', 'system'];

/** 组成接口表；同一个名字写了两次时启动就报错 */
function buildApi(service) {
  const api = {};
  for (const s of STEPS) {
    for (const [name, fn] of Object.entries(require(`./${s}`)(service))) {
      if (api[name]) throw new Error(`接口 ${name} 重复（${s}.js）`);
      api[name] = fn;
    }
  }
  return api;
}

const words = (s) => new Set(s.trim().split(/\s+/));
// 崩溃报告中的“最近操作”：轮询类接口不记
const QUIET = words('lastRun userActivity clientLog memInfo wikiState workState notesGenState snapInfo logTail mcpSummary mcpList getConfig jobsList gsSync gsSearch gsOpen dataRev slideDetail');
// 参数里可能有密钥：崩溃报告只记接口名
const SECRET = words('pptAgentSetConfig pptAgentTest setConfig testMail mcpSave mcpPreview mcpImport mcpEnable');
// 本来就要等用户或外部程序：不算慢接口
const PATIENT = words('mcpTest mcpPickFile mcpExport wikiQuery selectDir selectFiles saveFile');
const brief = (a) => { if (!a || !a.length) return ''; try { const t = JSON.stringify(a); return `(${t.length > 120 ? t.slice(0, 120) + '…' : t.slice(1, -1)})`; } catch { return ''; } };

/** 把界面的一次调用交给对应接口，并留下日志 / 崩溃报告线索 */
function dispatcher(api) {
  const SLOW = Number(process.env.PPTA_SLOW_IPC) || 0; // 测试用：模拟主进程很慢（毫秒），检查界面不等数据也能打开
  const PERF = process.env.PPTA_PERF === '1' ? (global.__pptaPerf = []) : null; // 性能剖析：记录每个接口的耗时与返回数据大小
  return async (method, args) => {
    const fn = Object.prototype.hasOwnProperty.call(api, method) ? api[method] : null;
    if (!fn) throw new Error('未知接口 ' + method);
    const t0 = Date.now(); ctx.lastCall = method;
    if (SLOW) await new Promise((r) => setTimeout(r, SLOW));
    if (!QUIET.has(method)) crashlog.crumb('接口', `${method}${SECRET.has(method) ? '' : brief(args)}`);
    try {
      const r = await fn(...(args || []));
      if (PERF) { let bytes = 0; try { bytes = r === undefined ? 0 : JSON.stringify(r).length; } catch { bytes = -1; } PERF.push({ method, ms: Date.now() - t0, bytes, at: t0 }); if (PERF.length > 5000) PERF.splice(0, 1000); }
      return r;
    } catch (e) {
      ctx.log('ipc').error(`接口 ${method} 出错`, e);
      crashlog.crumb('出错', `${method}：${e && e.message}`);
      throw e;
    } finally {
      const ms = Date.now() - t0;
      if (ms > 1000 && !PATIENT.has(method)) ctx.log('ipc').warn(`接口 ${method} 耗时 ${ms}ms`); // 便于定位“卡顿”
    }
  };
}

module.exports = { buildApi, dispatcher };
