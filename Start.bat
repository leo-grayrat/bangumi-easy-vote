@echo off
setlocal
cd /d "%~dp0"
if not exist "runtime\pango\bin\libpango-1.0-0.dll" (
  echo Missing Pango. Extract the complete installation package.
  goto fail
)
set "APPROVED="
set "ARGS="
set "REFRESH="
for %%A in (%*) do (
  if /i "%%~A"=="--yes" set "APPROVED=1"
  if /i "%%~A"=="--no-browser" set "ARGS=--no-browser"
  if /i "%%~A"=="--repair" set "REFRESH=--refresh"
)
if not exist "runtime\.easyvote-setup-approved" (
  if not defined APPROVED (
    echo Install missing Python dependencies locally? No global packages or PATH changes.
    choice /c YN /n /m "[Y/N] "
    if errorlevel 2 exit /b 0
  )
  type nul > "runtime\.easyvote-setup-approved"
)
set "UV=%CD%\runtime\tools\uv.exe"
call :usable_uv
if not errorlevel 1 goto run
if not defined REFRESH (
  set "UV=uv.exe"
  call :usable_uv
  if not errorlevel 1 goto run
)
set "UV=%CD%\runtime\tools\uv.exe"
if exist "%UV%" del /q "%UV%"
set "WORK=runtime\uv-bootstrap"
if exist "%WORK%" rmdir /s /q "%WORK%"
mkdir "%WORK%" || goto fail
if not exist "runtime\tools" mkdir "runtime\tools"
"%SystemRoot%\System32\curl.exe" -fL --retry 2 "https://github.com/astral-sh/uv/releases/download/0.13.13/uv-x86_64-pc-windows-msvc.zip" -o "%WORK%\uv.zip" || goto fail
"%SystemRoot%\System32\certutil.exe" -hashfile "%WORK%\uv.zip" SHA256 > "%WORK%\sha256.txt" || goto fail
findstr /i /l /c:"b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a" "%WORK%\sha256.txt" >nul || goto fail
"%SystemRoot%\System32\tar.exe" -xf "%WORK%\uv.zip" -C "%WORK%" || goto fail
for /r "%WORK%" %%F in (uv.exe) do if exist "%%F" copy /y "%%F" "%UV%" >nul
call :usable_uv
if errorlevel 1 goto fail
for /r "%WORK%" %%F in (LICENSE* COPYING* NOTICE*) do if exist "%%F" copy /y "%%F" "runtime\tools\" >nul
rmdir /s /q "%WORK%"
:run
set "PYTHONHOME="
set "PYTHONPATH="
set "VIRTUAL_ENV="
set "CONDA_PREFIX="
set "UV_PYTHON="
set "UV_PROJECT_ENVIRONMENT="
set "UV_SYSTEM_PYTHON="
set "UV_TARGET="
set "UV_PREFIX="
set "UV_CACHE_DIR=%CD%\runtime\uv-cache"
set "UV_PYTHON_INSTALL_DIR=%CD%\runtime\managed-python"
set "UV_PYTHON_BIN_DIR=%CD%\runtime\tools"
set "UV_NO_MODIFY_PATH=1"
set "UV_PYTHON_INSTALL_REGISTRY=0"
set "UV_PYTHON_INSTALL_BIN=0"
set "UV_PYTHON_PREFERENCE=system"
set "UV_PYTHON_DOWNLOADS=automatic"
set "WEASYPRINT_DLL_DIRECTORIES=%CD%\runtime\pango\bin"
set "FONTCONFIG_PATH=runtime/pango/etc/fonts"
set "FONTCONFIG_FILE=fonts.conf"
set "PATH=%WEASYPRINT_DLL_DIRECTORIES%;%PATH%"
if defined REFRESH set "ARGS=--check"
"%UV%" run --no-config --no-project --isolated --python cpython-3.13-windows-x86_64-none --with-requirements scripts/yuc-renderer-requirements.lock --no-build %REFRESH% python -X utf8 scripts/server.py %ARGS%
if errorlevel 1 goto fail
exit /b 0
:usable_uv
rem Check the required uv run interface without installing anything.
"%UV%" run --help 2>nul | findstr /l /c:"--isolated" >nul
if errorlevel 1 exit /b 1
"%UV%" run --help 2>nul | findstr /l /c:"--with-requirements" >nul
if errorlevel 1 exit /b 1
"%UV%" run --help 2>nul | findstr /l /c:"--no-project" >nul
exit /b %errorlevel%
:fail
echo Startup or environment setup failed. Try Start.bat --repair.
if not defined CI pause
exit /b 1
