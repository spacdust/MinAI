#!/usr/bin/env bash
set -euo pipefail

# Migrasi login Nginx auth_basic -> Halaman Login UI MinAI (AUTH_USER / AUTH_PASS / AUTH_SECRET)
# Penggunaan:
#   MINAI_UI_CREDS="cs1:pass1 cs2:pass2 cs3:pass3 cs4:pass4 cs5:pass5" bash scripts/migrate-nginx-to-ui-login.sh
# Jika password tidak diberikan di MINAI_UI_CREDS dan belum ada di .env, password acak baru akan dibuat & dicetak.

BASE_DIR="${MINAI_BASE_DIR:-/opt/minai}"
NGINX_CONF="${MINAI_NGINX_CONF:-/etc/nginx/sites-available/minai}"
INSTANCES=(${MINAI_INSTANCES:-cs1 cs2 cs3 cs4 cs5})

declare -A CRED_MAP=()
for pair in ${MINAI_UI_CREDS:-}; do
  u="${pair%%:*}"
  p="${pair#*:}"
  if [[ -n "$u" && -n "$p" && "$u" != "$p" ]]; then
    CRED_MAP["$u"]="$p"
  fi
done

upsert_env_key() {
  local file="$1"
  local key="$2"
  local val="$3"
  if grep -qE "^${key}=" "$file" 2>/dev/null; then
    sed -i -E "s|^${key}=.*|${key}=${val}|" "$file"
  else
    printf "%s=%s\n" "$key" "$val" >> "$file"
  fi
}

echo "=== [1/3] Menyetel AUTH_USER, AUTH_PASS, & AUTH_SECRET di .env setiap instance ==="
for name in "${INSTANCES[@]}"; do
  ENV_FILE="$BASE_DIR/$name/.env"
  if [[ ! -d "$BASE_DIR/$name" ]]; then
    echo " - Melewati $name ($BASE_DIR/$name tidak ditemukan)"
    continue
  fi
  touch "$ENV_FILE"

  PASS="${CRED_MAP[$name]:-}"
  if [[ -z "$PASS" ]]; then
    PASS="$(grep -E '^AUTH_PASS=' "$ENV_FILE" | tail -n1 | cut -d'=' -f2- | tr -d '\r' || true)"
  fi
  if [[ -z "$PASS" ]]; then
    PASS="$(openssl rand -hex 6)"
  fi

  SECRET="$(grep -E '^AUTH_SECRET=' "$ENV_FILE" | tail -n1 | cut -d'=' -f2- | tr -d '\r' || true)"
  if [[ -z "$SECRET" ]]; then
    SECRET="$(openssl rand -hex 24)"
  fi

  upsert_env_key "$ENV_FILE" "AUTH_USER" "$name"
  upsert_env_key "$ENV_FILE" "AUTH_PASS" "$PASS"
  upsert_env_key "$ENV_FILE" "AUTH_SECRET" "$SECRET"
  echo " - $name : user=$name | pass=$PASS (.env diperbarui)"
done

echo ""
echo "=== [2/3] Menghapus auth_basic dari Nginx ($NGINX_CONF) ==="
if [[ -f "$NGINX_CONF" ]]; then
  cp "$NGINX_CONF" "${NGINX_CONF}.bak.$(date +%Y%m%d%H%M%S)"
  sed -i -E '/^\s*auth_basic(_user_file)?\s+/d' "$NGINX_CONF"
  nginx -t
  systemctl reload nginx
  echo " - Nginx berhasil di-reload tanpa popup Basic Auth."
else
  echo " - File $NGINX_CONF tidak ditemukan, melewati update Nginx."
fi

echo ""
echo "=== [3/3] Restart PM2 agar aplikasi membaca AUTH_USER & AUTH_PASS dari .env ==="
for name in "${INSTANCES[@]}"; do
  if pm2 describe "minai-$name" >/dev/null 2>&1; then
    pm2 restart "minai-$name"
    echo " - PM2 minai-$name direstart"
  fi
done
pm2 save || true
echo "Selesai! Sekarang browser akan langsung menampilkan halaman UI Login MinAI."
