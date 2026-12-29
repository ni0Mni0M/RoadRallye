@echo off
rem The daily update of the site online: fetches new data in the main folder (its history file grows
rem there), copies it here and uploads the site. The Task Scheduler task "Rally data update" runs
rem this with /nopause. Each run adds a line to update-online.log.
setlocal
set "MAIN=%~dp0..\RoadRalley"
set "LOG=%~dp0update-online.log"
if not exist "%MAIN%\update-data.bat" (
  set "RESULT=FAILED: main folder not found, nothing uploaded"
  goto end
)

set "BEFORE="
set "AFTER="
for %%F in ("%MAIN%\web\data\rallies.json") do set "BEFORE=%%~tF"
call "%MAIN%\update-data.bat" /nopause
rem update-data.bat changes to its own folder.
cd /d "%~dp0"
for %%F in ("%MAIN%\web\data\rallies.json") do set "AFTER=%%~tF"
if "%BEFORE%"=="%AFTER%" (
  set "RESULT=FAILED: no new rally data, nothing uploaded"
  goto end
)

if not exist web\data mkdir web\data
copy /y "%MAIN%\web\data\*.js*" web\data\ >nul
if errorlevel 1 (
  set "RESULT=FAILED: could not copy the data, nothing uploaded"
  goto end
)

call "%~dp0deploy-site.bat" /nopause
if errorlevel 1 (
  set "RESULT=FAILED: upload failed, the site online stays as it was"
) else (
  set "RESULT=OK: new data uploaded"
)

:end
echo.
echo %RESULT%
>>"%LOG%" echo %date% %time:~0,5%  %RESULT%
if /i not "%~1"=="/nopause" pause
if "%RESULT:~0,2%"=="OK" exit /b 0
exit /b 1
