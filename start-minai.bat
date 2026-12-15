@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
chcp 65001 >nul
color 0F
title MinAI - Live Server Launcher

:: Baca PORT dari .env jika ada, default 3001
set "APP_PORT=3001"
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    set "K=%%A"
    set "V=%%B"
    if /i "!K!"=="PORT" if not "!V!"=="" set "APP_PORT=!V!"
  )
)
if not defined NODE_ENV set "NODE_ENV=production"
set "MINAI_SUPERVISED=1"

cls
echo ============================================================
echo   MinAI - WhatsApp CS AI ^(Mode Live Produksi^)
echo ============================================================
echo   Folder    : %CD%
echo   Dashboard : http://localhost:!APP_PORT!
echo   Mode      : !NODE_ENV! ^(Auto-Update Supervisor Aktif^)
echo ============================================================
echo.
echo   Pilih aksi ^(otomatis lanjut [1] dalam 5 detik^):
echo     [1] Cek Update GitHub ^+ Build ^+ Start Live  ^(Rekomendasi^)
echo     [2] Start Live Langsung ^(tanpa pull ^& build^)
echo     [3] Cek Update ^+ Build ^+ Start Live ^+ Buka Browser
echo     [4] Keluar
echo.
choice /C 1234 /N /T 5 /D 1 /M "  Pilihan Anda [1-4]: "
set "MENU_CHOICE=!errorlevel!"
echo.

if "!MENU_CHOICE!"=="4" (
  echo [INFO] Dibatalkan oleh pengguna.
  exit /b 0
)

set "OPEN_BROWSER=0"
if "!MENU_CHOICE!"=="3" set "OPEN_BROWSER=1"

if "!MENU_CHOICE!"=="2" (
  if not exist "server\dist\index.js" (
    echo [PERINGATAN] File build server\dist\index.js belum ada. Menjalankan build dulu...
    goto :step_update
  )
  goto :step_start
)

:step_update
:: --- STEP 1: Cek Update GitHub ---
set "OLD_HEAD="
set "NEW_HEAD="
where git >nul 2>nul
if errorlevel 1 (
  echo [1/4] Git tidak ditemukan, melewati cek update GitHub.
  goto :step_deps
)
if not exist ".git" (
  echo [1/4] Folder .git tidak ditemukan, melewati cek update GitHub.
  goto :step_deps
)

echo [1/4] Mengecek update terbaru dari GitHub...
for /f "delims=" %%H in ('git rev-parse --short HEAD 2^>nul') do set "OLD_HEAD=%%H"
git checkout -- package-lock.json client/package-lock.json server/package-lock.json >nul 2>nul
git pull --ff-only
if errorlevel 1 (
  echo [PERINGATAN] Gagal pull otomatis ^(offline atau ada perubahan lokal^).
  echo              Melanjutkan dengan kode lokal ^(!OLD_HEAD!^).
  set "NEW_HEAD=!OLD_HEAD!"
) else (
  for /f "delims=" %%H in ('git rev-parse --short HEAD 2^>nul') do set "NEW_HEAD=%%H"
  if "!OLD_HEAD!"=="!NEW_HEAD!" (
    echo [OK] Sudah versi terbaru ^(!NEW_HEAD!^).
  ) else (
    echo [OK] Berhasil update: !OLD_HEAD! --^> !NEW_HEAD!
  )
)
echo.

:step_deps
:: --- STEP 2: Cek Dependensi ---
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
  set "PREV_NODE_ENV=!NODE_ENV!"
  set "NODE_ENV=development"
  call npm run install:all
  set "INSTALL_EXIT=!errorlevel!"
  set "NODE_ENV=!PREV_NODE_ENV!"
  if not "!INSTALL_EXIT!"=="0" (
    echo [ERROR] Gagal install dependensi!
    goto :rollback_or_exit
  )
  git checkout -- package-lock.json client/package-lock.json server/package-lock.json >nul 2>nul
  echo [OK] Dependensi selesai diinstall.
) else (
  echo [2/4] Dependensi sudah siap.
)
echo.

:: --- STEP 3: Build ---
echo [3/4] Membangun aplikasi ^(build client ^& server^)...
call npm run build
if errorlevel 1 (
  echo [ERROR] Build gagal!
  goto :rollback_or_exit
)
echo [OK] Build selesai.
echo.
goto :step_start

:rollback_or_exit
if defined OLD_HEAD if defined NEW_HEAD if not "!OLD_HEAD!"=="!NEW_HEAD!" (
  echo [ROLLBACK] Mengembalikan ke commit stabil sebelumnya ^(!OLD_HEAD!^)...
  git reset --hard !OLD_HEAD!
  call npm run build
  if not errorlevel 1 (
    echo [ROLLBACK] Berhasil pulih ke !OLD_HEAD!, menjalankan server kembali...
    goto :step_start
  )
)
pause
exit /b 1

:step_start
:: --- STEP 4: Start Live Server ---
echo ============================================================
echo   [4/4] Menjalankan MinAI Live Server...
echo   Buka di browser : http://localhost:!APP_PORT!
echo   Auto-Update     : Aktif ^(cek GitHub tiap 5 menit^)
echo   Tekan Ctrl+C untuk menghentikan server.
echo ============================================================
echo.

if "!OPEN_BROWSER!"=="1" (
  start "" "http://localhost:!APP_PORT!"
  set "OPEN_BROWSER=0"
)

call npm start
set "APP_EXIT=!errorlevel!"

if "!APP_EXIT!"=="42" (
  echo.
  echo ============================================================
  echo   [UPDATE] Pembaruan GitHub terdeteksi!
  echo   Server sudah berhenti aman. Menarik update ^& build ulang...
  echo ============================================================
  echo.
  goto :step_update
)

if not "!APP_EXIT!"=="0" (
  echo.
  echo [ERROR] Server berhenti dengan kode error !APP_EXIT!.
  pause
)
endlocal
