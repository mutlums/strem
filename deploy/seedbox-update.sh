#!/usr/bin/env bash
# Run ON the seedbox (Bytesized, rootless Docker): updates the running nuvio-seedbox container
# in ~/apps/nuvio with the Filebrowser re-login fix. Touches nothing else.
set -euo pipefail
REF="${REF:-nuvio-seedbox-eklentisi}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
F="$DIR/seedbox-app/src/filebrowser.js"
OLD=94bf5c928081987bbc19824b410dbf89ec6c501438a02e9b0158b89b5002930f
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"

[ -f "$F" ] || { echo "Not found: $F"; exit 1; }
tmp="$(mktemp)"
curl -fsSL "$RAW/src/filebrowser.js" -o "$tmp"
cur="$(sha256sum "$F" | cut -d' ' -f1)"
new="$(sha256sum "$tmp" | cut -d' ' -f1)"
if [ "$cur" = "$new" ]; then
  echo "filebrowser.js already up to date."
elif [ "$cur" = "$OLD" ]; then
  cp "$F" "$F.bak"
  cp "$tmp" "$F"
  echo "filebrowser.js updated (old copy: $F.bak)."
else
  echo "filebrowser.js on the seedbox is not the expected version; stopping without changes."
  exit 1
fi
rm -f "$tmp"

cd "$DIR"
svc="$(docker compose ps -a --format '{{.Service}} {{.Name}}' | awk '$2=="nuvio-seedbox"{print $1}')"
[ -n "$svc" ] || { echo "nuvio-seedbox service not found in compose.yaml"; exit 1; }
docker compose up -d --build "$svc"
sleep 3
docker ps --filter name=nuvio-seedbox --format '{{.Names}}: {{.Status}}'
echo "Done."
