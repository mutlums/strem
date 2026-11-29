#!/usr/bin/env bash
# HTTPS: Caddy + sslip.io adresi. 80/443 boş değilse hiçbir şeye dokunmadan durur.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "root olarak çalıştır"; exit 1; }
if ss -ltn '( sport = :80 or sport = :443 )' | grep -q LISTEN; then
  echo "80 veya 443 kullanımda:"; ss -ltnp '( sport = :80 or sport = :443 )'; echo "DURDU, hiçbir şey değişmedi."; exit 1
fi
IP=$(curl -fsS -4 https://api.ipify.org)
HOSTNAME_="$(echo "$IP" | tr . -).sslip.io"
if command -v caddy >/dev/null; then
  echo "Caddy zaten kurulu; mevcut ayarına dokunmamak için DURDU."; exit 1
fi
if true; then
  apt-get update -qq && apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq && apt-get install -y -qq caddy
fi
cat > /etc/caddy/Caddyfile <<CF
$HOSTNAME_ {
	reverse_proxy 127.0.0.1:7010
}
CF
systemctl restart caddy
sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=https://$HOSTNAME_|" /etc/nuvio-seedbox.env
systemctl restart nuvio-seedbox
sleep 8
curl -fsS "https://$HOSTNAME_/health" && echo && echo "HTTPS TAMAM: https://$HOSTNAME_"
