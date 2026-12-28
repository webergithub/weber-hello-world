'use strict';
// 版本号（v261224 起有两套，写在 package.json 一处）：release = 按日期的发布名（如 v261224），version = 语义化版本（如 4.0.0），两套同时使用。
// v261223 = 从 1.0 到 3.42.0 的全部历史版本。
const pkg = require('../../../package.json');

const version = pkg.version;
const release = pkg.release;
/** 界面、日志、报告里显示的写法：v261228 · v4.7.0 */
const label = `${release} · v${version}`;

module.exports = { version, release, label };
