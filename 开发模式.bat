@echo off
rem 8.6 official release.
rem Hongguo Drama 8.6 official release - version metadata: package.json
setlocal
chcp 65001 >nul
title 红果短剧 - 开发调试
cd /d "%~dp0" || goto failed

where.exe npm >nul 2>&1
if errorlevel 1 (
    echo 请先安装 Node.js 22.12 或更新版本，并确认 npm 已加入 PATH。
    goto failed
)

if not exist "node_modules\electron\dist\electron.exe" goto install
if not exist "node_modules\vite\bin\vite.js" goto install
goto launch

:install
echo 正在安装开发依赖，请稍候……
call npm ci
if errorlevel 1 goto failed

:launch
call npm run dev -- --debug
if errorlevel 1 goto failed
exit /b 0

:failed
echo 启动失败，请查看上方输出。
pause
exit /b 1
