#!/usr/bin/env bash
# Run ON the Bytesized box. Undoes box-retire-seedbox.sh: puts the compose file back from the newest
# backups/retire-seedbox-* folder and starts the old nuvio-seedbox addon again (same files, same link).
set -euo pipefail
DIR="$HOME/apps/nuvio"
SVC=nuvio-seedbox
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"
cd "$DIR"
B="$(ls -d backups/retire-seedbox-* 2>/dev/null | sort | tail -1)"
[ -n "$B" ] || { echo "STOPPED: no backups/retire-seedbox-* folder found."; exit 1; }
F="$(cat "$B/compose-file-name")"
cp -a "$F" "$B/$F.before-restore" 2>/dev/null || true
cp -a "$B/$F" "$F"
timeout 900 docker compose up -d --no-deps "$SVC"
sleep 5
docker ps --filter "name=^${SVC}\$" --format '{{.Names}}: {{.Status}}'
echo "Done. The old addon runs again from $B."
