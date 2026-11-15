@echo off
cd /d "%~dp0"
if exist "C:\Program Files\nodejs\node.exe" set "PATH=C:\Program Files\nodejs;%PATH%"
where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist node_modules call npm install
if errorlevel 1 goto fail
if not exist node_modules\electron\path.txt node node_modules\electron\install.js
if errorlevel 1 goto fail
call npm run build
if errorlevel 1 goto fail
call npm start
if errorlevel 1 goto fail
exit /b 0
:nonode
echo Node.js is required. Install it from https://nodejs.org
pause
exit /b 1
:fail
echo Failed. See the messages above.
pause
exit /b 1
