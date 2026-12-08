@echo off
rem Makes an account in the new (Postgres) database an admin. Run after you have signed up again.
cd /d "%~dp0"
echo Leave the email empty and press Enter if you have signed up only one account.
set EMAIL=
set /p EMAIL=Email you signed up with: 
call npm run rec:dev -- admin %EMAIL%
pause
