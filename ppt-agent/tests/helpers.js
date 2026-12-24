'use strict';
// 单元测试共用：测试资料目录 P(...)、每个测试文件自己的临时目录 tmp
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', 'test-ppts');
const P = (...p) => path.join(ROOT, ...p);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ppta-test-'));

module.exports = { test, assert, fs, os, path, execFileSync, ROOT, P, tmp };
