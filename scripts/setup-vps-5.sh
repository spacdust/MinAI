#!/usr/bin/env bash
set -euo pipefail

REPO_URL="${MINAI_REPO_URL:-https://github.com/spacdust/MinAI.git}"
BASE_DIR="${MINAI_BASE_DIR:-/opt/minai}"
NAMES=(${MINAI_INSTANCES:-anin dewi tamii angle nisa})
START_INTERNAL_PORT="${MINAI_START_PORT:-3001}"
START_PUBLIC_PORT="${MINAI_PUBLIC_PORT:-8081}"

echo "=== [1/3] Memastikan paket dasar, firewall, & PM2 startup ==="
apt update
apt install -y git nginx apache2-utils ufw
ufw allow OpenSSH
ufw allow "${START_PUBLIC_PORT}:$((START_PUBLIC_PORT + ${#NAMES[@]} - 1))/tcp"
ufw --force enable
pm2 startup systemd -u root --hp /root || true

mkdir -p "$BASE_DIR"
NGINX_CONF="/etc/nginx/sites-available/minai"
: > "$NGINX_CONF"

SUMMARY=""
PORT="$START_INTERNAL_PORT"
NGINX_PORT="$START_PUBLIC_PORT"
PUBLIC_IP="$(curl -4 -fsS ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"

for name in "${NAMES[@]}"; do
  echo ""
  echo "=========================================="
  echo " Setup: $name (internal :$PORT -> public :$NGINX_PORT)"
  echo "=========================================="

  if [[ ! -d "$BASE_DIR/$name/.git" ]]; then
    git clone "$REPO_URL" "$BASE_DIR/$name"
  fi

  cd "$BASE_DIR/$name"
  printf "PORT=%s\nNODE_ENV=production\n" "$PORT" > .env
  chmod +x start-minai.sh
  NODE_ENV=development npm run install:all
  npm run build

  pm2 delete "minai-$name" >/dev/null 2>&1 || true
  pm2 start "$BASE_DIR/$name/start-minai.sh" --name "minai-$name" --cwd "$BASE_DIR/$name" --interpreter bash

  PASS="$(openssl rand -hex 6)"
  htpasswd -cb "/etc/nginx/.htpasswd-$name" "$name" "$PASS"

  cat << EOF >> "$NGINX_CONF"
server {
    listen $NGINX_PORT;
    server_name _;
    auth_basic "MinAI - $name";
    auth_basic_user_file /etc/nginx/.htpasswd-$name;
    client_max_body_size 100M;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }
}
EOF

  SUMMARY="${SUMMARY}\n- ${name} : http://${PUBLIC_IP}:${NGINX_PORT} | user: ${name} | pass: ${PASS}"
  PORT=$((PORT + 1))
  NGINX_PORT=$((NGINX_PORT + 1))
done

pm2 save
ln -sf "$NGINX_CONF" /etc/nginx/sites-enabled/minai
nginx -t && systemctl reload nginx

echo ""
echo "=========================================="
echo " SELESAI! DAFTAR AKSES DASHBOARD MINAI:"
echo "=========================================="
printf "%b\n" "$SUMMARY"
echo "=========================================="
