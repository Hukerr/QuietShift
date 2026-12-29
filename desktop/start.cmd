@echo off
setlocal
pushd "%~dp0" || exit /b 1
chcp 65001 >nul
title QuietShift Notes
if exist "desktop\demo.cjs" (
  node "desktop\demo.cjs" --bundle %*
) else if exist "..\dist\QuietShift-Notes-win-x64\desktop\demo.cjs" (
  node "..\dist\QuietShift-Notes-win-x64\desktop\demo.cjs" --bundle %*
) else (
  node "demo.cjs" %*
)
set "code=%errorlevel%"
popd
if not "%code%"=="0" if "%~1"=="" pause
exit /b %code%
