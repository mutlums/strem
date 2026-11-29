#!/usr/bin/env bash
# Gizli değerleri ekrana yazdırmadan /etc/nuvio-seedbox.env dosyasına koyar.
set -euo pipefail
ENVF=/etc/nuvio-seedbox.env
[ "$(id -u)" = 0 ] || { echo "root olarak çalıştır"; exit 1; }
[ -f "$ENVF" ] || { echo "Önce install.sh çalıştır"; exit 1; }
setval() {
  local key="$1" val="$2" tmp
  tmp=$(mktemp)
  grep -v "^$key=" "$ENVF" > "$tmp" || true
  printf '%s=%s\n' "$key" "$val" >> "$tmp"
  cat "$tmp" > "$ENVF"; rm -f "$tmp"; chmod 600 "$ENVF"
}
ask() {
  local key="$1" label="$2" v
  read -r -s -p "$label (yazarken görünmez, boş bırakırsan değişmez): " v; echo
  [ -n "$v" ] && setval "$key" "$v" && echo "  kaydedildi"
}
ask PROWLARR_API_KEY "Prowlarr API anahtarı"
ask DELUGE_PASSWORD "Deluge şifresi"
ask FILEBROWSER_PASSWORD "Filebrowser şifresi"
systemctl restart nuvio-seedbox
echo "TAMAM, servis yeniden başlatıldı."
