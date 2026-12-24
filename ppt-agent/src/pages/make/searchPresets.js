// v3.35 工作模式的搜索地址预设（只用于一键填入，不会自动联网）
export const SEARCH_PRESETS = [
  ['必应（国内）', 'https://cn.bing.com/search?q={q}'],
  ['Bing（国际）', 'https://www.bing.com/search?q={q}'],
  ['DuckDuckGo', 'https://html.duckduckgo.com/html/?q={q}'],
  ['SearXNG（自建，JSON）', 'http://127.0.0.1:8080/search?q={q}&format=json'],
];
/** 打开联网检索前的确认；没有搜索地址时一并填入必应 → 要保存的设置，取消返回 null */
export function confirmWeb(cfg) {
  const url = (cfg && cfg.searchUrl) || SEARCH_PRESETS[0][1];
  let host = url; try { host = new URL(url.replace('{q}', 'x')).host; } catch { /* 原样显示 */ }
  if (!confirm(`允许工作模式联网检索？\n\n检索词会发送给搜索服务 ${host}，并读取搜到的公开网页；访问的网址记在工作记录与运行日志中。上传的文件和资料库内容不会发送给搜索服务。`)) return null;
  return { allowWeb: true, searchUrl: url };
}
