#!/usr/bin/env bash
# Run ON the new VPS, as root. Fixes the episode lists of the Nuvio seedbox addon in /opt/nuvio:
# "Show S01E01 1080p" was read as "episodes 1 to 108", so episode 2's list showed episode 1's release as ready
# (and, with "only ready releases", hid the real episode 2 results). A single file that names another episode
# is no longer played for this one.
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/vps-select-update.sh)"
#  - Changes only seedbox-app/src/select.js, only if it is the repo's previous version (checksum checked).
#  - Backup in /opt/nuvio/backups/select-<time>/; rebuilds only nuvio-seedbox (15-minute limit); checks the addon
#    answers and runs the new file; on failure puts the old file back and rebuilds. No secrets printed.
set -euo pipefail
REF="${REF:-e96cb7eeec8ec5ba42ce1a3ac89c25b6260e5c7c}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="${DIR:-/opt/nuvio}"
SRC="$DIR/seedbox-app/src"
SVC=nuvio-seedbox
OLD=07507b4bb20fbf04af6b92a43c2a9c2fdd56b6a89f87f938321220815fbf91d9
NEW=13d6402fa04a4740bff046d9e320af7f27ca08107693ab1967066244691b8de6
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }

echo "== 1/4 Checks"
[ "$(id -u)" = 0 ] || die "run as root."
cd "$DIR" 2>/dev/null || die "$DIR not found."
[ -f "$SRC/select.js" ] || die "$SRC/select.js not found."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
curl -fsSL "$RAW/src/select.js" -o "$T/select.js" || die "could not download src/select.js."
[ "$(sha "$T/select.js")" = "$NEW" ] || die "downloaded select.js does not match the pinned version."
cur="$(sha "$SRC/select.js")"
if [ "$cur" = "$NEW" ]; then echo "  select.js: already the new version"; exit 0
elif [ "$cur" = "$OLD" ]; then echo "  select.js: previous repo version, will update"
else
  echo "  select.js: LOCAL EDITS. Difference (server copy -> new version):"
  diff -u "$SRC/select.js" "$T/select.js" | head -80 | sed 's/^/    /' || true
  die "the file differs from the repo; send this output so the change can be merged."
fi

echo "== 2/4 Backup"
B="$DIR/backups/select-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$SRC/select.js" "$B/select.js"
echo "  backup: $B"
restore() {
  echo "  Putting the old file back..."
  cp -a "$B/select.js" "$SRC/select.js"
  timeout 900 docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}
fail() {
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: $*"; exit 1
}

echo "== 3/4 Replace the file and rebuild nuvio-seedbox (up to 15 minutes)"
cp "$T/select.js" "$SRC/select.js"
timeout 900 docker compose up -d --build --no-deps "$SVC" || fail "rebuild failed or took longer than 15 minutes."
ok=0
for i in $(seq 1 45); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the addon did not start."
echo "  addon: up"

echo "== 4/4 Verify"
docker exec "$SVC" node -e '
  const { episodeMatch } = require("/app/src/select.js");
  process.exit(episodeMatch("Show S01E01 1080p", 1, 2) === null && episodeMatch("Show S01E01 1080p", 1, 1) === "episode" ? 0 : 1);' \
  || fail "the running container does not have the new file."
echo "  running container has the new file"
echo "Done. In Nuvio, close the episode list and open it again."
echo "Backup: $B"
