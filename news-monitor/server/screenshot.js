// Page screenshots through Playwright (optional dependency). One shared browser, closed when idle.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { log } from './log.js';

let browserP = null; let idleTimer = null; let unavailable = '';

async function browser() {
  if (unavailable) return null;
  if (!browserP) {
    browserP = (async () => {
      let pw = null;
      for (const load of [() => import('playwright'), () => createRequire(import.meta.url)('playwright'), () => import('playwright-core')]) {
        try { pw = await load(); if (pw?.chromium) break; } catch { /* try next */ }
      }
      if (!pw?.chromium) { unavailable = '截图不可用：未找到 Playwright（运行 npm run setup:screenshots）'; log('warn', 'screenshot', unavailable); browserP = null; return null; }
      // own Chromium first, then the Edge / Chrome already installed on the machine
      const attempts = [
        ...(process.env.NM_CHROMIUM ? [{ executablePath: process.env.NM_CHROMIUM }] : []),
        {}, { channel: 'msedge' }, { channel: 'chrome' },
      ];
      const errs = [];
      for (const a of attempts) {
        try { const b = await pw.chromium.launch({ headless: true, ...a }); log('info', 'screenshot', `截图浏览器：${a.channel || a.executablePath || 'Playwright Chromium'}`); return b; } catch (e) { errs.push(e.message.split('\n')[0]); }
      }
      unavailable = `截图不可用：未找到可用的浏览器（Edge / Chrome / Chromium）。${errs[0] || ''}`;
      log('warn', 'screenshot', unavailable);
      browserP = null; return null;
    })();
  }
  return browserP;
}

export function screenshotStatus() { return unavailable ? { ok: false, reason: unavailable } : { ok: true }; }

export async function takeScreenshot(url, outFile, { userAgent, timeoutSec = 30 } = {}) {
  const b = await browser(); if (!b) return false;
  clearTimeout(idleTimer);
  const ctx = await b.newContext({ viewport: { width: 1366, height: 900 }, userAgent, deviceScaleFactor: 1 });
  try {
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutSec * 1000 });
    await page.waitForTimeout(1500);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    const h = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 6000));
    await page.setViewportSize({ width: 1366, height: Math.max(900, h) });
    await page.screenshot({ path: outFile, fullPage: false });
    return true;
  } catch (e) {
    log('warn', 'screenshot', `截图失败 ${url}：${e.message.split('\n')[0]}`);
    return false;
  } finally {
    await ctx.close().catch(() => {});
    idleTimer = setTimeout(closeBrowser, 60000); idleTimer.unref?.();
  }
}

export async function closeBrowser() {
  const p = browserP; browserP = null;
  if (p) { const b = await p; await b?.close().catch(() => {}); }
}
