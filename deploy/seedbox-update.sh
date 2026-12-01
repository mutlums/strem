#!/usr/bin/env bash
# Run ON the seedbox (Bytesized, rootless Docker): gives the running nuvio-seedbox container
# in ~/apps/nuvio the Filebrowser re-login fix (log in again on 401 or 403). Touches nothing else.
#  - seedbox copy = old repo version  -> replaced by the repo's fixed file
#  - seedbox copy = something else    -> only the one retry line is changed (401 -> 401 or 403)
# A copy of the file before the change is kept as filebrowser.js.bak.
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
echo "seedbox filebrowser.js sha256: $cur"

if [ "$cur" = "$new" ]; then
  echo "Already the repo's fixed version."
elif [ "$cur" = "$OLD" ]; then
  cp "$F" "$F.bak"; cp "$tmp" "$F"
  echo "Replaced with the repo's fixed version."
elif grep -q "res.status === 403" "$F"; then
  echo "This copy already retries on 403; only rebuilding."
  echo "----- for reference, seedbox copy vs repo version -----"
  diff -u "$F" "$tmp" || true
else
  n="$(grep -c "if (res.status === 401) {" "$F" || true)"
  if [ "$n" != "1" ]; then
    echo "Expected exactly one 'if (res.status === 401) {' line, found $n. Stopping without changes."
    echo "----- difference: seedbox copy vs repo version -----"
    diff -u "$F" "$tmp" || true
    exit 1
  fi
  cp "$F" "$F.bak"
  sed -i 's/if (res.status === 401) {/if (res.status === 401 || res.status === 403) {/' "$F"
  echo "Changed one line (retry login on 403 too):"
  diff -u "$F.bak" "$F" || true
  echo "----- for reference, seedbox copy vs repo version -----"
  diff -u "$F" "$tmp" || true
fi
rm -f "$tmp"
node_check="$(command -v node || true)"; [ -n "$node_check" ] && node --check "$F"

cd "$DIR"
# (Compose v2.18 on Bytesized has no template --format for ps, so look the service up by name.)
docker compose config --services | grep -qx nuvio-seedbox \
  || { echo "nuvio-seedbox service not found in compose.yaml"; exit 1; }
svc=nuvio-seedbox
docker compose up -d --build "$svc"
sleep 3
docker ps --filter name=nuvio-seedbox --format '{{.Names}}: {{.Status}}'
echo "Done."
