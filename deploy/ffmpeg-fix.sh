#!/usr/bin/env bash
# Run ON the seedbox. Turns automatic subtitle sync back on for the seedbox addon (nuvio-seedbox in
# ~/apps/nuvio): the addon's check page says "sync: unavailable (ffmpeg, ffprobe not installed)".
# Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/ffmpeg-fix.sh)"
#  1. Looks first, changes nothing: are ffmpeg/ffprobe/alass in the running container, what the Dockerfile
#     installs, and whether seedbox.env points the tools somewhere else.
#  2. Fixes what it finds:
#     - tools present in the container  -> the addon only remembered one failed check (e.g. a timeout while
#       the box was busy): the container is recreated;
#     - Dockerfile installs no ffmpeg    -> adds "RUN apk add --no-cache ffmpeg" under FROM and rebuilds;
#     - Dockerfile installs it but the image lacks it -> rebuilds without the build cache.
#     Also puts in the pinned src/sync.js (a failed tool check is retried after 5 minutes instead of being
#     kept until a restart), but only if the seedbox copy is the unedited previous repo version.
#  3. Keeps a copy in ~/apps/nuvio/backups/ffmpeg-<time>/, checks the addon answers, ffmpeg and ffprobe run,
#     the sync self-test passes and the check page says sync "on". Any failure: puts the copy back, rebuilds.
#  seedbox.env is never changed. No secrets printed.
set -euo pipefail
REF="${REF:-95a467ba84668c8291d1108b60a2d79a7fc63eac}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
APP="$DIR/seedbox-app"
DF="$APP/Dockerfile"
SJ="$APP/src/sync.js"
SVC=nuvio-seedbox
OLD_SYNC=845d9c618d0016bc46b5473b4f2a8125d741c8a9e13439ac28dfccb25e420b47
NEW_SYNC=c37ec92af28c91525f7bbf4b3b057b32d4b4c1d0c9af76b2dcd2c730fec325d3
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }
intools() {
  docker exec "$SVC" sh -c '
    for t in ffmpeg ffprobe alass; do
      p="$(command -v "$t" 2>/dev/null || true)"
      if [ -z "$p" ]; then echo "$t: missing"; continue; fi
      a=$(date +%s)
      if [ "$t" = alass ]; then "$p" --help >/dev/null 2>&1; else "$p" -version >/dev/null 2>&1; fi
      r=$?; b=$(date +%s)
      if [ $r -eq 0 ]; then echo "$t: ok ($p, $((b-a)) s)"; else echo "$t: FAILS to run ($p, exit $r)"; fi
    done' 2>&1 || true
}

echo "== 1/5 Look (changes nothing)"
[ -f "$DF" ] && [ -f "$SJ" ] || die "~/apps/nuvio/seedbox-app/Dockerfile or src/sync.js not found."
cd "$DIR"
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
docker ps --filter "name=^${SVC}\$" --format '{{.Names}}' | grep -qx "$SVC" || die "container $SVC is not running."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
tl="$(intools)"; echo "$tl" | sed 's/^/  in container: /'
echo "  Dockerfile FROM: $(grep -m1 -i '^FROM' "$DF" || echo none)"
if grep -qi ffmpeg "$DF"; then echo "  Dockerfile: installs ffmpeg"; DF_HAS=1; else echo "  Dockerfile: does NOT install ffmpeg"; DF_HAS=0; fi
envs="$(grep -E '^(FFMPEG_PATH|FFPROBE_PATH|ALASS_PATH|SUBS_SYNC)=' "$DIR/seedbox.env" 2>/dev/null || true)"
if [ -n "$envs" ]; then echo "$envs" | sed 's/^/  seedbox.env: /'; else echo "  seedbox.env: no tool path or SUBS_SYNC lines"; fi
echo "$envs" | grep -qE '^(FFMPEG_PATH|FFPROBE_PATH)=' && die "seedbox.env sets FFMPEG_PATH/FFPROBE_PATH. Send this output; the env file is not changed by this script."

curl -fsSL "$RAW/src/sync.js" -o "$T/sync.js" || die "could not download src/sync.js."
[ "$(sha "$T/sync.js")" = "$NEW_SYNC" ] || die "downloaded sync.js does not match the pinned version."
cur="$(sha "$SJ")"
if [ "$cur" = "$NEW_SYNC" ]; then SYNC_ACT=keep; echo "  src/sync.js: already the new version"
elif [ "$cur" = "$OLD_SYNC" ]; then SYNC_ACT=replace; echo "  src/sync.js: previous repo version, will update"
else SYNC_ACT=keep; echo "  src/sync.js: not a known repo version, left as it is (the rebuild still fixes sync now)"; fi

if echo "$tl" | grep -q '^ffmpeg: ok' && echo "$tl" | grep -q '^ffprobe: ok'; then
  MODE=recreate; echo "  -> ffmpeg and ffprobe work in the container: the addon only kept an old failed check."
elif [ "$DF_HAS" = 0 ]; then
  grep -m1 -i '^FROM' "$DF" | grep -qi alpine || die "the Dockerfile's base image is not Alpine, so this script does not edit it. Send this output."
  MODE=add; echo "  -> will add ffmpeg to the Dockerfile and rebuild."
else
  MODE=nocache; echo "  -> the Dockerfile installs ffmpeg but the image lacks it: will rebuild without cache."
fi

echo "== 2/5 Backup"
B="$DIR/backups/ffmpeg-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$DF" "$B/Dockerfile"; cp -a "$SJ" "$B/sync.js"
echo "  backup: $B"
restore() {
  echo "  Putting the backup back..."
  cp -a "$B/Dockerfile" "$DF"; cp -a "$B/sync.js" "$SJ"
  docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}
fail() {
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: $*"; exit 1
}

echo "== 3/5 Change"
if [ "$SYNC_ACT" = replace ]; then cp "$T/sync.js" "$SJ"; echo "  src/sync.js updated"; fi
if [ "$MODE" = add ]; then
  awk 'BEGIN{d=0} {print} !d && toupper($1)=="FROM" {print "RUN apk add --no-cache ffmpeg"; d=1}' "$B/Dockerfile" > "$DF"
  echo "  Dockerfile:"; diff -u "$B/Dockerfile" "$DF" | sed 's/^/    /' || true
fi

echo "== 4/5 Rebuild nuvio-seedbox (can take a few minutes)"
if [ "$MODE" = nocache ]; then docker compose build --no-cache "$SVC" || fail "rebuild failed."; fi
docker compose up -d --build --no-deps --force-recreate "$SVC" || fail "rebuild failed."
ok=0
for i in $(seq 1 45); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the addon did not start."
echo "  addon: up"

echo "== 5/5 Verify"
tl="$(intools)"; echo "$tl" | sed 's/^/  in container: /'
{ echo "$tl" | grep -q '^ffmpeg: ok' && echo "$tl" | grep -q '^ffprobe: ok' && echo "$tl" | grep -q '^alass: ok'; } || fail "ffmpeg, ffprobe or alass still does not run."
st="$(docker exec "$SVC" node src/sync.js --selftest 2>&1 || true)"
echo "  $st"
echo "$st" | grep -q "sync self-test: ok" || fail "the sync self-test failed."
syncv="$(docker exec "$SVC" node -e '
  const fs = require("fs");
  const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
  fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/check")
    .then((r) => r.json()).then((c) => console.log((c.subtitles && c.subtitles.sync) || "?"))
    .catch((e) => console.log("check page: " + e.message));' 2>&1 || true)"
echo "  check page sync: $syncv"
[ "$syncv" = on ] || fail "the check page does not say sync on."
echo "Done. Subtitle sync is on again. Backup: $B"
