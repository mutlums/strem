#!/usr/bin/env bash
# Run ON the new VPS, as root (Debian/Ubuntu). Moves the Nuvio seedbox addon and the subtitle translator
# from the Bytesized box (~/apps/nuvio) to this server. Bytesized keeps Prowlarr, Deluge, Filebrowser and the
# videos; video still goes from the box straight to Nuvio. The old install on the box is NOT stopped or changed.
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/vps-install.sh)"
#
# What it does:
#  1. Checks this server (root, apt, ports). Caddy listens only on the public IP, so Tailscale (or anything else
#     on its own 100.x address) keeps port 443. If 443 is taken on the public IP too, HTTPS uses port 8443.
#     Tailscale itself is not touched.
#  2. Installs Docker if missing (Docker's official get.docker.com script).
#  3. Copies from the box, box -> VPS directly: seedbox.env, altyazi.env (keys), seedbox-app, altyazi-app (the
#     exact code running there) and seedbox-data (the addon's records). Keys never appear on screen.
#     First run: makes an SSH key on this server that can ONLY read that archive from the box, prints one
#     command to run on the box that allows it, and stops. Run that on the box, then run this script again.
#     (Or put an archive made on the box at /root/nuvio-move.tgz and run again.)
#     Done once; later runs keep the copied files.
#  4. Writes /opt/nuvio/compose.yaml (nuvio-seedbox, nuvio-altyazi, caddy for HTTPS) and sets PUBLIC_URL to
#     https://nuvio.<ip-with-dashes>.sslip.io (or HOST=<your.domain> to use your own address).
#     If the copied addon lacks the "only ready releases" change, that one file is updated (checksum pinned).
#  5. Builds and starts (30-minute limit), waits for the addon.
#  6. Checks Prowlarr, Deluge, Filebrowser, translator, sync and HTTPS, then prints the new link for Nuvio
#     (also saved in /root/nuvio-link.txt, readable by root only).
# Safe to run again.
set -euo pipefail
BOX="${BOX:-mutlums@cronos.bysh.me}"
REF="${REF:-3f06d8ffd4eae461971d968c463ba2810a38f58e}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="${DIR:-/opt/nuvio}"
KEY="${KEY:-/root/.ssh/nuvio_box_ed25519}"
ARCHIVE="${ARCHIVE:-/root/nuvio-move.tgz}"
LINKF="${LINKF:-/root/nuvio-link.txt}"
OLD_SERVER=b05ce8d2b180987595a481be57ad01f7c0553ca1c6ef8221cb70f5d78f1912b2
NEW_SERVER=d42e1861e67b9f96cb456607c50186be3fade667b58cd7160c882b3fe91d772f
BOXCMD='cd ~/apps/nuvio && tar czf - --exclude=node_modules --exclude=.git seedbox.env altyazi.env seedbox-app altyazi-app seedbox-data'
NEED="seedbox.env altyazi.env seedbox-app/Dockerfile seedbox-app/src/server.js altyazi-app/Dockerfile seedbox-data/state.json"

die() { echo; echo "STOPPED: $*"; exit 1; }
sha() { sha256sum < "$1" | cut -c1-64; }
mask() { sed -E 's#/[A-Za-z0-9_-]{16,}#/<hidden>#g; s/((key|token|pass|password|secret)[^=:]*[=:] *)[^ ,"]+/\1***/Ig'; }

echo "== 1/6 Checks"
[ "$(id -u)" = 0 ] || die "run as root."
command -v apt-get >/dev/null || die "this script needs Debian or Ubuntu (apt-get not found)."
command -v curl >/dev/null || { apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null; }
IP="$(curl -4 -fsS --max-time 15 https://api.ipify.org || curl -4 -fsS --max-time 15 https://ifconfig.me || true)"
[[ "$IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die "could not find this server's IPv4 address. Nothing was changed."
# Caddy listens only on the public address, so programs that listen only on other addresses (Tailscale on its
# 100.x / fd7a: address) keep their ports. If the public IP is not on this server (NAT), listen on all addresses.
if ip -4 -o addr show 2>/dev/null | grep -qw "inet $IP"; then BIND="$IP"; else BIND=""; fi
# taken PORT -> prints the programs that block PORT on the address Caddy would use
taken() {
  { ss -ltnpH "( sport = :$1 )" 2>/dev/null | grep -v docker-proxy || true; } | while read -r _ _ _ local _ rest; do
    a="${local%:*}"
    if [ -z "$BIND" ] || [ "$a" = "0.0.0.0" ] || [ "$a" = "*" ] || [ "$a" = "[::]" ] || [ "$a" = "$BIND" ]; then
      echo "    $local $rest"
    fi
  done
}
t80="$(taken 80)"
[ -z "$t80" ] || { echo "$t80"; die "port 80 is used by another program (above); it is needed for the HTTPS certificate. Nothing was changed."; }
HTTPS_PORT="${HTTPS_PORT:-}"
if [ -z "$HTTPS_PORT" ]; then
  if [ -z "$(taken 443)" ]; then HTTPS_PORT=443
  elif [ -z "$(taken 8443)" ]; then HTTPS_PORT=8443
  else taken 443; taken 8443; die "ports 443 and 8443 are both used by other programs (above). Nothing was changed."
  fi
fi
other="$(ss -ltnpH '( sport = :443 )' 2>/dev/null | grep -v docker-proxy | awk '{print $4}' | paste -sd' ' || true)"
[ -z "$other" ] || echo "  port 443 is also used on: $other (left alone)"
echo "  public address $IP; HTTPS port $HTTPS_PORT${BIND:+ (only on $BIND)}"

echo "== 2/6 Docker"
if ! docker compose version >/dev/null 2>&1; then
  echo "  installing Docker..."
  curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
  sh /tmp/get-docker.sh >/tmp/get-docker.log 2>&1 || { tail -20 /tmp/get-docker.log; die "Docker install failed."; }
  rm -f /tmp/get-docker.sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true
docker compose version >/dev/null 2>&1 || die "docker compose does not work."
echo "  $(docker --version)"

echo "== 3/6 Copy from the box"
if [ -f "$DIR/seedbox.env" ] && [ -f "$DIR/seedbox-data/state.json" ]; then
  echo "  already copied earlier, keeping $DIR as it is"
else
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
  if [ -f "$ARCHIVE" ]; then
    echo "  using $ARCHIVE"
    cp "$ARCHIVE" "$T/move.tgz"
  else
    mkdir -p "$(dirname "$KEY")" && chmod 700 "$(dirname "$KEY")"
    [ -f "$KEY" ] || ssh-keygen -q -t ed25519 -N '' -C nuvio-vps-copy -f "$KEY"
    if ! ssh -i "$KEY" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=25 \
         "$BOX" > "$T/move.tgz" 2> "$T/err" || ! tar tzf "$T/move.tgz" >/dev/null 2>&1; then
      echo "  The box does not let this server read the files yet."
      sed 's/^/    ssh: /' "$T/err" | head -3
      echo
      echo "  >>> Run this ONE command on the Bytesized box (mutlums@cronos.bysh.me). It lets this server's key"
      echo "      read only the Nuvio files (nothing else, no shell):"
      echo
      echo "mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo 'command=\"$BOXCMD\",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat "$KEY.pub")' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && echo BOX-OK"
      echo
      echo "  >>> Then run this script again on this server."
      exit 2
    fi
  fi
  list="$(tar tzf "$T/move.tgz")"
  for f in $NEED; do
    printf '%s\n' "$list" | sed 's#^\./##' | grep -qx "$f" || die "the archive from the box has no $f. Nothing was installed."
  done
  mkdir -p "$T/x"
  tar xzf "$T/move.tgz" --no-same-owner -C "$T/x"
  rm -f "$T/move.tgz"
  chmod 600 "$T/x/seedbox.env" "$T/x/altyazi.env"
  if command -v python3 >/dev/null; then
    python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$T/x/seedbox-data/state.json" 2>/dev/null \
      || die "the records file came over broken (the addon may have been writing it). Nothing was installed; run the script again."
  fi
  mkdir -p "$DIR"; chmod 700 "$DIR"
  cp -a "$T/x/." "$DIR/"; chmod 700 "$DIR"
  echo "  copied: keys (not shown), addon code, translator code, addon records ($(du -sh "$DIR/seedbox-data" | cut -f1))"
fi
mkdir -p "$DIR/altyazi-cache" "$DIR/caddy-data" "$DIR/caddy-config"

echo "== 4/6 Settings"
[ -n "${HOST:-}" ] || HOST="nuvio.${IP//./-}.sslip.io"
if [ "$HTTPS_PORT" = 443 ]; then BASE="https://$HOST"; else BASE="https://$HOST:$HTTPS_PORT"; fi
echo "  address: $BASE"
if grep -q '^PUBLIC_URL=' "$DIR/seedbox.env"; then
  sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=$BASE#" "$DIR/seedbox.env"
else
  printf '\nPUBLIC_URL=%s\n' "$BASE" >> "$DIR/seedbox.env"
fi
grep -qE '^ADDON_TOKEN=.{16,}' "$DIR/seedbox.env" || die "seedbox.env has no ADDON_TOKEN."
grep -qE '^TRANSLATOR_URL=http://nuvio-altyazi:7000' "$DIR/seedbox.env" || echo "  note: TRANSLATOR_URL is not the internal translator address; left as it was."
cur="$(sha "$DIR/seedbox-app/src/server.js")"
if [ "$cur" = "$OLD_SERVER" ]; then
  curl -fsSL "$RAW/src/server.js" -o "$DIR/server.js.new" || die "could not download src/server.js."
  [ "$(sha "$DIR/server.js.new")" = "$NEW_SERVER" ] || { rm -f "$DIR/server.js.new"; die "downloaded server.js does not match the pinned version."; }
  cp -a "$DIR/seedbox-app/src/server.js" "$DIR/server.js.from-box"
  mv "$DIR/server.js.new" "$DIR/seedbox-app/src/server.js"
  echo "  added the 'only ready releases' change (box copy kept as $DIR/server.js.from-box)"
elif [ "$cur" = "$NEW_SERVER" ]; then
  echo "  addon code: newest version"
else
  echo "  addon code: as copied from the box"
fi
cat > "$DIR/compose.yaml" <<YAML
services:
  nuvio-seedbox:
    build: ./seedbox-app
    image: nuvio-seedbox:local
    container_name: nuvio-seedbox
    restart: unless-stopped
    environment:
      DATA_FILE: /data/state.json
    volumes:
      - ./seedbox.env:/config/seedbox.env:ro
      - ./seedbox-data:/data
    networks: [nuvio]

  nuvio-altyazi:
    build: ./altyazi-app
    image: nuvio-altyazi:local
    container_name: nuvio-altyazi
    restart: unless-stopped
    env_file: ./altyazi.env
    environment:
      CACHE_DIR: /cache
    volumes:
      - ./altyazi-cache:/cache
    networks: [nuvio]

  caddy:
    image: caddy:2
    container_name: nuvio-caddy
    restart: unless-stopped
    ports:
      - "${BIND:+$BIND:}80:80"
      - "${BIND:+$BIND:}$HTTPS_PORT:$HTTPS_PORT"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - ./caddy-data:/data
      - ./caddy-config:/config
    networks: [nuvio]
    depends_on: [nuvio-seedbox]

networks:
  nuvio: {}
YAML
if [ "$HTTPS_PORT" = 443 ]; then SITE="$HOST"; else SITE="$HOST:$HTTPS_PORT"; fi
printf '%s {\n\treverse_proxy nuvio-seedbox:7010\n}\n' "$SITE" > "$DIR/Caddyfile"
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q 'Status: active'; then
  ufw allow 80/tcp >/dev/null; ufw allow "$HTTPS_PORT/tcp" >/dev/null; echo "  firewall: opened 80 and $HTTPS_PORT"
fi

echo "== 5/6 Build and start (up to 30 minutes)"
cd "$DIR"
logs() { docker logs --tail 20 "$1" 2>&1 | mask | sed 's/^/    /'; }
timeout 1800 docker compose up -d --build || die "build or start failed (the box is untouched). Run the script again; send this output if it repeats."
ok=0
for i in $(seq 1 60); do
  sleep 2
  if docker exec nuvio-seedbox node -e 'fetch("http://127.0.0.1:7010/health").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || { logs nuvio-seedbox; die "the addon did not start (log above). The box is untouched."; }
echo "  addon: up"

echo "== 6/6 Check"
docker exec nuvio-seedbox node -e '
  const fs = require("fs");
  const t = ((fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "").trim().replace(/^["\x27]|["\x27]$/g, "");
  fetch("http://127.0.0.1:7010/" + t + "/check", { signal: AbortSignal.timeout(150000) }).then((r) => r.json()).then((c) => {
    const s = c.subtitles || {};
    const line = (n, v) => console.log("  " + n.padEnd(12) + (v === true || (v && v.ok) ? "ok" : "PROBLEM " + JSON.stringify(v && v.error ? v.error : v)));
    line("prowlarr", c.prowlarr); line("deluge", c.deluge); line("filebrowser", c.filebrowser);
    line("translator", s.translator); line("sync", s.sync === "on" ? true : s.sync);
    if (s.extraAddon) line("subtito", s.extraAddon.ok === false ? s.extraAddon : true);
    line("write .srt", s.filebrowserCanWrite);
  }).catch((e) => console.log("  check page: " + e.message));' 2>&1 | mask
https=0
for i in $(seq 1 18); do
  if curl -fsS --max-time 15 "$BASE/health" >/dev/null 2>&1; then https=1; break; fi
  sleep 10
done
if [ "$https" = 1 ]; then echo "  https       ok"; else echo "  https       PROBLEM (certificate not ready yet):"; logs nuvio-caddy; fi
TOKEN="$(sed -n 's/^ADDON_TOKEN=//p' "$DIR/seedbox.env" | tr -d "\"' \r")"
LINK="$BASE/$TOKEN/manifest.json"
umask 077; printf '%s\n' "$LINK" > "$LINKF"
echo
echo "Done. The old addon on the box is still running and was not changed."
echo "Link to add in Nuvio (also in $LINKF):"
echo "  $LINK"
echo "After the new one works in Nuvio, remove the old Seedbox addon there."
if [ -f "$KEY" ]; then
  echo "Optional, on the box, to remove this server's read-only key: sed -i '/nuvio-vps-copy/d' ~/.ssh/authorized_keys"
fi
