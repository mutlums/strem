#!/usr/bin/env bash
# Run ON the seedbox. The seedbox addon (nuvio-seedbox in ~/apps/nuvio) then also finds an episode inside a
# season pack whose files carry only the episode number (EP01, E01, "Episode 1", " - 01", 第1話, 1화),
# e.g. MagicStar packs. Before this, such packs played the error video.
# Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/episode-names-update.sh)"
#  - Changes only seedbox-app/src/select.js, and only if it is the repo's original version (checksum checked);
#    any other copy -> stops, changes nothing and prints the difference so it can be merged.
#  - Keeps a copy as ~/apps/nuvio/backups/episodes-<time>/select.js, rebuilds only nuvio-seedbox, checks it
#    answers and picks EP01 from a test list; on any failure puts the old file back and rebuilds.
#    seedbox.env is not touched. No secrets printed.
set -euo pipefail
REF="${REF:-9fcd8d3}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
F="$DIR/seedbox-app/src/select.js"
SVC=nuvio-seedbox
OLD=21bc679a35bcf9234caeee3e4bddfbe82e3243e16a0649175cd76b07235f59f7
NEW=07507b4bb20fbf04af6b92a43c2a9c2fdd56b6a89f87f938321220815fbf91d9
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }

echo "== 1/4 Checks"
[ -f "$F" ] || die "$F not found."
cd "$DIR"
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
curl -fsSL "$RAW/src/select.js" -o "$T/select.js" || die "could not download src/select.js."
[ "$(sha "$T/select.js")" = "$NEW" ] || die "downloaded select.js does not match the pinned version."
cur="$(sha "$F")"
if [ "$cur" = "$NEW" ]; then echo "  select.js is already the new version. Nothing to do."; exit 0; fi
if [ "$cur" != "$OLD" ]; then
  echo "  this select.js has local edits. Difference (seedbox copy -> new version):"
  diff -u "$F" "$T/select.js" | sed 's/^/    /' || true
  die "select.js is not the original version; send this output so the change can be merged."
fi

echo "== 2/4 Backup"
B="$DIR/backups/episodes-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$F" "$B/select.js"
echo "  backup: $B/select.js"

echo "== 3/4 Replace select.js"
cp "$T/select.js" "$F"
echo "  replaced"

restore() {
  echo "  Putting the old file back..."
  cp -a "$B/select.js" "$F"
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
if ! docker exec "$SVC" sh -c 'cd /app 2>/dev/null || true; node -e "
const s=require(\"./src/select.js\");
const f=[1,2].map(n=>({path:\"P/[MagicStar] Show EP0\"+n+\" [WEBDL] [1080p].mkv\",size:n}));
const p=s.pickFile(f,{type:\"series\",season:1,episode:2});
process.exit(p&&/EP02/.test(p.path)?0:1)"'; then
  restore; echo "STOPPED: the new version did not pick EP02 from a test list."; exit 1
fi
echo "  self-test: EP02 picked from a test season pack"
echo "Done. Season packs that name episodes EP01, E01, ' - 01' and so on now play."
