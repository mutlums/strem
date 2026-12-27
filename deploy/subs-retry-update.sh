#!/usr/bin/env bash
# Run ON the seedbox. Gives the seedbox addon (nuvio-seedbox in ~/apps/nuvio) the fix that re-tries subtitle
# jobs closed as "no matching video file" (e.g. Hanzaisha episodes played before the EP01 fix), at start and
# on the next play. Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/subs-retry-update.sh)"
#  - Changes only seedbox-app/src/subs.js, and only if it is the repo's previous version (checksum checked);
#    any other copy -> stops, changes nothing, prints the difference.
#  - Backup in ~/apps/nuvio/backups/subs-retry-<time>/subs.js; rebuilds only nuvio-seedbox (plain
#    "up -d --build", 15-minute time limit); checks the addon answers and runs the new file; on failure puts
#    the old file back and rebuilds. Then shows the subtitle jobs the addon picked up. seedbox.env untouched.
set -euo pipefail
REF="${REF:-f00ea4dd1b2e22ac2745b744b1be8fe94ddb1f85}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
F="$DIR/seedbox-app/src/subs.js"
SVC=nuvio-seedbox
OLD=0fc7b1dad4512be3a8339d9a75287e9a2fc92477d2ab2f631423082d6fdedca6
NEW=3005aec2604a3ad8af6754ffb7f3e0f6173046d1678d643dd4829ca00c70ccfa
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }
status_json() {
  docker exec "$SVC" node -e '
    const fs = require("fs");
    const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
    fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/status")
      .then((r) => r.json()).then((s) => console.log(JSON.stringify({ waiting: s.subtitles.waiting, recent: s.subtitles.recent.slice(0, 6), errors: s.errors.slice(0, 3) })))
      .catch((e) => console.log("status page: " + e.message));' 2>&1 || true
}

echo "== 1/4 Checks"
[ -f "$F" ] || die "$F not found."
cd "$DIR"
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
curl -fsSL "$RAW/src/subs.js" -o "$T/subs.js" || die "could not download src/subs.js."
[ "$(sha "$T/subs.js")" = "$NEW" ] || die "downloaded subs.js does not match the pinned version."
cur="$(sha "$F")"
if [ "$cur" = "$NEW" ]; then
  echo "  subs.js is already the new version on disk."
elif [ "$cur" != "$OLD" ]; then
  echo "  this subs.js is not the repo's previous version. Difference (seedbox copy -> new version):"
  diff -u "$F" "$T/subs.js" | head -120 | sed 's/^/    /' || true
  die "subs.js has local edits; send this output so the change can be merged."
fi

echo "== 2/4 Backup"
B="$DIR/backups/subs-retry-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$F" "$B/subs.js"
echo "  backup: $B/subs.js"

restore() {
  echo "  Putting the old file back..."
  cp -a "$B/subs.js" "$F"
  timeout 900 docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}
fail() {
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: $*"; exit 1
}

echo "== 3/4 Replace subs.js and rebuild nuvio-seedbox (up to 15 minutes)"
cp "$T/subs.js" "$F"
timeout 900 docker compose up -d --build --no-deps "$SVC" || fail "rebuild failed or took longer than 15 minutes."
ok=0
for i in $(seq 1 45); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the addon did not start."
echo "  addon: up"
docker exec "$SVC" sh -c 'cd /app 2>/dev/null || true; grep -q retryNoMatch src/subs.js' \
  || fail "the running container does not have the new subs.js (the rebuild did not pick it up)."
echo "  running container has the new subs.js"

echo "== 4/4 Subtitle jobs picked up (first 90 seconds)"
sleep 10
for i in 1 2 3 4 5 6; do
  s="$(status_json)"; echo "  $s"
  echo "$s" | grep -q '"recent":\[{' && break
  sleep 15
done
echo "Done. Episodes closed as \"no matching video file\" are being tried again; Turkish files can take a few minutes."
echo "Backup: $B"
