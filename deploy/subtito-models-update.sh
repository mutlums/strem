#!/usr/bin/env bash
# Run ON the seedbox. The seedbox addon (nuvio-seedbox in ~/apps/nuvio) then names the model in Subtito's Turkish
# subtitles in the player's menu: "Türkçe (senkronlu, Subtito · GPT-6 Luna)" / "... · Gemini 3.8 Flash".
# Files written earlier get their model the next time the title's subtitle list is opened. File names stay.
# Asks nothing:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/subtito-models-update.sh)"
#  - Changes only seedbox-app/src/{subs,extra,server}.js, each only if it is the repo's previous version
#    (checksums checked); any other copy -> stops, changes nothing, prints the difference.
#  - Backup in ~/apps/nuvio/backups/subtito-models-<time>/; rebuilds only nuvio-seedbox (plain "up -d --build",
#    15-minute limit); checks the addon answers and runs the new files; on failure puts the old files back
#    and rebuilds. seedbox.env is not touched; the Subtito link is never printed.
set -euo pipefail
REF="${REF:-527a5523d3600759205cb38b7ff0e4de6e457513}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
SRC="$DIR/seedbox-app/src"
SVC=nuvio-seedbox
# file old-sha256 new-sha256
FILES="
subs.js 3005aec2604a3ad8af6754ffb7f3e0f6173046d1678d643dd4829ca00c70ccfa 7caa5a6a78acfb4e3cf3dfc8c736f177304b2faaae99dc000cf6a1d09c371420
extra.js 45365bfc7345c13cbd31f50fc25f094cc1b9adcba2ed9ebed50d4ab2e65dc3ee e9c38cd1040e1c1aa61c10d8fa0104b0cae1356a8af84cec5cf10c62311baa61
server.js c03f57a39cbe2c1fc30a38209352e4f756a7fc06daabc5c0a4b076ba9dfc8dd3 5302a014553f863a4042e9afbdabd7347da118a3f03d2d89ba6655772c630805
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
B="$DIR/backups/subtito-models-$(date +%Y%m%d%H%M%S)"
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
docker exec "$SVC" sh -c 'cd /app 2>/dev/null || true; node -e "
const x=require(\"./src/extra.js\"), s=require(\"./src/subs.js\");
const m=x.modelOf({lang:\"Turpby\",label:\"\u{1F319} GPT-6 Luna\"});
const t=s.labelOf(\"V.Subtito2.tr.srt\", m).title;
if (m!==\"GPT-6 Luna\" || t!==\"Türkçe (senkronlu, Subtito · GPT-6 Luna)\") { console.log(\"got: \"+m+\" / \"+t); process.exit(1); }
console.log(\"  label test: \"+t)"' || fail "the running container does not label with the model."
echo "Done. Open the episode again: the subtitle menu names the model (older files may need one more opening)."
echo "Backup: $B"
