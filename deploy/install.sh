#!/usr/bin/env bash
# Seedbox eklentisi kurulumu (Ubuntu/Debian). Mevcut servislere dokunmaz:
# kendi kullanıcısı, /opt/nuvio-seedbox, /etc/nuvio-seedbox.env ve nuvio-seedbox.service.
set -euo pipefail
REPO_TARBALL="${REPO_TARBALL:-https://codeload.github.com/mutlums/strem/tar.gz/refs/heads/nuvio-seedbox-eklentisi}"
APP=/opt/nuvio-seedbox
ENVF=/etc/nuvio-seedbox.env
PORT=7010
[ "$(id -u)" = 0 ] || { echo "root olarak çalıştır"; exit 1; }

if ss -ltn "( sport = :$PORT )" | grep -q LISTEN && ! systemctl is-active --quiet nuvio-seedbox; then
  echo "Port $PORT başka bir şey tarafından kullanılıyor, durduruldu."; exit 1
fi

# Node 18+ (yoksa nodejs.org'dan 22.x, /opt/node altına)
NODE=$(command -v node || true)
if [ -z "$NODE" ] || [ "$($NODE -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  if [ ! -x /opt/node/bin/node ]; then
    F=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | awk '/linux-x64.tar.xz$/{print $2}')
    curl -fsSL "https://nodejs.org/dist/latest-v22.x/$F" -o /tmp/node.tar.xz
    curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep " $F\$" | sed "s| $F| /tmp/node.tar.xz|" | sha256sum -c -
    mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 && rm /tmp/node.tar.xz
  fi
  NODE=/opt/node/bin/node
fi
echo "Node: $($NODE -v)"

id nuvioseedbox >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin nuvioseedbox
mkdir -p "$APP"
curl -fsSL "$REPO_TARBALL" | tar -xz -C "$APP" --strip-components=1
mkdir -p "$APP/data" && chown -R nuvioseedbox:nuvioseedbox "$APP/data"

if [ ! -f "$ENVF" ]; then
  TOKEN=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | cut -c1-28)
  sed "s|^ADDON_TOKEN=.*|ADDON_TOKEN=$TOKEN|; s|^PORT=.*|PORT=$PORT|" "$APP/.env.example" > "$ENVF"
  chmod 600 "$ENVF"
fi

cat > /etc/systemd/system/nuvio-seedbox.service <<UNIT
[Unit]
Description=Nuvio seedbox addon
After=network-online.target

[Service]
User=nuvioseedbox
EnvironmentFile=$ENVF
Environment=HOST=127.0.0.1
ExecStart=$NODE $APP/src/server.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$APP/data
ProtectHome=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now nuvio-seedbox
systemctl restart nuvio-seedbox
sleep 2
curl -fsS "http://127.0.0.1:$PORT/health" && echo && echo "KURULUM TAMAM"
