@echo off
rem 复用 package 脚本，确保图标、编译和打包顺序一致。
cd /d "%~dp0"
call pnpm run package
if errorlevel 1 exit /b 1
echo.
echo 构建完成: dist\WinTool.exe
