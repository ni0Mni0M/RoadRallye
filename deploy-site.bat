@echo off
rem Uploads the site (web\, with today's rally data) and the live-times function (functions\) to
rem Cloudflare Pages. The setup it needs once is in the README, under "Hosting".
rem Pass /nopause when running it from Task Scheduler.
cd /d "%~dp0"
findstr /c:"PUT-YOUR-KV-ID-HERE" wrangler.toml >nul
if not errorlevel 1 (
  echo wrangler.toml has no KV id yet. See "Hosting" in the README.
  goto end
)
if not exist web\data\rallies.js (
  echo No rally data yet. Run update-data.bat first.
  goto end
)
echo Uploading the site to Cloudflare Pages...
call npx --yes wrangler@4 pages deploy --branch main --commit-dirty=true
if errorlevel 1 echo Upload failed. The site online stays as it was.
:end
if /i not "%~1"=="/nopause" pause
