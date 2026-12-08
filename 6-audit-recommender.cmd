@echo off
rem Checks every option the live model orders against the rules (the audit must end with "Problems: 0").
rem The start window (1-start-everything.cmd) must be open. See docs/recommender.md, "Turning it on".
cd /d "%~dp0"
call npm run rec:dev -- audit
echo.
pause
