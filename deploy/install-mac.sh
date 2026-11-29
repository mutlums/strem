#!/usr/bin/env bash
# Seedbox eklentisi, macOS (Mac mini) kurulumu. sudo gerekmez, sistem ayarına dokunmaz.
# Kurulum yeri: ~/nuvio-seedbox  (Node da içine, ~/nuvio-seedbox/node altına)
# Otomatik başlatma: ~/Library/LaunchAgents/com.nuvio.seedbox.plist (girişte başlar, çökerse yeniden başlar)
# Uyku: servis çalışırken "caffeinate -i" Mac'in kendiliğinden uyumasını engeller.
set -euo pipefail
REPO_TARBALL="${REPO_TARBALL:-https://codeload.github.com/mutlums/strem/tar.gz/refs/heads/nuvio-seedbox-eklentisi}"
APP="$HOME/nuvio-seedbox"
ENVF="$APP/.env"
PORT=7010
LABEL=com.nuvio.seedbox
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if lsof -nP -iTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 && ! launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
  echo "Port $PORT başka bir uygulama tarafından kullanılıyor, durdum."; exit 1
fi

mkdir -p "$APP"
# Node 22 (nodejs.org resmi paketi, sadece bu klasöre)
NODE="$APP/node/bin/node"
if [ ! -x "$NODE" ]; then
  case "$(uname -m)" in arm64) ARCH=darwin-arm64;; *) ARCH=darwin-x64;; esac
  SUMS=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt)
  F=$(echo "$SUMS" | awk -v a="$ARCH.tar.gz" '$2 ~ a"$" {print $2}')
  curl -fsSL "https://nodejs.org/dist/latest-v22.x/$F" -o /tmp/nuvio-node.tar.gz
  echo "$SUMS" | grep " $F\$" | sed "s| $F| /tmp/nuvio-node.tar.gz|" | shasum -a 256 -c -
  mkdir -p "$APP/node" && tar -xzf /tmp/nuvio-node.tar.gz -C "$APP/node" --strip-components=1 && rm /tmp/nuvio-node.tar.gz
fi
echo "Node: $($NODE -v)"

# Eklenti kodu (ayar dosyası ve data korunur)
mkdir -p "$APP/app" "$APP/data" "$APP/logs"
curl -fsSL "$REPO_TARBALL" | tar -xz -C "$APP/app" --strip-components=1

# Ayar dosyası: token otomatik, şifre/anahtar alanları boş (kullanıcı kendisi doldurur)
if [ ! -f "$ENVF" ]; then
  TOKEN=$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | cut -c1-28)
  sed "s|^ADDON_TOKEN=.*|ADDON_TOKEN=$TOKEN|; s|^PORT=.*|PORT=$PORT|; s|^PUBLIC_URL=.*|# PUBLIC_URL boş kalsın (evde LAN adresi kullanılır)|" "$APP/app/.env.example" > "$ENVF"
  chmod 600 "$ENVF"
fi

mkdir -p "$HOME/Library/LaunchAgents"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-i</string>
    <string>$NODE</string><string>--env-file=$ENVF</string><string>$APP/app/src/server.js</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>DATA_FILE</key><string>$APP/data/state.json</string></dict>
  <key>WorkingDirectory</key><string>$APP/app</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$APP/logs/out.log</string>
  <key>StandardErrorPath</key><string>$APP/logs/err.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
sleep 3

TOKEN=$(grep '^ADDON_TOKEN=' "$ENVF" | cut -d= -f2)
IP=$(ipconfig getifaddr en0 || ipconfig getifaddr en1 || echo "MAC-IP")
curl -fsS "http://127.0.0.1:$PORT/$TOKEN/manifest.json" >/dev/null && echo "Eklenti çalışıyor."
echo "Nuvio adresi: http://$IP:$PORT/$TOKEN/manifest.json"
echo "Şimdi açılan dosyada Prowlarr/Deluge/Filebrowser bilgilerini doldur, kaydet, sonra:"
echo "  launchctl kickstart -k gui/$(id -u)/$LABEL"
open -e "$ENVF"
