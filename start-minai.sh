#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

export NODE_ENV="${NODE_ENV:-production}"
export MINAI_SUPERVISED=1

BUILD_LOCK_FILE="${MINAI_BUILD_LOCK:-/tmp/minai-build.lock}"
CHILD_PID=""
STATUS_PID=""
STATUS_STOP_FILE="$SCRIPT_DIR/data/.update-status-stop"

read_app_port() {
  local port="${PORT:-3001}"
  if [[ -f "$SCRIPT_DIR/.env" ]]; then
    local env_port
    env_port="$(grep -E '^PORT=' "$SCRIPT_DIR/.env" | tail -n1 | cut -d'=' -f2 | tr -d '\r"'\'' ' || true)"
    if [[ -n "$env_port" ]]; then
      port="$env_port"
    fi
  fi
  echo "$port"
}

report_update_progress() {
  if command -v node >/dev/null 2>&1 && [[ -f "$SCRIPT_DIR/scripts/update-progress.mjs" ]]; then
    node "$SCRIPT_DIR/scripts/update-progress.mjs" --set "$@" >/dev/null 2>&1 || true
  fi
}

start_status_server() {
  mkdir -p "$SCRIPT_DIR/data" >/dev/null 2>&1 || true
  rm -f "$STATUS_STOP_FILE" >/dev/null 2>&1 || true
  if command -v node >/dev/null 2>&1 && [[ -f "$SCRIPT_DIR/scripts/update-progress.mjs" ]]; then
    local app_port
    app_port="$(read_app_port)"
    node "$SCRIPT_DIR/scripts/update-progress.mjs" --serve --port="$app_port" --stop-file="$STATUS_STOP_FILE" >/dev/null 2>&1 &
    STATUS_PID=$!
  fi
}

stop_status_server() {
  if [[ -n "$STATUS_PID" ]]; then
    touch "$STATUS_STOP_FILE" >/dev/null 2>&1 || true
    local waited=0
    while kill -0 "$STATUS_PID" 2>/dev/null && [[ "$waited" -lt 25 ]]; do
      sleep 0.1
      waited=$((waited + 1))
    done
    if kill -0 "$STATUS_PID" 2>/dev/null; then
      kill -TERM "$STATUS_PID" 2>/dev/null || true
    fi
    wait "$STATUS_PID" 2>/dev/null || true
    STATUS_PID=""
  fi
  rm -f "$STATUS_STOP_FILE" >/dev/null 2>&1 || true
}

forward_signal() {
  local sig="$1"
  stop_status_server
  if [[ -n "$CHILD_PID" ]] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill -s "$sig" "$CHILD_PID" 2>/dev/null || true
    wait "$CHILD_PID" 2>/dev/null || true
  fi
  exit 0
}

trap 'forward_signal TERM' TERM
trap 'forward_signal INT' INT

run_update_and_build() {
  local run_pull="${1:-1}"

  if [[ "$run_pull" == "1" ]]; then
    report_update_progress --active=true --phase=waiting_lock --step=2 --progress=22 \
      --label="Menunggu antrean build server..." \
      --detail="Mengantre giliran build lock ($BUILD_LOCK_FILE)..."
  fi

  # Serialize git/npm/tsc/vite builds across multiple instances on the same VPS
  exec 9>"$BUILD_LOCK_FILE"
  if command -v flock >/dev/null 2>&1; then
    echo "[MinAI] Menunggu giliran build lock ($BUILD_LOCK_FILE)..."
    flock 9
  fi

  local old_head=""
  local new_head=""

  if [[ "$run_pull" == "1" ]] && command -v git >/dev/null 2>&1 && [[ -d ".git" ]]; then
    echo "[1/3] Mengecek update terbaru dari GitHub..."
    old_head="$(git rev-parse --short HEAD 2>/dev/null || true)"
    report_update_progress --active=true --phase=pulling --step=2 --progress=28 \
      --label="Menarik update terbaru dari GitHub..." \
      --detail="Menjalankan git pull --ff-only..." \
      --fromCommit="$old_head"
    git checkout -- package-lock.json client/package-lock.json server/package-lock.json >/dev/null 2>&1 || true
    if git pull --ff-only; then
      new_head="$(git rev-parse --short HEAD 2>/dev/null || true)"
      if [[ "$old_head" == "$new_head" ]]; then
        echo "[OK] Sudah versi terbaru ($new_head)."
      else
        echo "[OK] Berhasil update: $old_head -> $new_head"
      fi
      report_update_progress --active=true --phase=pulling --step=2 --progress=40 \
        --label="Kode GitHub berhasil diperbarui" \
        --detail="${old_head} -> ${new_head}" \
        --fromCommit="$old_head" --targetCommit="$new_head"
    else
      echo "[PERINGATAN] Gagal pull otomatis, melanjutkan dengan kode lokal ($old_head)."
      new_head="$old_head"
      report_update_progress --active=true --phase=pulling --step=2 --progress=36 \
        --label="Melanjutkan build dengan kode lokal ($old_head)" \
        --detail="Git pull dilewati"
    fi
  fi

  local need_install=0
  if [[ ! -d "node_modules" || ! -d "server/node_modules" || ! -d "client/node_modules" ]]; then
    need_install=1
  fi
  if [[ -n "$old_head" && -n "$new_head" && "$old_head" != "$new_head" ]]; then
    if git diff --name-only "$old_head" "$new_head" | grep -qiE '(package\.json|package-lock\.json)$'; then
      need_install=1
    fi
  fi

  if [[ "$need_install" == "1" ]]; then
    echo "[2/3] Menginstall / memperbarui dependensi..."
    report_update_progress --active=true --phase=installing --step=2 --progress=44 \
      --label="Memperbarui dependensi npm..." \
      --detail="Menjalankan npm run install:all..."
    if ! NODE_ENV=development npm run install:all; then
      echo "[ERROR] Gagal install dependensi!"
      if [[ -n "$old_head" && -n "$new_head" && "$old_head" != "$new_head" ]]; then
        echo "[ROLLBACK] Mengembalikan ke commit $old_head..."
        report_update_progress --active=true --phase=rollback --step=3 --progress=60 \
          --label="Gagal install dependensi — rollback ke $old_head..." \
          --detail="Mengembalikan commit & build ulang..."
        git reset --hard "$old_head"
        npm run build || true
      fi
      flock -u 9 2>/dev/null || true
      return 1
    fi
    git checkout -- package-lock.json client/package-lock.json server/package-lock.json >/dev/null 2>&1 || true
    report_update_progress --active=true --phase=installing --step=2 --progress=54 \
      --label="Dependensi selesai diperbarui" \
      --detail="Menyiapkan build antarmuka client..."
  else
    echo "[2/3] Dependensi sudah siap."
    report_update_progress --active=true --phase=installing --step=2 --progress=54 \
      --label="Dependensi sudah siap" \
      --detail="Tidak ada perubahan package.json, lanjut build..."
  fi

  echo "[3/3] Membangun antarmuka dashboard (client)..."
  report_update_progress --active=true --phase=building_client --step=3 --progress=56 \
    --label="Membangun antarmuka dashboard (client)..." \
    --detail="Menjalankan TypeScript check & Vite bundle..."
  if ! npm --prefix client run build; then
    echo "[ERROR] Build client gagal!"
    if [[ -n "$old_head" && -n "$new_head" && "$old_head" != "$new_head" ]]; then
      echo "[ROLLBACK] Mengembalikan ke commit stabil $old_head..."
      report_update_progress --active=true --phase=rollback --step=3 --progress=65 \
        --label="Build client gagal — rollback ke $old_head..." \
        --detail="Mengembalikan ke commit stabil sebelumnya..."
      git reset --hard "$old_head"
      if npm run build; then
        echo "[ROLLBACK] Berhasil pulih ke $old_head."
        flock -u 9 2>/dev/null || true
        return 0
      fi
    fi
    flock -u 9 2>/dev/null || true
    return 1
  fi

  report_update_progress --active=true --phase=building_server --step=3 --progress=76 \
    --label="Membangun server & engine WhatsApp..." \
    --detail="Menjalankan patch-baileys, sidecar Go, & tsc server..."
  echo "[3/3] Membangun server & engine WhatsApp..."
  if ! npm --prefix server run build; then
    echo "[ERROR] Build server gagal!"
    if [[ -n "$old_head" && -n "$new_head" && "$old_head" != "$new_head" ]]; then
      echo "[ROLLBACK] Mengembalikan ke commit stabil $old_head..."
      report_update_progress --active=true --phase=rollback --step=3 --progress=80 \
        --label="Build server gagal — rollback ke $old_head..." \
        --detail="Mengembalikan ke commit stabil sebelumnya..."
      git reset --hard "$old_head"
      if npm run build; then
        echo "[ROLLBACK] Berhasil pulih ke $old_head."
        flock -u 9 2>/dev/null || true
        return 0
      fi
    fi
    flock -u 9 2>/dev/null || true
    return 1
  fi

  echo "[OK] Build selesai."
  report_update_progress --active=true --phase=restarting --step=4 --progress=94 \
    --label="Build selesai, menyalakan ulang server..." \
    --detail="Memulai ulang layanan utama MinAI..."
  flock -u 9 2>/dev/null || true
  return 0
}

if [[ "${1:-}" == "--update" || "${MINAI_UPDATE_ON_START:-0}" == "1" ]]; then
  run_update_and_build 1 || exit 1
elif [[ ! -f "server/dist/index.js" || ! -f "client/dist/index.html" ]]; then
  echo "[INFO] File build belum lengkap. Menjalankan build awal..."
  run_update_and_build 0 || exit 1
fi

while true; do
  echo "[MinAI] Menjalankan server (NODE_ENV=$NODE_ENV, MINAI_SUPERVISED=$MINAI_SUPERVISED)..."
  (cd "$SCRIPT_DIR/server" && exec node dist/index.js) &
  CHILD_PID=$!

  set +e
  wait "$CHILD_PID"
  APP_EXIT=$?
  set -e
  CHILD_PID=""

  if [[ "$APP_EXIT" -eq 42 ]]; then
    echo "[UPDATE] Exit code 42 terdeteksi. Menarik update GitHub & build ulang..."
    start_status_server
    if ! run_update_and_build 1; then
      stop_status_server
      exit 1
    fi
    stop_status_server
    continue
  fi

  exit "$APP_EXIT"
done
