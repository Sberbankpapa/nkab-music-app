@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Установка зависимостей...
  call npm install
  if errorlevel 1 (
    echo Не удалось установить зависимости. Проверьте подключение к интернету и Node.js.
    pause
    exit /b 1
  )
)
start "СШ / NKAB" http://localhost:3000
call npm start
pause
