'use strict';
// 程序外壳：界面用到的接口主进程都有、主进程的接口界面都用得到；接口出错与密钥不外露
const { test, assert, fs, path, tmp } = require('./helpers');

const SRC = path.join(__dirname, '..', 'src');
const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.jsx?$/.test(e.name) ? [path.join(d, e.name)] : []));

test('界面与主进程接口一一对应：没有漏接的，也没有多余的', () => {
  const { AgentService } = require('../electron/core/service');
  const svc = new AgentService(path.join(tmp, 'api'));
  try {
    const have = new Set(Object.keys(require('../electron/ipc').buildApi(svc)));
    const used = new Set();
    for (const f of files(SRC)) {
      const s = fs.readFileSync(f, 'utf8');
      for (const m of s.matchAll(/\bapi\.(\w+)|\bcall\('(\w+)'/g)) used.add(m[1] || m[2]);
      // 大列表分页：界面调用的名字 → 分页接口（src 的 api.js）
      const paged = /const PAGED = \{([\s\S]*?)\};/.exec(s);
      if (paged) for (const m of paged[1].matchAll(/(\w+): \([^)]*\) => \['(\w+)'/g)) { used.delete(m[1]); used.add(m[2]); used.paged = [...(used.paged || []), m[1]]; }
    }
    const paged = new Set(used.paged);
    assert.ok(used.size > 200, `界面用到 ${used.size} 个接口`);
    assert.deepStrictEqual([...used].filter((x) => !have.has(x) && !paged.has(x)), [], '界面调用了主进程没有的接口');
    assert.deepStrictEqual([...have].filter((x) => !used.has(x)), [], '主进程有界面从不调用的接口');
  } finally { svc.close(); }
});

test('接口分发：未知接口报错；出错原样抛给界面；带密钥的参数不进崩溃报告', async () => {
  const crashlog = require('../electron/core/base/crashlog');
  const { dispatcher } = require('../electron/ipc');
  const was = crashlog.crumb; const seen = []; crashlog.crumb = (...a) => seen.push(a.join(' '));
  try {
    const call = dispatcher({ add: (a, b) => a + b, bad: () => { throw new Error('坏了'); }, setConfig: () => true, testMail: () => true });
    assert.strictEqual(await call('add', [1, 2]), 3);
    await assert.rejects(call('没有的接口', []), /未知接口/);
    await assert.rejects(call('constructor', []), /未知接口/);
    await assert.rejects(call('bad', []), /坏了/);
    await call('setConfig', [{ mail: { pass: '密码123' } }]); await call('testMail', [{ pass: '密码123' }]);
    assert.ok(seen.some((x) => x.includes('add(1,2)')), seen.join('\n'));
    assert.ok(!seen.join('\n').includes('密码123'));
  } finally { crashlog.crumb = was; }
});
