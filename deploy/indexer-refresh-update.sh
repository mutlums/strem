#!/usr/bin/env bash
# Run ON the seedbox. The seedbox addon (nuvio-seedbox in ~/apps/nuvio) then looks up Prowlarr's private
# indexers every 5 minutes instead of every hour, so a newly added indexer is searched within 5 minutes.
# Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/indexer-refresh-update.sh)"
#  - Changes only seedbox-app/src/prowlarr.js:
#      the repo's 1 Dec version  -> replaced by the pinned new version (checksum checked)
#      any other copy            -> only the one cache line is changed (3600e3 -> 300e3), shown as a diff
#      no such line              -> stops and changes nothing
#  - Keeps a copy as ~/apps/nuvio/backups/indexer-<time>/prowlarr.js, rebuilds only nuvio-seedbox, checks it
#    answers; on any failure puts the old file back and rebuilds. seedbox.env is not touched. No secrets printed.
set -euo pipefail
REF="${REF:-5ea94bfa372d3aa91df353cdd0beea50385f3b29}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
F="$DIR/seedbox-app/src/prowlarr.js"
SVC=nuvio-seedbox
OLD=d08b022bea96f2faf82c6081597246acd5bd9cdbd2376923490cc8f2f990c5e3
NEW=f3628027c53ccaab992588216fc66af041d6a547773a215cff01566f064e73a3
LINE='privateCache = { ids, until: Date.now() + 3600e3 };'
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }

echo "== 1/4 Checks"
[ -f "$F" ] || die "$F not found."
cd "$DIR"
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
cur="$(sha "$F")"
if [ "$cur" = "$NEW" ]; then echo "  prowlarr.js is already the new version. Nothing to do."; exit 0; fi

echo "== 2/4 Backup"
B="$DIR/backups/indexer-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$F" "$B/prowlarr.js"
echo "  backup: $B/prowlarr.js"

echo "== 3/4 Change prowlarr.js"
if [ "$cur" = "$OLD" ]; then
  curl -fsSL "$RAW/src/prowlarr.js" -o "$T/prowlarr.js" || die "could not download src/prowlarr.js."
  [ "$(sha "$T/prowlarr.js")" = "$NEW" ] || die "downloaded prowlarr.js does not match the pinned version."
  cp "$T/prowlarr.js" "$F"
  echo "  replaced the 1 Dec version with the new one"
else
  n="$(grep -cF "$LINE" "$F" || true)"
  [ "$n" = "1" ] || die "this prowlarr.js has local edits and not exactly one cache line (found $n). Send this output so it can be merged."
  sed -i 's/privateCache = { ids, until: Date.now() + 3600e3 };/privateCache = { ids, until: Date.now() + 300e3 };/' "$F"
  echo "  this copy has local edits, so only the cache line was changed:"
  diff -u "$B/prowlarr.js" "$F" | sed 's/^/    /' || true
fi

restore() {
  echo "  Putting the old file back..."
  cp -a "$B/prowlarr.js" "$F"
  docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}

echo "== 4/4 Rebuild nuvio-seedbox"
docker compose up -d --build --no-deps "$SVC" || { restore; echo "STOPPED: rebuild failed."; exit 1; }
ok=0
for i in $(seq 1 30); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
if [ "$ok" != 1 ]; then
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: the new version did not start."; exit 1
fi
echo "  addon: up"
echo "Done. New private indexers in Prowlarr are now searched within 5 minutes."
