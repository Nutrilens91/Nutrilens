@echo off
rem Re-verifies every live product's nutrition and ingredients against Open Food Facts and Foodinfo,
rem writes a report for staff (apps\web\.data\reverify\report-<date>.md), and puts the flagged products
rem at the top of the admin Verification queue with what was found. Changes no product record.
rem Uses the database in apps\web\.env.local; the app can stay running. Takes about 10-25 minutes.
cd /d "%~dp0"
for /f %%d in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd"') do set TODAY=%%d
if not exist apps\web\.data\reverify mkdir apps\web\.data\reverify
call npm run catalogue:reverify -w @nutrilens/web -- fetch .data/reverify/cache-%TODAY%.json --foodinfo
if errorlevel 1 goto end
call npm run catalogue:reverify -w @nutrilens/web -- check .data/reverify/cache-%TODAY%.json .data/reverify/report-%TODAY%.json
if errorlevel 1 goto end
call npm run catalogue:reverify -w @nutrilens/web -- queue .data/reverify/report-%TODAY%.json
if errorlevel 1 goto end
start "" "apps\web\.data\reverify\report-%TODAY%.md"
:end
echo.
pause
