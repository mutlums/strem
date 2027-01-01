#!/usr/bin/env bash
# Run ON the seedbox. Makes the seedbox addon's Turkish subtitles stay in sync (nuvio-seedbox in ~/apps/nuvio):
#  - with two releases of one episode on the box, Nuvio gets the subtitles of the release that is playing;
#  - when the video can't be read for syncing right now (busy box), nothing unsynced is written, it tries later;
#    a file that really could not be synced shows as "senkronsuz" in the menu;
#  - the From S03E03 Turkish files written unsynced this morning are moved (not deleted) to the backup folder,
#    so the addon writes synced ones after the restart.
# Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/sync-safe-update.sh)"
#  - Changes only seedbox-app/src/{subs,sync,server}.js, each only if it is the repo's previous version
#    (checksums checked); any other copy -> stops, changes nothing, prints the difference.
#  - Backup in ~/apps/nuvio/backups/sync-safe-<time>/ (the old files and the moved subtitles); rebuilds only
#    nuvio-seedbox (plain "up -d --build", 15-minute limit); checks the addon answers and runs the new files;
#    on failure puts everything back and rebuilds. seedbox.env is not touched; no secrets printed.
set -euo pipefail
REF="${REF:-568bc43dee8b40284664bfe79fb00a5c17e0da5f}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
SRC="$DIR/seedbox-app/src"
SVC=nuvio-seedbox
# file old-sha256 new-sha256
FILES="
subs.js 7caa5a6a78acfb4e3cf3dfc8c736f177304b2faaae99dc000cf6a1d09c371420 3e840f40132b25b13772f9da44775f2cbadace2ba71b03675c567697265a1816
sync.js c37ec92af28c91525f7bbf4b3b057b32d4b4c1d0c9af76b2dcd2c730fec325d3 0af9e48434ad4ea6fac599482b0801bdb021c17bf1682412d847e00b1e3ab3d9
server.js 527acf0afb8609d390bdaf291d421022934fff3ecfe7355aba3b10e7a669cfbd b05ce8d2b180987595a481be57ad01f7c0553ca1c6ef8221cb70f5d78f1912b2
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
B="$DIR/backups/sync-safe-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
while read -r f _ _; do [ -n "$f" ] && cp -a "$SRC/$f" "$B/$f"; done <<< "$FILES"
echo "  backup: $B"
# The unsynced From S03E03 Turkish files of this morning (both releases): moved, not deleted.
mkdir -p "$B/unsynced-subtitles"
: > "$B/unsynced-subtitles/moved-from.txt"
find "$HOME" -maxdepth 7 -path "$DIR/backups" -prune -o -type f -name 'From.S03E03.Mouse.Trap.*.Subtito*.tr.srt' -print 2>/dev/null |
while IFS= read -r p; do
  printf '%s\n' "$p" >> "$B/unsynced-subtitles/moved-from.txt"
  mv -n "$p" "$B/unsynced-subtitles/$(basename "$p")" && echo "  moved to backup: $(basename "$p")"
done
echo "  unsynced From S03E03 files moved: $(wc -l < "$B/unsynced-subtitles/moved-from.txt")"

restore() {
  echo "  Putting the old files back..."
  while read -r f _ _; do [ -n "$f" ] && cp -a "$B/$f" "$SRC/$f"; done <<< "$FILES"
  while IFS= read -r p; do
    [ -n "$p" ] && [ -f "$B/unsynced-subtitles/$(basename "$p")" ] && mv -n "$B/unsynced-subtitles/$(basename "$p")" "$p"
  done < "$B/unsynced-subtitles/moved-from.txt"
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
docker exec "$SVC" sh -c 'cd /app 2>/dev/null || true; grep -q retryNoTools src/subs.js && grep -q "sync not possible yet" src/subs.js && grep -q "timeout: 60000" src/sync.js && grep -q "subs.sidecars(meta, filename)" src/server.js' \
  || fail "the running container does not have the new files."
echo "  running container has the new files"
echo "  subtitle jobs in the first 3 minutes (From S03E03 should be written synced again):"
sleep 20
for i in 1 2 3 4 5 6 7 8; do
  s="$(docker exec "$SVC" node -e '
    const fs = require("fs");
    const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
    fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/status").then((r) => r.json())
      .then((s) => console.log(JSON.stringify({ waiting: s.subtitles.waiting, recent: s.subtitles.recent.slice(0, 4).map((x) => x.file + " -> " + x.result) })))
      .catch((e) => console.log("status page: " + e.message));' 2>&1 || true)"
  echo "  $s"
  echo "$s" | grep -q 'From.S03E03.*synced to' && echo "$s" | grep -q 'Xan.*synced to\|synced to.*Xan' && break
  sleep 20
done
echo "Done. Close the episode in Nuvio and open it again to get the right subtitles."
echo "Backup: $B"
