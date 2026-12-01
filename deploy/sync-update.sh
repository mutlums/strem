#!/usr/bin/env bash
# Automatic subtitle sync for the seedbox addon (nuvio-seedbox in ~/apps/nuvio). Asks nothing, so it can run
# without a terminal:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/sync-update.sh)"
#  1. Downloads the pinned code (src/*.js) and Dockerfile, checks their checksums.
#  2. Every file in seedbox-app/src must be an unedited repo version, and the Dockerfile the known one;
#     otherwise it stops with a diff and changes nothing.
#  3. Backs up seedbox-app/src and the Dockerfile to ~/apps/nuvio/backups/sync-<time>/.
#  4. Rebuilds ONLY nuvio-seedbox (the image gets ffmpeg and alass), checks the addon answers, runs the sync
#     self-test inside it and reads the addon's check page. Any failure: puts the backup back and rebuilds.
#  seedbox.env is not touched (sync is on by default; SUBS_SYNC=off there turns it off). No secrets printed.
set -euo pipefail
REF="${REF:-03e56fce81e0f6d44323a739ef9f40f946515a39}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
APP="$DIR/seedbox-app"
SVC=nuvio-seedbox
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }

# file sha256 at $REF
NEW="
deluge.js 4b2990b49d17e993d2f751e73d6bdc6d4ce0c1d1275de543a9c2131e2c216087
filebrowser.js 89fcb886002fe72156cb0d087d3292b353d51b44e709dffeb247075d557e89fa
http.js 32489583b40bf8506f5bb25f689b3ef89ef336bf9dff3a49ed9aaad83c5f2b6c
prowlarr.js d08b022bea96f2faf82c6081597246acd5bd9cdbd2376923490cc8f2f990c5e3
select.js 21bc679a35bcf9234caeee3e4bddfbe82e3243e16a0649175cd76b07235f59f7
server.js 8b02aeede005a2ff9801c1c2484ece6b50781bce4b96b197baaf2be2a6fe011f
store.js 18c179deb20201ad86847f8422c2c2b86a9111269b912fb23c31d07da7c7cd68
subs.js ac759a527efddd56c28d51feb72d1e4eaacedf5e4edc2e3177610d396840dc25
sync.js dc29b4592590544b09446c536f361b5ff940ac904d475bc8b4e94f79a890a52d
torrent.js d60326d33a41f3b3a0e1b188a93534f94ee61fee87c280d8d711b47651498c2c
Dockerfile 6faa791e2ffc8c974f530e87f7857dab95b94da585c670aeb85b56e7c7f6d297
"
# every version each src file ever had in the repo
KNOWN="
deluge.js 4b2990b49d17e993d2f751e73d6bdc6d4ce0c1d1275de543a9c2131e2c216087
filebrowser.js 5bcae8e04003f8e751c4f8ac723930271a3fb8c0adcfc5eba7d8302d7f3ba5fc
filebrowser.js 89fcb886002fe72156cb0d087d3292b353d51b44e709dffeb247075d557e89fa
filebrowser.js 94bf5c928081987bbc19824b410dbf89ec6c501438a02e9b0158b89b5002930f
filebrowser.js b7bea147e5d3e25a016e6390bad39b23d7cfa97757056ec50809bc088c2f2999
filebrowser.js eb9dfe282748ac05dea8dec6601a81aa53929ae977894f22d52825e97840d346
filebrowser.js f3f262984575ab15061bcfa49ea90cbee374adda259d8b71b9866363468624ca
http.js 32489583b40bf8506f5bb25f689b3ef89ef336bf9dff3a49ed9aaad83c5f2b6c
prowlarr.js 3d19fae43245b2fe6e894cd2903aa3f7d02f728597e609cc0823cdccfd0590bc
prowlarr.js 53420b49190381e265f12195d7c4fef79e772102ce90234bb45a9a91853f4d92
prowlarr.js 6156397295776be8776d747868949bc440fe680b2137db2d1795465d544f48e3
prowlarr.js d08b022bea96f2faf82c6081597246acd5bd9cdbd2376923490cc8f2f990c5e3
select.js 21bc679a35bcf9234caeee3e4bddfbe82e3243e16a0649175cd76b07235f59f7
server.js 0253c89c1d99b6b7b06fa9af75e8e7a28c486b44c9bccc2337bd7864587c6d04
server.js 6b8158b49c0a8b32583af85dbb897dda1fb287f1102787c5b6986520708c49c1
server.js 8b02aeede005a2ff9801c1c2484ece6b50781bce4b96b197baaf2be2a6fe011f
server.js be776cd195ecaf74c1119033dddccc1eb1634991273fdcb56ec0202fa8166132
server.js e012f2d6122616ecf54508cebc7ec3af38d3e37bc662eadef224e8db0cfff242
server.js edc636fcfc93e7526bf29be57d9081a1d62a52bc339398a0e033c7635cb1e453
store.js 18c179deb20201ad86847f8422c2c2b86a9111269b912fb23c31d07da7c7cd68
store.js 4d9d6fb8239fc7dca7ca26f7d525dce6992ac2d21b95be03171bc99609d7962c
subs.js 886c201c00987bc3137ef6acd4feb78cd1c6b66e1760004433ebc4eb6388af69
subs.js ac759a527efddd56c28d51feb72d1e4eaacedf5e4edc2e3177610d396840dc25
subs.js c2cb2973301ff79d9483c56e0c9c53311dcabdea165bbcade8c25ae63539373f
sync.js db7b5936c3a183cd58334b9a94ce6afc5d57b952f679c72380c2af17dae382db
sync.js dc29b4592590544b09446c536f361b5ff940ac904d475bc8b4e94f79a890a52d
torrent.js d60326d33a41f3b3a0e1b188a93534f94ee61fee87c280d8d711b47651498c2c
"
# The Dockerfile the install made (blank lines and trailing spaces ignored).
OLD_DOCKERFILE='FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY assets ./assets
ENV NODE_ENV=production
EXPOSE 7010
CMD ["node", "--env-file=/config/seedbox.env", "src/server.js"]'
norm() { sed -E 's/[[:space:]]+$//' "$1" | grep -v '^$' || true; }
sha() { sha256sum < "$1" | cut -c1-64; }
want() { echo "$NEW" | awk -v f="$1" '$1==f{print $2}'; }

echo "== 1/5 Checks and download (${REF:0:7})"
[ -d "$APP/src" ] && [ -f "$APP/Dockerfile" ] || die "~/apps/nuvio/seedbox-app/src or its Dockerfile not found."
cd "$DIR"
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
docker ps --filter "name=^${SVC}\$" --format '{{.Names}}' | grep -qx "$SVC" || die "container $SVC is not running."
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FILES="$(echo "$NEW" | awk 'NF==2 && $1!="Dockerfile"{print $1}')"
mkdir -p "$T/src"
for f in $FILES; do
  curl -fsSL "$RAW/src/$f" -o "$T/src/$f" || die "could not download src/$f."
  [ "$(sha "$T/src/$f")" = "$(want "$f")" ] || die "downloaded src/$f does not match the pinned version."
done
curl -fsSL "$RAW/Dockerfile" -o "$T/Dockerfile" || die "could not download the Dockerfile."
[ "$(sha "$T/Dockerfile")" = "$(want Dockerfile)" ] || die "downloaded Dockerfile does not match the pinned version."

echo "== 2/5 The seedbox copy has no local edits"
bad=0
for p in "$APP"/src/*; do
  f="$(basename "$p")"
  case "$f" in *.bak|*.orig|*~) echo "  note: src/$f left as it is"; continue ;; esac
  echo "$FILES" | grep -qx "$f" || { echo "  extra file not in the repo: src/$f"; bad=1; }
done
for f in $FILES; do
  if [ ! -f "$APP/src/$f" ]; then echo "  src/$f: new"; continue; fi
  h="$(sha "$APP/src/$f")"
  if [ "$h" = "$(want "$f")" ]; then echo "  src/$f: already the new version"; continue; fi
  if echo "$KNOWN" | grep -qx "$f $h"; then echo "  src/$f: unedited repo version, will update"; continue; fi
  echo "  src/$f: LOCAL EDITS. Difference to the new version ('-' seedbox copy, '+' new):"
  diff -u "$APP/src/$f" "$T/src/$f" | head -80 | sed 's/^/    /' || true
  bad=1
done
if [ "$(sha "$APP/Dockerfile")" = "$(want Dockerfile)" ]; then echo "  Dockerfile: already the new version"
elif [ "$(norm "$APP/Dockerfile")" = "$OLD_DOCKERFILE" ]; then echo "  Dockerfile: the installed one, will add ffmpeg + alass"
else
  echo "  Dockerfile: LOCAL EDITS. Difference to the new version ('-' seedbox copy, '+' new):"
  diff -u "$APP/Dockerfile" "$T/Dockerfile" | head -60 | sed 's/^/    /' || true
  bad=1
fi
[ "$bad" = 0 ] || die "the seedbox copy differs from the repo. Send the lines above so the edits can be merged."

echo "== 3/5 Backup"
B="$DIR/backups/sync-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$APP/src" "$APP/Dockerfile" "$B/"
echo "  backup: $B"
restore() {
  echo "  Putting the backup back..."
  rm -rf "$APP/src"; cp -a "$B/src" "$APP/src"; cp -a "$B/Dockerfile" "$APP/Dockerfile"
  docker compose up -d --build --no-deps "$SVC" >/dev/null 2>&1 || true
  echo "  The addon is back on its old version."
}
fail() {
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'
  restore; echo "STOPPED: $*"; exit 1
}

echo "== 4/5 Put the new version in and rebuild nuvio-seedbox (installs ffmpeg and alass, takes a few minutes)"
for f in $FILES; do cp "$T/src/$f" "$APP/src/$f"; done
cp "$T/Dockerfile" "$APP/Dockerfile"
docker compose up -d --build --no-deps "$SVC" || fail "rebuild failed."
ok=0
for i in $(seq 1 30); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the new version did not start."
echo "  addon: up"
st="$(docker exec "$SVC" node src/sync.js --selftest 2>&1 || true)"
echo "  $st"
echo "$st" | grep -q "sync self-test: ok" || fail "the sync self-test failed."
docker exec "$SVC" sh -c 'echo "  tools: $(ffmpeg -version | head -1 | cut -d" " -f1-3), alass $(ls -la /usr/local/bin/alass | awk "{print \$5}") bytes"' || true
docker exec "$SVC" node -e '
  const fs = require("fs");
  const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
  fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/check")
    .then((r) => r.json()).then((c) => console.log("  subtitles: " + JSON.stringify(c.subtitles)))
    .catch((e) => console.log("  check page: " + e.message));' || true

echo "== 5/5 Done"
echo "  New Turkish .srt files are now lined up with the video before they are written."
echo "  Backup: $B"
exit 0
