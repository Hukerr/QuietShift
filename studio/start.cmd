@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
set "NODE_OPTIONS="
set "NODE_PATH="
if exist "runtime\node.exe" (
  "runtime\node.exe" server.cjs --open
) else (
  node server.cjs --open
)
if errorlevel 1 pause
popd
endlocal
