@echo off
rem Windows logon sync wrapper（示例，改掉路径后另存为 run-sync.cmd 使用）
rem 前置：Node.js 在 PATH 上，或改成 node.exe 的绝对路径
setlocal
set MEMO_DIR=%~dp0
echo [%date% %time%] sync start >> "%MEMO_DIR%sync.log"
node "%MEMO_DIR%tools\memo.mjs" sync >> "%MEMO_DIR%sync.log" 2>&1
echo [%date% %time%] sync done exit=%errorlevel% >> "%MEMO_DIR%sync.log"
