@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
title MinAI - Live Server

echo ==========================================
echo   MinAI - Cek Update, Build, ^& Start Live
echo ==========================================
echo.

where git >nul 2>nul
if errorlevel 1 (
  echo [INFO] Git tidak ditemukan, melewati cek update GitHub.
  goto :check_deps
)

if not exist ".git" (
  echo [INFO] Folder .git tidak ditemukan, melewati cek update GitHub.
  goto :check_deps
)

echo [1/4] Mengecek update dari GitHub...
for /f "delims=" %%H in ('git rev-parse HEAD 2^>nul') do set "OLD_HEAD=%%H"
git pull --ff-only
if errorlevel 1 (
  echo [PERINGATAN] Gagal pull otomatis ^(mungkin offline atau ada perubahan lokal^).
  echo              Melanjutkan dengan kode lokal saat ini...
  set "NEW_HEAD=!OLD_HEAD!"
) else (
  for /f "delims=" %%H in ('git rev-parse HEAD 2^>nul') do set "NEW_HEAD=%%H"
)
echo.

:check_deps
set "NEED_INSTALL=0"
if not exist "node_modules" set "NEED_INSTALL=1"
if not exist "server\node_modules" set "NEED_INSTALL=1"
if not exist "client\node_modules" set "NEED_INSTALL=1"

if defined OLD_HEAD if defined NEW_HEAD if not "!OLD_HEAD!"=="!NEW_HEAD!" (
  git diff --name-only !OLD_HEAD! !NEW_HEAD! | findstr /i "package.json package-lock.json" >nul
  if not errorlevel 1 set "NEED_INSTALL=1"
)

if "!NEED_INSTALL!"=="1" (
  echo [2/4] Menginstall / memperbarui dependensi...
  call npm run install:all
  if errorlevel 1 (
    echo [ERROR] Gagal install dependensi!
    pause
    exit /b 1
  )
  echo.
) else (
  echo [2/4] Dependensi sudah siap, melewati npm install.
  echo.
)

echo [3/4] Membangun aplikasi ^(build client ^& server^)...
call npm run build
if errorlevel 1 (
  echo [ERROR] Build gagal! Periksa pesan error di atas.
  pause
  exit /b 1
)
echo.

echo [4/4] Menjalankan MinAI mode live ^(npm start^)...
echo       Tekan Ctrl+C untuk menghentikan server.
echo ==========================================
echo.
call npm start
if errorlevel 1 (
  echo.
  echo [ERROR] Server berhenti dengan kode error %errorlevel%.
  pause
)
endlocal
