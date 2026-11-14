@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PATH=%PATH%;C:\Program Files\nodejs"
where node >nul 2>nul || (echo Node.js가 필요합니다. https://nodejs.org 에서 설치하세요. & pause & exit /b 1)
if not exist node_modules (call npm install || (pause & exit /b 1))
if not exist node_modules\electron\path.txt (node node_modules\electron\install.js || (pause & exit /b 1))
if not exist out\main\index.js (call npm run build || (pause & exit /b 1))
call npm start
if errorlevel 1 pause
