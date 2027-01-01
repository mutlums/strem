#!/usr/bin/env bash
# Run ON the new VPS, as root. Better automatic subtitle sync for the Nuvio seedbox addon in /opt/nuvio:
#  - the video is read once; the Turkish subtitle is aligned both to the video's own text subtitle and to its
#    sound, each result is scored, and the best believable one is kept;
#  - a result that fits the speech worse than the subtitle did before is refused; an embedded track that does
#    not belong to the sound (commentary, another cut) is not trusted; when not sure, the file is written as
#    "senkronsuz" instead of wrongly "senkronlu";
#  - also brings the episode-list fix (episode 1 no longer listed for episode 2) if it is not there yet.
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/vps-sync-update.sh)"
#  - Changes only seedbox-app/src/{sync,subs,select}.js, each only if it is a known repo version (checksums);
#    any other copy -> stops, changes nothing, prints the difference.
#  - Backup in /opt/nuvio/backups/sync-score-<time>/; rebuilds only nuvio-seedbox (15-minute limit); checks the
#    addon answers, runs the new files and passes the alass self-test; on failure puts the old files back.
set -euo pipefail
REF="${REF:-a96637b6ad74c45c69bc5a0e806515b22adf8bf1}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="${DIR:-/opt/nuvio}"
SRC="$DIR/seedbox-app/src"
SVC=nuvio-seedbox
# file new-sha256 old-sha256...
FILES="
sync.js 50045f0b67084e46e7d7ec34e4398e01e7395d422e736487ae9d7f9cf69c4a4e 0af9e48434ad4ea6fac599482b0801bdb021c17bf1682412d847e00b1e3ab3d9
subs.js ac055dfa1ebfc5c257e172afa9a38881aee0ae4fe515be998d8ceffe049f517f 3e840f40132b25b13772f9da44775f2cbadace2ba71b03675c567697265a1816
select.js 13d6402fa04a4740bff046d9e320af7f27ca08107693ab1967066244691b8de6 07507b4bb20fbf04af6b92a43c2a9c2fdd56b6a89f87f938321220815fbf91d9
"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }

echo "== 1/4 Checks"
[ "$(id -u)" = 0 ] || die "run as root."
cd "$DIR" 2>/dev/null || die "$DIR not found."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
bad=0; TODO=""
while read -r f new olds; do
  [ -n "$f" ] || continue
  [ -f "$SRC/$f" ] || die "$SRC/$f not found."
  curl -fsSL "$RAW/src/$f" -o "$T/$f" || die "could not download src/$f."
  [ "$(sha "$T/$f")" = "$new" ] || die "downloaded $f does not match the pinned version."
  cur="$(sha "$SRC/$f")"
  if [ "$cur" = "$new" ]; then echo "  $f: already the new version"
  elif [[ " $olds " == *" $cur "* ]]; then echo "  $f: previous repo version, will update"; TODO="$TODO $f"
  else
    echo "  $f: LOCAL EDITS. Difference (server copy -> new version):"
    diff -u "$SRC/$f" "$T/$f" | head -80 | sed 's/^/    /' || true
    bad=1
  fi
done <<< "$FILES"
[ "$bad" = 0 ] || die "a file differs from the repo; send this output so the change can be merged."
[ -n "$TODO" ] || { echo "  Nothing to do."; exit 0; }

echo "== 2/4 Backup"
B="$DIR/backups/sync-score-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
for f in $TODO; do cp -a "$SRC/$f" "$B/$f"; done
echo "  backup: $B"
restore() {
  echo "  Putting the old files back..."
  for f in $TODO; do cp -a "$B/$f" "$SRC/$f"; done
  timeout 900 docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}
fail() {
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: $*"; exit 1
}

echo "== 3/4 Replace the files and rebuild nuvio-seedbox (up to 15 minutes)"
for f in $TODO; do cp "$T/$f" "$SRC/$f"; done
timeout 900 docker compose up -d --build --no-deps "$SVC" || fail "rebuild failed or took longer than 15 minutes."
ok=0
for i in $(seq 1 45); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the addon did not start."
echo "  addon: up"

echo "== 4/4 Verify"
docker exec "$SVC" sh -c 'cd /app && grep -q "function speechFit" src/sync.js && grep -q "r.score" src/subs.js && node -e "
  const { episodeMatch } = require(\"./src/select.js\");
  process.exit(episodeMatch(\"Show S01E01 1080p\", 1, 2) === null ? 0 : 1);"' \
  || fail "the running container does not have the new files."
docker exec "$SVC" sh -c 'cd /app && node src/sync.js --selftest' | sed 's/^/  /' | grep -q 'self-test: ok' \
  || fail "the sync self-test failed in the new container."
echo "  running container has the new files; sync self-test ok"
echo "Done. New subtitles show in the addon's status page with the reason they were trusted, e.g."
echo "  'synced to embedded eng subtitle, -7.2 s, 100% of lines match'."
echo "Backup: $B"
