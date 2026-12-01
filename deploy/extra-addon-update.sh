#!/usr/bin/env bash
# Extra subtitle addon (e.g. a personal Subtito link) as a source for the Turkish .srt files the seedbox addon
# writes. Asks nothing, so it can run without a terminal:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/extra-addon-update.sh)"
# The addon's link holds a personal key. Put it, alone on one line, in ~/apps/nuvio/extra-addon-url.txt
# before running (never on the command line, so it stays out of shell history). The script moves it into
# seedbox.env as SUBS_EXTRA_ADDON_URL, deletes the file and only ever prints the link's host name.
# SECOND_TRACK=free|always|off before "bash" sets when a video gets a second Turkish file (SUBS_SECOND_TRACK in
# seedbox.env). Without it the current setting stays; if there is none, "free" is written: a second file only from
# a second ready Turkish subtitle, and at most one translation per video, only when there is no ready Turkish one.
#  1. Downloads the pinned code (src/*.js, Dockerfile), checks checksums; the seedbox copy must have no local edits.
#  2. Backs up seedbox-app/src, the Dockerfile, seedbox.env and altyazi.env to ~/apps/nuvio/backups/extra-<time>/.
#  3. Writes the code; adds nuvio-seedbox to the translator's ALLOWED_SUB_HOSTS in altyazi.env (so the
#     translator may read sources from the seedbox addon); rebuilds nuvio-seedbox, recreates nuvio-altyazi
#     only if altyazi.env changed.
#  4. Checks both answer, the translator reaches the seedbox addon and accepts it as a source, then tries the
#     extra addon with a known film. A failure of 1-4 puts the backup back. The extra addon not answering
#     does not (the rest keeps working); it is reported.
set -euo pipefail
REF="${REF:-3e3fb75ad317df5ff379b7aff491f3867efb3f01}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
APP="$DIR/seedbox-app"
SENV="$DIR/seedbox.env"
TENV="$DIR/altyazi.env"
URLFILE="$DIR/extra-addon-url.txt"
SVC=nuvio-seedbox
TSVC=nuvio-altyazi
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
wipe() { [ -f "$URLFILE" ] && { shred -u "$URLFILE" 2>/dev/null || rm -f "$URLFILE"; }; return 0; }

# file sha256 at $REF
NEW="
deluge.js 4b2990b49d17e993d2f751e73d6bdc6d4ce0c1d1275de543a9c2131e2c216087
extra.js df3a020d8c11c5ddb70281b9b39f2ffda6805dc375542fa34c21e730e94c95bc
filebrowser.js 89fcb886002fe72156cb0d087d3292b353d51b44e709dffeb247075d557e89fa
http.js 32489583b40bf8506f5bb25f689b3ef89ef336bf9dff3a49ed9aaad83c5f2b6c
prowlarr.js d08b022bea96f2faf82c6081597246acd5bd9cdbd2376923490cc8f2f990c5e3
select.js 21bc679a35bcf9234caeee3e4bddfbe82e3243e16a0649175cd76b07235f59f7
server.js 3414135185b18c591765aa2c2247b0d18af9c91103301916270219dcc3763428
store.js 18c179deb20201ad86847f8422c2c2b86a9111269b912fb23c31d07da7c7cd68
subs.js 04a8cb179b2f1feb40bb823fafc23a793417ebf7a8b09d7ba097f52d16d869b5
sync.js 845d9c618d0016bc46b5473b4f2a8125d741c8a9e13439ac28dfccb25e420b47
torrent.js d60326d33a41f3b3a0e1b188a93534f94ee61fee87c280d8d711b47651498c2c
Dockerfile 6faa791e2ffc8c974f530e87f7857dab95b94da585c670aeb85b56e7c7f6d297
"
# every version each src file ever had in the repo
KNOWN="
deluge.js 4b2990b49d17e993d2f751e73d6bdc6d4ce0c1d1275de543a9c2131e2c216087
extra.js 2917672bfe33f7b61ed3328d508d561905c3b43c4d0e49df55dcaba182039f9d
extra.js ce3579fc1b41c8b7605910de591626b23b82521c3197b27b4e41e2f9f205e4f0
extra.js df3a020d8c11c5ddb70281b9b39f2ffda6805dc375542fa34c21e730e94c95bc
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
server.js 3414135185b18c591765aa2c2247b0d18af9c91103301916270219dcc3763428
server.js 6b8158b49c0a8b32583af85dbb897dda1fb287f1102787c5b6986520708c49c1
server.js 8b02aeede005a2ff9801c1c2484ece6b50781bce4b96b197baaf2be2a6fe011f
server.js be776cd195ecaf74c1119033dddccc1eb1634991273fdcb56ec0202fa8166132
server.js e012f2d6122616ecf54508cebc7ec3af38d3e37bc662eadef224e8db0cfff242
server.js edc636fcfc93e7526bf29be57d9081a1d62a52bc339398a0e033c7635cb1e453
store.js 18c179deb20201ad86847f8422c2c2b86a9111269b912fb23c31d07da7c7cd68
store.js 4d9d6fb8239fc7dca7ca26f7d525dce6992ac2d21b95be03171bc99609d7962c
subs.js 24c074d9126e342b342149bb45a2c307fe619a36068b8fd6b1fbf580aa4892c9
subs.js 3f96f03acf17674af887961251a0b8cb936f607a02cef674aa005131f87195c1
subs.js 04a8cb179b2f1feb40bb823fafc23a793417ebf7a8b09d7ba097f52d16d869b5
subs.js 886c201c00987bc3137ef6acd4feb78cd1c6b66e1760004433ebc4eb6388af69
subs.js 91677d2c4d0566773b522d5e5dbdd405532248467f3e7827ab3a7f3e4fd77568
subs.js ac759a527efddd56c28d51feb72d1e4eaacedf5e4edc2e3177610d396840dc25
subs.js c2cb2973301ff79d9483c56e0c9c53311dcabdea165bbcade8c25ae63539373f
sync.js 845d9c618d0016bc46b5473b4f2a8125d741c8a9e13439ac28dfccb25e420b47
sync.js db7b5936c3a183cd58334b9a94ce6afc5d57b952f679c72380c2af17dae382db
sync.js dc29b4592590544b09446c536f361b5ff940ac904d475bc8b4e94f79a890a52d
torrent.js d60326d33a41f3b3a0e1b188a93534f94ee61fee87c280d8d711b47651498c2c
"
# The Dockerfile the first install made (blank lines and trailing spaces ignored).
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
hostof() { printf '%s' "$1" | sed -E 's#^[a-zA-Z]+://([^/]+).*#\1#'; }

echo "== 1/6 Checks and download (${REF:0:7})"
case "${SECOND_TRACK:-free}" in free|always|off) ;; *) die "SECOND_TRACK must be free, always or off." ;; esac
[ -d "$APP/src" ] && [ -f "$APP/Dockerfile" ] || die "~/apps/nuvio/seedbox-app/src or its Dockerfile not found."
[ -f "$SENV" ] || die "~/apps/nuvio/seedbox.env not found."
[ -f "$TENV" ] || die "~/apps/nuvio/altyazi.env not found."
cd "$DIR"
for c in "$SVC" "$TSVC"; do
  docker compose config --services | grep -qx "$c" || die "service $c not in compose.yaml."
  docker ps --filter "name=^${c}\$" --format '{{.Names}}' | grep -qx "$c" || die "container $c is not running."
done
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FILES="$(echo "$NEW" | awk 'NF==2 && $1!="Dockerfile"{print $1}')"
mkdir -p "$T/src"
for f in $FILES; do
  curl -fsSL "$RAW/src/$f" -o "$T/src/$f" || die "could not download src/$f."
  [ "$(sha "$T/src/$f")" = "$(want "$f")" ] || die "downloaded src/$f does not match the pinned version."
done
curl -fsSL "$RAW/Dockerfile" -o "$T/Dockerfile" || die "could not download the Dockerfile."
[ "$(sha "$T/Dockerfile")" = "$(want Dockerfile)" ] || die "downloaded Dockerfile does not match the pinned version."

# The extra addon's link: from the file, if there is one (read once, then deleted), else what seedbox.env has.
URL=""
if [ -f "$URLFILE" ]; then
  URL="$(grep -v '^[[:space:]]*$' "$URLFILE" | head -1 | tr -d '\r' | sed -E 's/^[[:space:]"'\'']+|[[:space:]"'\'']+$//g' || true)"
  wipe
  printf '%s' "$URL" | grep -Eq '^https://[A-Za-z0-9.-]+(:[0-9]+)?/[^[:space:]"'\''\\]*$' \
    || die "the line in extra-addon-url.txt is not an https link (the file was deleted; write the link there again)."
  BASE="${URL%/manifest.json}"; BASE="${BASE%/}"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$BASE/manifest.json" 2>/dev/null || true)"
  [ "$code" = 200 ] || die "the extra addon at $(hostof "$URL") did not answer its manifest (HTTP ${code:-000}). The file was deleted; check the link and write it there again."
  echo "  extra addon link: $(hostof "$URL") (${#URL} characters), manifest answers"
elif grep -q '^SUBS_EXTRA_ADDON_URL=.' "$SENV"; then
  echo "  extra addon link already in seedbox.env: $(hostof "$(grep '^SUBS_EXTRA_ADDON_URL=' "$SENV" | tail -1 | cut -d= -f2-)"), kept"
else
  echo "  no extra addon link yet (no ~/apps/nuvio/extra-addon-url.txt); installing the code only"
fi

echo "== 2/6 The seedbox copy has no local edits"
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
elif [ "$(norm "$APP/Dockerfile")" = "$OLD_DOCKERFILE" ]; then echo "  Dockerfile: the first one, will add ffmpeg + alass"
else
  echo "  Dockerfile: LOCAL EDITS. Difference to the new version ('-' seedbox copy, '+' new):"
  diff -u "$APP/Dockerfile" "$T/Dockerfile" | head -60 | sed 's/^/    /' || true
  bad=1
fi
[ "$bad" = 0 ] || die "the seedbox copy differs from the repo. Send the lines above so the edits can be merged."

echo "== 3/6 Backup"
B="$DIR/backups/extra-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$APP/src" "$APP/Dockerfile" "$B/"
cp -p "$SENV" "$B/seedbox.env"; cp -p "$TENV" "$B/altyazi.env"
echo "  backup: $B"
TCHANGED=0
restore() {
  echo "  Putting the backup back..."
  rm -rf "$APP/src"; cp -a "$B/src" "$APP/src"; cp -a "$B/Dockerfile" "$APP/Dockerfile"
  cp -p "$B/seedbox.env" "$SENV"; cp -p "$B/altyazi.env" "$TENV"
  docker compose up -d --build --no-deps --force-recreate "$SVC" >/dev/null 2>&1 || true
  [ "$TCHANGED" = 1 ] && { docker compose up -d --no-deps --force-recreate "$TSVC" >/dev/null 2>&1 || true; }
  echo "  Both addons are back as they were."
}
fail() {
  for c in "$SVC" "$TSVC"; do docker logs --tail 10 "$c" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'; done
  restore
  [ -n "$URL" ] && echo "  The extra addon link was not kept: write it to ~/apps/nuvio/extra-addon-url.txt again before the next try."
  echo "STOPPED: $*"; exit 1
}

echo "== 4/6 Write code and settings"
umask 077
for f in $FILES; do cp "$T/src/$f" "$APP/src/$f"; done
cp "$T/Dockerfile" "$APP/Dockerfile"
if [ -n "$URL" ]; then
  tmp="$SENV.new"; cp -p "$SENV" "$tmp"
  sed -i '/^SUBS_EXTRA_ADDON_URL=/d' "$tmp"
  printf 'SUBS_EXTRA_ADDON_URL=%s\n' "$URL" >> "$tmp"
  chmod 600 "$tmp"; mv "$tmp" "$SENV"
  echo "  seedbox.env: SUBS_EXTRA_ADDON_URL set ($(hostof "$URL"))"
fi
curst="$(grep '^SUBS_SECOND_TRACK=' "$SENV" | tail -1 | cut -d= -f2- | tr -d '"'\'' ' || true)"
st="${SECOND_TRACK:-${curst:-free}}"
case "$st" in free|always|off) ;; *) fail "SECOND_TRACK must be free, always or off." ;; esac
if [ "$st" != "$curst" ]; then
  tmp="$SENV.new"; cp -p "$SENV" "$tmp"
  sed -i '/^SUBS_SECOND_TRACK=/d' "$tmp"
  printf 'SUBS_SECOND_TRACK=%s\n' "$st" >> "$tmp"
  chmod 600 "$tmp"; mv "$tmp" "$SENV"
  echo "  seedbox.env: SUBS_SECOND_TRACK=$st"
else
  echo "  seedbox.env: SUBS_SECOND_TRACK=$st (kept)"
fi
cur="$(grep '^ALLOWED_SUB_HOSTS=' "$TENV" | tail -1 | cut -d= -f2- | tr -d '"'\'' ' || true)"
if [ -z "$cur" ]; then new="strem.io,wyzie.io,nuvio-seedbox"
elif printf ',%s,' "$cur" | grep -q ',nuvio-seedbox,'; then new=""
else new="$cur,nuvio-seedbox"
fi
if [ -n "$new" ]; then
  tmp="$TENV.new"; cp -p "$TENV" "$tmp"
  sed -i '/^ALLOWED_SUB_HOSTS=/d' "$tmp"
  printf 'ALLOWED_SUB_HOSTS=%s\n' "$new" >> "$tmp"
  chmod 600 "$tmp"; mv "$tmp" "$TENV"
  TCHANGED=1
  echo "  altyazi.env: ALLOWED_SUB_HOSTS=$new"
else
  echo "  altyazi.env: ALLOWED_SUB_HOSTS already has nuvio-seedbox"
fi

echo "== 5/6 Rebuild and check"
docker compose up -d --build --no-deps --force-recreate "$SVC" || fail "rebuild of $SVC failed."
[ "$TCHANGED" = 1 ] && { docker compose up -d --no-deps --force-recreate "$TSVC" || fail "restart of $TSVC failed."; }
ok=0
for i in $(seq 1 30); do
  sleep 2
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the seedbox addon did not start."
echo "  seedbox addon: up"
ok=0
for i in $(seq 1 30); do
  if docker exec "$SVC" node -e 'fetch("http://nuvio-altyazi:7000/tr/manifest.json").then(async r=>{const m=r.ok?await r.json():{};process.exit(r.ok&&!(m.behaviorHints||{}).configurationRequired?0:1)}).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
  sleep 2
done
[ "$ok" = 1 ] || fail "the translator (http://nuvio-altyazi:7000/tr) did not answer."
echo "  translator: up"
docker exec "$TSVC" node -e 'fetch("http://nuvio-seedbox:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null \
  || fail "the translator cannot reach the seedbox addon at http://nuvio-seedbox:7010."
echo "  translator reaches the seedbox addon: ok"
# A source address on the seedbox addon that does not exist: the translator must take it (not "Bad subtitle URL").
# It finds nothing there, so no translation is started and nothing is spent.
code="$(docker exec "$SVC" node -e '
  const u = "http://nuvio-seedbox:7010/subsrc/" + "0".repeat(40) + ".srt";
  fetch("http://nuvio-altyazi:7000/tr/translate/std/" + Buffer.from(u).toString("base64url") + ".srt").then((r) => console.log(r.status)).catch(() => console.log(0));' 2>/dev/null || true)"
[ "$code" = 200 ] || fail "the translator refuses sources from the seedbox addon (HTTP ${code:-0})."
echo "  translator accepts sources from the seedbox addon: ok"
docker exec "$SVC" node --env-file=/config/seedbox.env -e '
  const x = require("./src/extra");
  if (!x.enabled()) { console.log("  extra addon: not set"); process.exit(0); }
  x.check().then((c) => {
    console.log("  extra addon: " + JSON.stringify(c));
    return x.list("movie", "tt0111161", "");
  }).then((s) => {
    const langs = [...new Set(s.map((v) => v.lang))];
    console.log("  test film (The Shawshank Redemption): " + s.length + " subtitles, " + s.filter((v) => x.isTurkish(v.lang)).length +
      " Turkish; languages: " + langs.slice(0, 12).join(" ") + (langs.length > 12 ? " ..." : ""));
  }).catch((e) => console.log("  extra addon test: " + e.message));' || true
docker exec "$SVC" node -e '
  const fs = require("fs");
  const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
  fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/check")
    .then((r) => r.json()).then((c) => console.log("  subtitles: " + JSON.stringify(c.subtitles)))
    .catch((e) => console.log("  check page: " + e.message));' || true

echo "== 6/6 Done"
if grep -q '^SUBS_EXTRA_ADDON_URL=.' "$SENV"; then
  echo "  New downloads get up to two Turkish files: <video>.Subtito.tr.srt (and .Subtito2) are ready Turkish"
  echo "  subtitles from the extra addon, as they are (synced); <video>.Luna.tr.srt is a translation."
  echo "  Second file setting: $st. Existing Turkish files are kept and count toward the two."
  echo "  A film done before: tap its ready (lightning) line in Nuvio once and the missing file is added."
else
  echo "  The code is in, but no extra addon link is set. Write the link alone on one line to"
  echo "  ~/apps/nuvio/extra-addon-url.txt and run this same command again."
fi
echo "  Backup: $B"
exit 0
