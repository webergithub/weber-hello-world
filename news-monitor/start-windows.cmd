@echo off
chcp 65001 >nul
cd /d %~dp0
if not exist node_modules call npm install
if not exist web\dist\index.html call npm run build
set NM_OPEN=1
rem 若公司网络需要代理，Node 会读取 HTTPS_PROXY 环境变量
set NODE_USE_ENV_PROXY=1
node server/index.js
