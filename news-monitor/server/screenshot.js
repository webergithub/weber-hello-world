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
      try {
        let pw; try { pw = await import('playwright'); } catch { pw = createRequire(import.meta.url)('playwright'); }
        const { chromium } = pw;
        const opts = { headless: true };
        if (process.env.NM_CHROMIUM) opts.executablePath = process.env.NM_CHROMIUM;
        return await chromium.launch(opts);
      } catch (e) {
        unavailable = `截图不可用：${e.message.split('\n')[0]}（安装：npm i playwright && npx playwright install chromium）`;
        log('warn', 'screenshot', unavailable);
        browserP = null; return null;
      }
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
