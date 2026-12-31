'use strict';
// 界面接口大多与某个对象的方法一一对应：只写名字，参数原样传过去。
//   forward(service, 'tasks addTask')                  → 界面 api.tasks(…)    = service.tasks(…)
//   forward(service.wiki, 'state pages', 'wiki')       → 界面 api.wikiState(…) = service.wiki.state(…)
//   forward(service.wiki, { wikiPage: 'readPage' })    → 名字对不上的写成 { 界面用的名字: 方法名 }
// 方法不存在时启动就报错，不会等到点了按钮才发现（单元测试也会检查界面用到的接口都在）。
function forward(target, names, prefix = '') {
  const pairs = typeof names === 'string'
    ? names.trim().split(/\s+/).map((n) => [prefix ? prefix + n[0].toUpperCase() + n.slice(1) : n, n])
    : Object.entries(names);
  const out = {};
  for (const [name, method] of pairs) {
    if (typeof target[method] !== 'function') throw new Error(`接口 ${name}：没有方法 ${method}`);
    out[name] = (...args) => target[method](...args);
  }
  return out;
}

module.exports = { forward };
