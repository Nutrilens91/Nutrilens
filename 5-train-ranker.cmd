@echo off
rem Exports the judgments from /admin/judgments, trains a ranker on them, and makes it live only if it
rem beats the rule sort on products it has not seen. See docs/recommender.md.
cd /d "%~dp0"
call npm run rec:dev -- train-ranker
echo.
pause
