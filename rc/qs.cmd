@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
set "PATH=%~dp0runtime;%~dp0python;%PATH%"
"%~dp0runtime\node.exe" "%~dp0rc\cli.cjs" %*
exit /b %errorlevel%
