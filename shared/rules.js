/* ============================================================
 * CityTwin 共享规则（浏览器与 Node 服务端共用同一份）
 *
 * 浏览器：<script src="shared/rules.js"> → window.CTRules（file:// 可用）
 * Node  ：import rules from '../../shared/rules.js'（CommonJS 默认导出）
 *
 * 改动消息格式时 PROTOCOL +1；改动地图生成/藏点/线索规则时 WORLD_VERSION +1，
 * 并重跑 tools/bake-arena.mjs。
 * ============================================================ */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CTRules = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const PROTOCOL = 1;
  const WORLD_VERSION = 2;

  /* ---- 经济与速度 ---- */
  const COST = { bike: 8, bus: 5, taxiBase: 15, taxiPerM: 0.35, radar: 12, captureBase: 50, train: 6, drone: 15 };
  const REWARD = { poi: 5, airdrop: 40 };
  // 基准速度按「现实 3 倍」手感标定；实际速度 = 基准 / 3 × 世界倍速
  const SPEED = { walk: 4.6, run: 8.2, bike: 11.5, bus: 12, fly: 42, flyFast: 90, car: 26, transit: 34 };
  const BOOST = { mul: 1.3, sec: 8 };
  const START_CREDITS = { easy: 160, normal: 110, hard: 70 };
  const HINT_COUNT = { easy: 4, normal: 3, hard: 2 };
  const DIFFICULTIES = ['easy', 'normal', 'hard'];
  const CITIES = ['town', 'london', 'istanbul', 'dubai', 'shanghai', 'newyork'];
  const DURATIONS = [300, 480, 720];

  /* ---- 交互距离（米） ---- */
  const RANGE = { capture: 3.2, loot: 2.4, airdrop: 2.8, poi: 32, bike: 7, board: 8, bus: 6, car: 4 };

  /* ---- 联机参数 ---- */
  const NET = {
    maxPlayers: 8, maxAiHiders: 5,
    inputHz: 12, snapshotHz: 10,
    hideSec: 120, loadSec: 60, graceSec: 90,
    revealR: 12,          // 进入此距离才下发躲藏者坐标
    rustleR: 26,          // 进入此距离只给声音提示，不含方位
    relocations: 1, decoys: 2, decoySec: 20,
    survivalBonus: 50,
    clueMax: 120, nickMax: 16,
    bountyMin: 10, bountyMax: 100,
  };

  /* ---- 确定性随机数 ---- */
  function mulberry32(seed) {
    let a = seed | 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ---- 线索合法性（禁止地点信息） ---- */
  const BANNED_WORDS = [
  '公园', '花园', '草坪', '湖', '河', '池塘', '水池', '喷泉', '广场', '钟楼', '塔',
  '市场', '商场', '商店', '店铺', '摊位', '工地', '车站', '公交站', '站台', '桥',
  '街', '马路', '路口', '路边', '巷', '小区', '居民区', '金融区', '商业区', '住宅区',
  '学校', '医院', '体育场', '停车场', '楼顶', '屋顶', '码头', '隧道', '地图', '坐标',
  '东边', '西边', '南边', '北边', '东南', '西南', '东北', '西北', '北面', '南面', '东面', '西面',
  '城东', '城西', '城南', '城北', '中央', '中心', '角上', '边上',
  'park', 'lake', 'plaza', 'square', 'market', 'station', 'street', 'road', 'bridge',
  'north', 'south', 'east', 'west', 'tower', 'corner',
  ];

  const CJK = /[\u3400-\u9fff]/;
  const latinCache = new Map();
  function latinRe(word) {
    let re = latinCache.get(word);
    if (!re) {
      const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      re = new RegExp('(^|[^a-z\\u00c0-\\u024f])' + esc + '(s|es)?($|[^a-z\\u00c0-\\u024f])');
      latinCache.set(word, re);
    }
    return re;
  }

  /**
   * 校验线索。返回 null 表示合法，否则 {code:'short'|'long'|'digits'|'banned', word?}
   * - 中文词在去掉空白与标点后匹配，防「公 园」「公.园」这类拆字绕过
   * - 拉丁词按整词匹配，避免 "at least" 命中 east 这类误伤
   */
  function checkClue(text, extraWords) {
    const raw = String(text == null ? '' : text).normalize('NFKC').trim();
    const letters = raw.replace(/[\s\p{P}\p{S}\p{C}]/gu, '');
    if (letters.length < 4) return { code: 'short' };
    if (raw.length > NET.clueMax) return { code: 'long' };
    if (/\p{N}/u.test(raw)) return { code: 'digits' };
    const lower = raw.toLowerCase();
    const squeezed = letters.toLowerCase();
    const all = extraWords && extraWords.length ? BANNED_WORDS.concat(extraWords) : BANNED_WORDS;
    for (const w0 of all) {
      const w = String(w0).normalize('NFKC').toLowerCase().trim();
      if (w.length < 2 && !BANNED_WORDS.includes(w0)) continue;
      if (CJK.test(w) ? squeezed.includes(w.replace(/\s/g, '')) : latinRe(w).test(lower)) return { code: 'banned', word: w0 };
    }
    return null;
  }

  /** 某城市额外的违禁词：站名 + 地标名 */
  function cityBannedWords(cityData) {
    if (!cityData) return [];
    return cityData.stations.map((s) => s.name.toLowerCase()).concat(cityData.banned || []);
  }

  /** 去掉会破坏 HTML 的字符与控制符（昵称、线索在两端都过一遍） */
  function cleanText(s, max) {
    return String(s == null ? '' : s).replace(/[<>&"'`\\\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '')
      .replace(/\s+/g, ' ').trim().slice(0, max);
  }

  /** 雷达冷热档 0（冰冷）~4（滚烫） */
  function radarHeat(d, scale) {
    const k = scale || 1;
    return d < 20 * k ? 4 : d < 45 * k ? 3 : d < 80 * k ? 2 : d < 130 * k ? 1 : 0;
  }

  function taxiFare(dist, perM) { return COST.taxiBase + Math.round(dist * (perM || COST.taxiPerM)); }

  return {
    PROTOCOL, WORLD_VERSION, COST, REWARD, SPEED, BOOST, START_CREDITS, HINT_COUNT, DIFFICULTIES, CITIES, DURATIONS,
    RANGE, NET, BANNED_WORDS, mulberry32, checkClue, cityBannedWords, cleanText, radarHeat, taxiFare,
  };
});
