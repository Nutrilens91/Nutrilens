@echo off
rem Adds one page (100 products) of Foodinfo's own list to the Postgres database: one request, no lookups.
rem Only products made in Nigeria are added. Then refreshes the product neighbours. See docs/recommender.md.
cd /d "%~dp0"
set PAGE=
set /p PAGE=Page of Foodinfo's list to add (press Enter for page 2): 
if "%PAGE%"=="" set PAGE=2
call npm run rec:dev -- foodinfo-page %PAGE% Nigeria
echo.
pause
