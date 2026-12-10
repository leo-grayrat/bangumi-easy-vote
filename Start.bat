@echo off
setlocal
cd /d "%~dp0"
set "NODE=node.exe"
node.exe -e "process.exit(process.arch==='x64' && parseInt(process.versions.node)>=20 ? 0 : 1)" >nul 2>&1
if not errorlevel 1 goto launch
set "NODE=%~dp0runtime\node\node.exe"
"%NODE%" -e "process.exit(process.arch==='x64' && parseInt(process.versions.node)>=20 ? 0 : 1)" >nul 2>&1
if not errorlevel 1 goto launch
if /i "%~1"=="--yes" goto bootstrap
echo Node.js is missing or incompatible. Install missing dependencies locally?
choice /c YN /n /m "[Y/N] "
if errorlevel 2 exit /b 0
:bootstrap
set "DIST=https://nodejs.org/dist/v24.24.0"
set "ARCHIVE=node-v24.24.0-win-x64"
set "WORK=runtime\node-bootstrap"
if not exist "%WORK%" mkdir "%WORK%"
curl.exe -fLsS --retry 2 "%DIST%/SHASUMS256.txt" -o "%WORK%\sums.txt" || goto fail
curl.exe -fL --retry 2 "%DIST%/%ARCHIVE%.zip" -o "%WORK%\node.zip" || goto fail
findstr /l /c:"%ARCHIVE%.zip" "%WORK%\sums.txt" > "%WORK%\expected.txt" || goto fail_checksum
set "HASH="
for /f "usebackq tokens=1" %%H in ("%WORK%\expected.txt") do set "HASH=%%H"
if not defined HASH goto fail_checksum
certutil.exe -hashfile "%WORK%\node.zip" SHA256 > "%WORK%\actual.txt" || goto fail_checksum
findstr /i /l /c:"%HASH%" "%WORK%\actual.txt" >nul || goto fail_checksum
tar.exe -xf "%WORK%\node.zip" -C "%WORK%" "%ARCHIVE%/node.exe" "%ARCHIVE%/LICENSE" || goto fail
if not exist "runtime\node" mkdir "runtime\node"
move /y "%WORK%\%ARCHIVE%\LICENSE" "runtime\node\LICENSE" >nul || goto fail
move /y "%WORK%\%ARCHIVE%\node.exe" "%NODE%" >nul || goto fail
rmdir /s /q "%WORK%"
"%NODE%" scripts\launch.mjs --yes %*
goto result
:launch
"%NODE%" scripts\launch.mjs %*
:result
set "RC=%errorlevel%"
if not "%RC%"=="0" if not defined CI pause
exit /b %RC%
:fail_checksum
echo Node.js SHA256 verification failed.
if exist "%WORK%\expected.txt" type "%WORK%\expected.txt"
if exist "%WORK%\actual.txt" type "%WORK%\actual.txt"
:fail
echo Node.js download or verification failed. Run Start.bat again.
if not defined CI pause
exit /b 1
