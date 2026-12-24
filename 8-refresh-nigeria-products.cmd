@echo off
rem Adds the Nigerian products Open Food Facts has gained since the last run to the snapshot
rem (apps\web\src\server\nigeria-products.json), then adds them to the database in apps\web\.env.local.
rem Only foods with a real name and enough of the label are taken; products already in the catalogue,
rem and ones taken out of it, are skipped. The app can stay running. Takes about 15-25 minutes.
rem Commit the snapshot file afterwards so the live site gets the same products (Admin, Open Food Facts, Seed snapshots).
cd /d "%~dp0"
call npm run catalogue:fetch-nigeria -w @nutrilens/web -- --add
if errorlevel 1 goto end
for /f "tokens=1,* delims==" %%a in ('findstr /b "DATABASE_URL=" apps\web\.env.local') do set DATABASE_URL=%%b
call npm run catalogue:seed-popular -w @nutrilens/web
:end
echo.
pause
