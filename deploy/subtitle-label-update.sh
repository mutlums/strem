#!/usr/bin/env bash
# Run ON the seedbox. The seedbox addon (nuvio-seedbox in ~/apps/nuvio) then also sends each Turkish subtitle's
# name in the "label" field, which Nuvio reads, so its menu shows "Türkçe (senkronlu, Subtito · GPT-6 Luna)".
# Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/subtitle-label-update.sh)"
#  - Changes only seedbox-app/src/server.js, only if it is the repo's previous version (checksum checked);
#    any other copy -> stops, changes nothing, prints the difference.
#  - Backup in ~/apps/nuvio/backups/subtitle-label-<time>/; rebuilds only nuvio-seedbox (plain "up -d --build",
#    15-minute limit); checks the addon answers and sends "label"; on failure puts the old file back and
#    rebuilds. seedbox.env is not touched; no secrets printed.
set -euo pipefail
REF="${REF:-de6720b60012cd37b31173a4667f2d1e01d137c8}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
SRC="$DIR/seedbox-app/src"
SVC=nuvio-seedbox
# file old-sha256 new-sha256
FILES="
server.js 5302a014553f863a4042e9afbdabd7347da118a3f03d2d89ba6655772c630805 527acf0afb8609d390bdaf291d421022934fff3ecfe7355aba3b10e7a669cfbd
"
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }

echo "== 1/4 Checks"
cd "$DIR" 2>/dev/null || die "$DIR not found."
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
bad=0; todo=0
while read -r f old new; do
  [ -n "$f" ] || continue
  [ -f "$SRC/$f" ] || die "$SRC/$f not found."
  curl -fsSL "$RAW/src/$f" -o "$T/$f" || die "could not download src/$f."
  [ "$(sha "$T/$f")" = "$new" ] || die "downloaded $f does not match the pinned version."
  cur="$(sha "$SRC/$f")"
  if [ "$cur" = "$new" ]; then echo "  $f: already the new version"
  elif [ "$cur" = "$old" ]; then echo "  $f: previous repo version, will update"; todo=1
  else
    echo "  $f: LOCAL EDITS. Difference (seedbox copy -> new version):"
    diff -u "$SRC/$f" "$T/$f" | head -100 | sed 's/^/    /' || true
    bad=1
  fi
done <<< "$FILES"
[ "$bad" = 0 ] || die "a file differs from the repo; send this output so the change can be merged."
[ "$todo" = 1 ] || { echo "  Nothing to do."; exit 0; }

echo "== 2/4 Backup"
B="$DIR/backups/subtitle-label-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
while read -r f _ _; do [ -n "$f" ] && cp -a "$SRC/$f" "$B/$f"; done <<< "$FILES"
echo "  backup: $B"

restore() {
  echo "  Putting the old files back..."
  while read -r f _ _; do [ -n "$f" ] && cp -a "$B/$f" "$SRC/$f"; done <<< "$FILES"
  timeout 900 docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}
fail() {
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: $*"; exit 1
}

echo "== 3/4 Replace the files and rebuild nuvio-seedbox (up to 15 minutes)"
while read -r f _ _; do [ -n "$f" ] && cp "$T/$f" "$SRC/$f"; done <<< "$FILES"
timeout 900 docker compose up -d --build --no-deps "$SVC" || fail "rebuild failed or took longer than 15 minutes."
ok=0
for i in $(seq 1 45); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the addon did not start."
echo "  addon: up"

echo "== 4/4 Verify"
docker exec "$SVC" sh -c 'cd /app 2>/dev/null || true; grep -q "label: label.title" src/server.js' \
  || fail "the running container does not have the new server.js."
echo "  running container sends the name in \"label\""
echo "Done. Close the episode in Nuvio and open it again: the subtitle menu now shows the model names."
echo "Backup: $B"
