@echo off
rem Starts everything NutriLens needs for development with the recommender, in this one window:
rem Postgres, the recommender service and the app. See docs/recommender.md, "On one development machine".
cd /d "%~dp0"
echo Checking dependencies...
call npm install --no-audit --no-fund
if errorlevel 1 goto end
call npm run rec:dev -- --app
:end
echo.
pause
