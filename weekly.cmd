@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist logs mkdir logs
echo 이번 주 추천을 확인하고 만듭니다. 새로 만들 때는 10분 정도 걸리니 창을 닫지 마세요.
echo ==== %date% %time% >> logs\weekly.log
node tools\local.js weekly >> logs\weekly.log 2>&1
set RC=%errorlevel%
if "%RC%"=="0" if exist output start "" explorer "%~dp0output"
if not "%1"=="shortcut" exit /b %RC%
echo.
if not "%RC%"=="0" echo 실패했습니다. 아래 기록을 확인하세요.
powershell -NoProfile -Command "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Content logs\weekly.log -Tail 3 -Encoding utf8"
echo.
pause
exit /b %RC%
