#!/usr/bin/env bash
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR" || exit 1

export NODE_ENV="${NODE_ENV:-production}"
export MINAI_SUPERVISED=1

BUILD_LOCK_FILE="${MINAI_BUILD_LOCK:-/tmp/minai-build.lock}"
CHILD_PID=""

forward_signal() {
  local sig="$1"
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
    git checkout -- package-lock.json client/package-lock.json server/package-lock.json >/dev/null 2>&1 || true
    if git pull --ff-only; then
      new_head="$(git rev-parse --short HEAD 2>/dev/null || true)"
      if [[ "$old_head" == "$new_head" ]]; then
        echo "[OK] Sudah versi terbaru ($new_head)."
      else
        echo "[OK] Berhasil update: $old_head -> $new_head"
      fi
    else
      echo "[PERINGATAN] Gagal pull otomatis, melanjutkan dengan kode lokal ($old_head)."
      new_head="$old_head"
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
    if ! NODE_ENV=development npm run install:all; then
      echo "[ERROR] Gagal install dependensi!"
      if [[ -n "$old_head" && -n "$new_head" && "$old_head" != "$new_head" ]]; then
        echo "[ROLLBACK] Mengembalikan ke commit $old_head..."
        git reset --hard "$old_head"
        npm run build || true
      fi
      flock -u 9 2>/dev/null || true
      return 1
    fi
    git checkout -- package-lock.json client/package-lock.json server/package-lock.json >/dev/null 2>&1 || true
  else
    echo "[2/3] Dependensi sudah siap."
  fi

  echo "[3/3] Membangun aplikasi (build client & server)..."
  if ! npm run build; then
    echo "[ERROR] Build gagal!"
    if [[ -n "$old_head" && -n "$new_head" && "$old_head" != "$new_head" ]]; then
      echo "[ROLLBACK] Mengembalikan ke commit stabil $old_head..."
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
    run_update_and_build 1 || exit 1
    continue
  fi

  exit "$APP_EXIT"
done
