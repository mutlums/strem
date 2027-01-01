#!/usr/bin/env bash
# Run ON the Bytesized box (user mutlums). Retires the OLD seedbox addon now that it runs on the new VPS:
#  - checks first that the addon on the VPS answers (stops if not);
#  - stops and removes only the nuvio-seedbox container, and takes its service out of ~/apps/nuvio/compose.yaml
#    so no later "docker compose up" starts it again;
#  - does NOT touch: the translator (nuvio-altyazi), seedbox.env, seedbox-app, seedbox-data, downloads,
#    subtitles, Deluge, Prowlarr, Filebrowser, AIOStreams, SubSyncer. Nothing is deleted.
# Undo: bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/box-restore-seedbox.sh)"
set -euo pipefail
VPS="${VPS:-https://nuvio.89-149-215-107.sslip.io}"
DIR="$HOME/apps/nuvio"
SVC=nuvio-seedbox
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }

echo "== 1/4 Checks"
cd "$DIR" 2>/dev/null || die "$DIR not found."
F=""; for f in compose.yaml compose.yml docker-compose.yaml docker-compose.yml; do [ -f "$f" ] && { F="$f"; break; }; done
[ -n "$F" ] || die "no compose file in $DIR."
if ! docker compose config --services | grep -qx "$SVC"; then
  echo "  $SVC is already out of $F."
  docker ps -a --filter "name=^${SVC}\$" --format '{{.Names}}' | grep -qx "$SVC" && { docker rm -f "$SVC" >/dev/null; echo "  removed the leftover container."; }
  echo "Done (nothing else to do)."; exit 0
fi
curl -fsS --max-time 20 "$VPS/health" >/dev/null || die "the addon on the new server ($VPS) does not answer; the old one stays running."
echo "  new server answers: $VPS"

echo "== 2/4 Backup"
B="$DIR/backups/retire-seedbox-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$F" "$B/$F"
echo "$F" > "$B/compose-file-name"
echo "  backup of $F: $B"

echo "== 3/4 Stop the old addon and take it out of $F"
docker compose stop "$SVC" >/dev/null 2>&1 || true
docker compose rm -f "$SVC" >/dev/null 2>&1 || true
docker rm -f "$SVC" >/dev/null 2>&1 || true
# Drop the "  nuvio-seedbox:" block (up to the next service or top-level key).
awk -v s="  $SVC:" '
  $0 == s { skip = 1; next }
  skip && (/^  [A-Za-z0-9_.-]+:/ || /^[A-Za-z]/) { skip = 0 }
  !skip { print }' "$B/$F" > "$F.new"
mv "$F.new" "$F"
if ! docker compose config -q 2>/dev/null || docker compose config --services | grep -qx "$SVC"; then
  cp -a "$B/$F" "$F"
  docker compose up -d "$SVC" >/dev/null 2>&1 || true
  echo; echo "STOPPED: the compose file could not be changed safely; it was put back and the old addon started again."; exit 1
fi
echo "  stopped and removed: $SVC (its files are kept)"

echo "== 4/4 Check the rest still runs"
for c in nuvio-altyazi; do
  if docker ps --filter "name=^${c}\$" --format '{{.Names}}' | grep -qx "$c"; then echo "  $c: running"; else echo "  $c: NOT running (it was not touched by this script)"; fi
done
docker ps --filter "name=^${SVC}\$" --format '{{.Names}}' | grep -qx "$SVC" && echo "  WARNING: $SVC still running" || echo "  $SVC: gone"
echo "Done. Kept as they were: $DIR/seedbox.env, seedbox-app, seedbox-data, the translator, all downloads and subtitles."
echo "Backup of the compose file: $B"
