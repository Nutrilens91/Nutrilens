@echo off
rem Adds well-known Nigerian products from Foodinfo to the Postgres database, within this month's lookups,
rem then refreshes the product neighbours. The list is data\popular-nigeria-foodinfo.txt. See docs/recommender.md.
cd /d "%~dp0"
call npm run rec:dev -- import-popular
echo.
pause
