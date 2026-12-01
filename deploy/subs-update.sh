#!/usr/bin/env bash
# Run ON the seedbox (Bytesized, rootless Docker), in a terminal:
#   curl -fsSL https://raw.githubusercontent.com/mutlums/strem/nuvio-seedbox-eklentisi/deploy/subs-update.sh | bash
# Gives the nuvio-seedbox container in ~/apps/nuvio the "Turkish .srt next to finished downloads" feature.
#  1. Checks every file in seedbox-app/src is an unedited repo version. Any local edit: stops, changes nothing.
#  2. Finds the translator link: the translator's own server key (/tr) if it has one, otherwise asks you to
#     paste the translator link you added to Nuvio (hidden input; it holds your Gemini key).
#     Checks from inside the container that the translator answers. Fails: stops, changes nothing.
#  3. Backs up seedbox-app/src and seedbox.env to ~/apps/nuvio/backups/subs-<time>/.
#  4. Puts the new code in, adds TRANSLATOR_URL to seedbox.env, rebuilds ONLY nuvio-seedbox.
#  5. Health check; if the addon doesn't come up, puts the backup back and rebuilds again.
# Touches nothing else: no torrents, no translator settings, no other container.
set -euo pipefail
REF="${REF:-d5b87f8200591e6aa70bbe7b8155ba4dec511acf}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
APP="$DIR/seedbox-app"
ENVF="$DIR/seedbox.env"
TR_ENV="$DIR/altyazi.env"
TR_INTERNAL="${TR_INTERNAL:-http://nuvio-altyazi:7000}"
SVC=nuvio-seedbox
FILES="server.js store.js filebrowser.js deluge.js prowlarr.js select.js torrent.js http.js subs.js"
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"

# sha256 of every version of each file the repo ever had (an unedited copy matches one of these).
known() {
  case "$1" in
    server.js) echo "0253c89c1d99b6b7b06fa9af75e8e7a28c486b44c9bccc2337bd7864587c6d04 6b8158b49c0a8b32583af85dbb897dda1fb287f1102787c5b6986520708c49c1 be776cd195ecaf74c1119033dddccc1eb1634991273fdcb56ec0202fa8166132 e012f2d6122616ecf54508cebc7ec3af38d3e37bc662eadef224e8db0cfff242 edc636fcfc93e7526bf29be57d9081a1d62a52bc339398a0e033c7635cb1e453" ;;
    store.js) echo "4d9d6fb8239fc7dca7ca26f7d525dce6992ac2d21b95be03171bc99609d7962c" ;;
    filebrowser.js) echo "5bcae8e04003f8e751c4f8ac723930271a3fb8c0adcfc5eba7d8302d7f3ba5fc 94bf5c928081987bbc19824b410dbf89ec6c501438a02e9b0158b89b5002930f eb9dfe282748ac05dea8dec6601a81aa53929ae977894f22d52825e97840d346 f3f262984575ab15061bcfa49ea90cbee374adda259d8b71b9866363468624ca" ;;
    deluge.js) echo "4b2990b49d17e993d2f751e73d6bdc6d4ce0c1d1275de543a9c2131e2c216087" ;;
    prowlarr.js) echo "3d19fae43245b2fe6e894cd2903aa3f7d02f728597e609cc0823cdccfd0590bc 53420b49190381e265f12195d7c4fef79e772102ce90234bb45a9a91853f4d92 6156397295776be8776d747868949bc440fe680b2137db2d1795465d544f48e3 d08b022bea96f2faf82c6081597246acd5bd9cdbd2376923490cc8f2f990c5e3" ;;
    select.js) echo "21bc679a35bcf9234caeee3e4bddfbe82e3243e16a0649175cd76b07235f59f7" ;;
    torrent.js) echo "d60326d33a41f3b3a0e1b188a93534f94ee61fee87c280d8d711b47651498c2c" ;;
    http.js) echo "32489583b40bf8506f5bb25f689b3ef89ef336bf9dff3a49ed9aaad83c5f2b6c" ;;
    *) echo "" ;;
  esac
}

die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }

[ -d "$APP/src" ] && [ -f "$ENVF" ] || die "~/apps/nuvio/seedbox-app/src or seedbox.env not found."
cd "$DIR"
docker compose config --services | grep -qx "$SVC" || die "service $SVC not in compose.yaml."
docker compose config --services | grep -qx nuvio-altyazi || die "service nuvio-altyazi not in compose.yaml."
docker ps --filter "name=^${SVC}\$" --format '{{.Names}}' | grep -qx "$SVC" || die "container $SVC is not running."

echo "== 1/5 Download the new version ($REF)"
NEW="$(mktemp -d)"
trap 'rm -rf "$NEW"' EXIT
for f in $FILES; do
  curl -fsSL "$RAW/src/$f" -o "$NEW/$f" || die "could not download src/$f"
  [ -s "$NEW/$f" ] || die "src/$f downloaded empty"
done

echo "== 2/5 Check the seedbox copy has no local edits"
bad=0
for p in "$APP"/src/*; do
  f="$(basename "$p")"
  case " $FILES " in *" $f "*) ;; *) echo "  extra file not in the repo: src/$f"; bad=1; continue ;; esac
done
for f in $FILES; do
  [ -f "$APP/src/$f" ] || { [ "$f" = subs.js ] && continue; echo "  missing: src/$f"; bad=1; continue; }
  cur="$(sha256sum "$APP/src/$f" | cut -d' ' -f1)"
  new="$(sha256sum "$NEW/$f" | cut -d' ' -f1)"
  if [ "$cur" = "$new" ]; then echo "  src/$f: already the new version"; continue; fi
  if [[ " $(known "$f") " == *" $cur "* ]]; then echo "  src/$f: unedited repo version, will update"; continue; fi
  echo "  src/$f: LOCAL EDITS (sha $cur). Difference to the new version:"
  diff -u "$APP/src/$f" "$NEW/$f" | head -80 || true
  bad=1
done
[ "$bad" = 0 ] || die "the seedbox copy differs from the repo. Send the lines above so the edits can be merged."

echo "== 3/5 Translator link"
TURL=""
if grep -qE '^TRANSLATOR_URL=.+' "$ENVF"; then
  echo "  seedbox.env already has TRANSLATOR_URL; keeping it."
else
  if [ -f "$TR_ENV" ] && grep -qE '^GEMINI_API_KEY=.+' "$TR_ENV" && ! grep -qE '^ADDON_PASSWORD=.+' "$TR_ENV"; then
    TURL="$TR_INTERNAL/tr"
    echo "  Translator has its own server key: using $TURL"
  else
    LINK="${TRANSLATOR_LINK:-}"
    if [ -z "$LINK" ]; then
      [ -r /dev/tty ] || die "no terminal to ask for the translator link. Run this in a terminal yourself."
      echo "  Paste the translator link you added to Nuvio (ends with /manifest.json)."
      echo "  It holds your Gemini key, so it is not shown while you paste. Then press Enter:"
      read -rs LINK </dev/tty || true
      echo
    fi
    LINK="$(printf '%s' "$LINK" | tr -d '[:space:]')"
    [[ "$LINK" =~ ^https?://[^/]+(/[A-Za-z0-9_%.~=-]+)/manifest\.json$ ]] || die "that doesn't look like a translator link (https://.../<settings>/manifest.json)."
    TURL="$TR_INTERNAL${BASH_REMATCH[1]}"
    echo "  Will use the internal address $TR_INTERNAL with your link's settings part."
  fi
  # Ask the translator from inside the running container (same Docker network). Prints only status + name.
  docker exec -e T="$TURL" "$SVC" node -e '
    fetch(process.env.T + "/manifest.json").then(async (r) => {
      const m = r.ok ? await r.json() : {};
      console.log("  translator answered " + r.status + (m.name ? " (" + m.name + ")" : ""));
      process.exit(r.ok && /\(/.test(m.name || "") ? 0 : 1);
    }).catch((e) => { console.log("  translator not reachable: " + e.message); process.exit(1); });' \
    || die "the translator did not answer as a configured addon (name should end with the language, e.g. (Türkçe))."
fi

echo "== 4/5 Back up, put the new code in, rebuild only $SVC"
B="$DIR/backups/subs-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$APP/src" "$B/src"
cp -p "$ENVF" "$B/seedbox.env"
echo "  backup: $B"
restore() {
  echo "  Restoring the backup..."
  rm -rf "$APP/src"; cp -a "$B/src" "$APP/src"
  cp -p "$B/seedbox.env" "$ENVF"
  docker compose up -d --build --no-deps "$SVC"
  echo "  Backup restored and $SVC rebuilt with the old code."
}
for f in $FILES; do cp "$NEW/$f" "$APP/src/$f"; done
if [ -n "$TURL" ]; then
  { echo ""; echo "# Turkish .srt next to finished downloads (translator addon, internal address)"; echo "TRANSLATOR_URL=$TURL"; } >> "$ENVF"
fi
docker compose up -d --build --no-deps "$SVC" || { restore; echo "STOPPED: rebuild failed."; exit 1; }

echo "== 5/5 Check"
ok=0
for i in 1 2 3 4 5 6 7 8 9 10; do
  sleep 3
  if docker exec "$SVC" node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
if [ "$ok" != 1 ]; then
  echo "  The addon did not come up. Last log lines:"
  docker logs --tail 15 "$SVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}/#/<hidden>/#g'
  restore
  echo "STOPPED: new version did not start; the old one is back."
  exit 1
fi
docker logs --tail 3 "$SVC" 2>&1 | grep -i "seedbox addon" | sed -E 's#/[A-Za-z0-9_-]{20,}/#/<hidden>/#g' || true
# Subtitle part of the addon's own check page (no secrets: translator name and Filebrowser write right).
docker exec "$SVC" node -e '
  const fs = require("fs");
  const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
  fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/check")
    .then((r) => r.json()).then((c) => console.log("  subtitles: " + JSON.stringify(c.subtitles)))
    .catch((e) => console.log("  check page: " + e.message));' || true
docker ps --filter "name=^${SVC}\$" --format '  {{.Names}}: {{.Status}}'
echo "Done. Open a film in Nuvio with the Seedbox addon; when it has finished downloading, a .tr.srt appears next to it."
