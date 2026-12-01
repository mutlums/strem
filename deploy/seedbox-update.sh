#!/usr/bin/env bash
# Update the subtitle translator on the seedbox (nuvio-altyazi in ~/apps/nuvio) and close it to the outside.
# Runs without questions, so an agent or a cron-less shell can run it:
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/seedbox-update.sh)"
#  1. Updates ~/apps/nuvio/altyazi-app (package.json, Dockerfile, src/) to the pinned commit. Every local file
#     must be a known version from this repo; any local edit stops the script with a diff, nothing changed.
#  2. Removes a placeholder GEMINI_API_KEY (one that isn't a Google key, "AIza...") from altyazi.env:
#     the translator now runs on the OpenRouter key alone (GPT-6 Luna first, then free OpenRouter models).
#  3. Adds EXTERNAL_PASSWORD (random) to altyazi.env: requests through Traefik need it, the seedbox addon
#     (http://nuvio-altyazi:7000/tr, same Docker network) does not. Nothing else changes for the addon.
#  4. Rebuilds nuvio-altyazi only, checks it from inside nuvio-seedbox and from the public address,
#     and puts everything back if a check fails. Prints no keys or passwords, only lengths.
set -euo pipefail
REF="${REF:-72252577a2449be2982b04fd45003a2e7a73ab52}"
RAW="https://raw.githubusercontent.com/mutlums/strem/$REF"
DIR="$HOME/apps/nuvio"
APP="$DIR/altyazi-app"
TENV="$DIR/altyazi.env"
TSVC=nuvio-altyazi
SSVC=nuvio-seedbox
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"

die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
val() { { grep -E "^$1=" "$TENV" || true; } | tail -1 | cut -d= -f2- | tr -d '[:space:]' | sed -E "s/^[\"']+//; s/[\"']+$//"; }

# path sha256 of the version at $REF
NEW="
package.json 83aae0f50a2d42dbfcab245a24b706c27207518be5dd05a076791e3e8709c9c2
Dockerfile 32bfc02da324b7aeea1e8a42575d6116615894a749e7eaeff67c0494d2ad35b1
src/cache.js aeb44e4ba7eeb021f1cfb9188c4275d2699bc3f096c1b2afdc33bcbd5facb5f8
src/config.js a28628e896d977becf6f520a7b662774cfac2da8976f03aeeed17977a1422e8e
src/configure.js 645335a6676135eb11d2ff89d2d3c5860ebd1dbfdb705832a1af744bebf9ecad
src/languages.js 1c1f8bbf81ca95a0f805537dba2377d2034d0e813348aa26a7abeaac214c063e
src/match.js 8c84cfcbb2f1eea6632f91dfbe1df3b026af42a4a8d7272b14227e02ce4456b0
src/server.js 11f7e88abec14b3d4e7cb63fa07b5a2faeff9e42c5beb98e511000b918d8a6ea
src/srt.js 927d284b0b029e25255cb64aa60b0bfbbda1877937a48cbe2194d374b359daf1
src/styles.js e216cb22234b8ea257ad3ebf18d71670ca9423e6357a9ed67506d9b56b3e9ed9
src/translator.js b04c2df65cbf2efe7b5e77849237a32e8d353ab601d832521ea723c9b97f493d
src/wyzie.js 5719025a928c6677887a0deb858b877a990e7259ae5bc8d9a6555c1a0fcb19d2
"
# every version of each file in this repo's history (a local file must match one of them)
KNOWN="
package.json 83aae0f50a2d42dbfcab245a24b706c27207518be5dd05a076791e3e8709c9c2
Dockerfile 32bfc02da324b7aeea1e8a42575d6116615894a749e7eaeff67c0494d2ad35b1
src/cache.js aeb44e4ba7eeb021f1cfb9188c4275d2699bc3f096c1b2afdc33bcbd5facb5f8
src/config.js a28628e896d977becf6f520a7b662774cfac2da8976f03aeeed17977a1422e8e
src/config.js ae45a92eb6f061a1986d35d743d08d96735be0a67c16a13eec381f1ed926954e
src/config.js c4d51e176c9f52c609df14b91abf2e963b4e6b3f16c1c3145f17f949977b3d57
src/configure.js 39dc16b11fe236ee1f2a1c60cad749467184d24d63eba524dfeebb01045343b2
src/configure.js 4defe9e5444955be2bec5766450d3c46c5a96beba674e957628255019a18fa17
src/configure.js 645335a6676135eb11d2ff89d2d3c5860ebd1dbfdb705832a1af744bebf9ecad
src/configure.js cd0247238e8751e7906794369c1233106d0c7bc9477db4e2a714026e546510a1
src/languages.js 1c1f8bbf81ca95a0f805537dba2377d2034d0e813348aa26a7abeaac214c063e
src/match.js 8c84cfcbb2f1eea6632f91dfbe1df3b026af42a4a8d7272b14227e02ce4456b0
src/server.js 0484333eadf1867d40a62b46ca33e084b7de5cc5787e96e86b05ef201c3a3680
src/server.js 0785b750cd4ae4bb7b6ab4c4bb14284b73eb04fcf4b1639fd668976cb6f730e0
src/server.js 0a01691d28f17d4b3f079a7400865923b2f45c75c6faff299e9ad460aca271e2
src/server.js 0c3b562cc2e6ed61cc7126fcd055ffaed18b897b475092e01f865af8029a15ca
src/server.js 11477e57b06f569a7e803277229e668f5b78c4476b58b50380e53773b2198072
src/server.js 11f7e88abec14b3d4e7cb63fa07b5a2faeff9e42c5beb98e511000b918d8a6ea
src/server.js 17ced177d38aad1f193c89f4cb77e06962a3de50a45aa7dce4b934b9f3e9c03e
src/server.js 22dfdbf497b410a94d41077c15b2d1b15c4967141de379f11496f7389c1a49c2
src/server.js 511b1aa621f25068a97efa52e0756cb4d3b7df8cb6c999472260bd3ece329fb4
src/server.js 67ca04c31dcc888701c9fb68217c907791c3c44c6609b6b4faf4daf836cffab9
src/server.js 71dc83081843f648023e570e76caee00912f4f9deee664346da07aab194acc37
src/server.js 738eff9770143d7b77cc938b32689f452df5b56852286009de98bda0b0bdb5f0
src/server.js 8b63d6b49b86f5ec6525eb8824765f8d2492b9d2972875b3ecea62d93ff11af4
src/server.js 9fd270a79d7c2797d34390a47d3d97bce60ea8b4aab5f903b150d4f9aa8bc4d9
src/server.js b11432fd6ffb45a6d8ef60c418bab04d500bc79abb6cb12a8e5199c400eb9cb7
src/server.js bcc67ea2ecb4359af15cf460a328c5ee5ea903f6223079319e9e7615a40148e7
src/server.js be495881bdb716259d347b6328dcd083490ae9b26e99a017716bf60b645ba320
src/server.js cb347d45c8e41760d6f35bc6e008d975e3ab086c9dc89323d7fb101e7d298043
src/server.js d42b78c0d40299e4ff7a77e80d87a4b55d5d40f84ddcb02dd8a608f410a59cd1
src/server.js ed521cca1e9221dc6cfcd3ead56b4150b47dd26508e04664a22df0ce2c44c875
src/server.js f40c2d849ba1bc97e948f68e5c61b49fad4b70b74fb5c71e78f66726bf78b9b9
src/server.js fb7a1431d1d5ae6a57c6e04855d23756df8c8910d21d93d45bd148825ea19d21
src/srt.js 927d284b0b029e25255cb64aa60b0bfbbda1877937a48cbe2194d374b359daf1
src/styles.js e216cb22234b8ea257ad3ebf18d71670ca9423e6357a9ed67506d9b56b3e9ed9
src/translator.js 14999ecd0f2dd36d43ea298086909f4a9e7aa2f5e2da3bc9f2138c1e1912d44d
src/translator.js 5c756aadb97bb390f310c2f03e439c45728da90d363f632abfd70a2c1e1e8def
src/translator.js 7f72a98fe384156ba29da9298f549d597e72560059595d1e9673c68ff002dc8f
src/translator.js 8d86d4d26606484bef6e82a1d2d38f5139400da3404c00e7abc58f5b2bfe1f5f
src/translator.js b04c2df65cbf2efe7b5e77849237a32e8d353ab601d832521ea723c9b97f493d
src/translator.js b31f7f404e0584f88c7c6a1cdc658d3d93ba5d9770cd63b701ab3c965a2a8117
src/translator.js b37af8450a77b4d002cc895ddf4e60bd8d82a4a351db322360e1c3f9c38140f3
src/translator.js e7d09e03d93513c696db68e7d7a19cdd3a9555a99ec4bb09f5bd35b29aceb650
src/translator.js fd9ede0b3cc3b647795cd720d0e0881d2f9916542684699f6164b81bf73c4cf3
src/wyzie.js 5719025a928c6677887a0deb858b877a990e7259ae5bc8d9a6555c1a0fcb19d2
src/wyzie.js e4fcb2250a31a0f9a2b89ea79b8f1732b2e482bfc1fc9790e3ada687c46299d2
"

echo "== 1/5 Checks"
[ -d "$APP/src" ] || die "~/apps/nuvio/altyazi-app/src not found."
[ -f "$TENV" ] || die "~/apps/nuvio/altyazi.env not found."
cd "$DIR"
docker compose config --services | grep -qx "$TSVC" || die "service $TSVC not in compose.yaml."
docker compose config --services | grep -qx "$SSVC" || die "service $SSVC not in compose.yaml."
for c in "$TSVC" "$SSVC"; do
  docker ps --filter "name=^${c}\$" --format '{{.Names}}' | grep -qx "$c" || die "container $c is not running."
done
[ -n "$(val ADDON_PASSWORD)" ] && die "altyazi.env has ADDON_PASSWORD (locks the seedbox addon out too). Remove that line first."
[ -n "$(val OPENROUTER_API_KEY)" ] || die "altyazi.env has no OPENROUTER_API_KEY."
PRIMARY="$(val OPENROUTER_PRIMARY_MODEL)"; PRIMARY="${PRIMARY:-openai/gpt-6-luna}"
[ "$PRIMARY" = off ] && die "OPENROUTER_PRIMARY_MODEL=off: without a first-choice model and a Gemini key the translator can't run."
GKEY="$(val GEMINI_API_KEY)"
if [ -n "$GKEY" ] && [[ ! "$GKEY" =~ ^AIza ]]; then DROP_GEMINI=1; echo "  GEMINI_API_KEY is a placeholder (${#GKEY} chars, not a Google key): will be removed."
elif [ -n "$GKEY" ]; then DROP_GEMINI=0; echo "  GEMINI_API_KEY looks like a real Google key (${#GKEY} chars): kept."
else DROP_GEMINI=0; echo "  No GEMINI_API_KEY: OpenRouter only."; fi
unset GKEY

T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FILES="$(echo "$NEW" | awk 'NF==2{print $1}')"
for f in $FILES; do
  mkdir -p "$T/new/$(dirname "$f")"
  curl -fsSL "$RAW/$f" -o "$T/new/$f" || die "could not download $f."
  want="$(echo "$NEW" | awk -v f="$f" '$1==f{print $2}')"
  [ "$(sha256sum < "$T/new/$f" | cut -c1-64)" = "$want" ] || die "downloaded $f does not match the pinned version."
done
changed=0; bad=0
for f in $FILES; do
  if [ ! -f "$APP/$f" ]; then echo "  $f: new file"; changed=1; continue; fi
  h="$(sha256sum < "$APP/$f" | cut -c1-64)"
  if [ "$h" = "$(echo "$NEW" | awk -v f="$f" '$1==f{print $2}')" ]; then continue; fi
  if echo "$KNOWN" | grep -qx "$f $h"; then echo "  $f: older version, will be updated"; changed=1; continue; fi
  echo "  $f: LOCAL EDIT, differs from every version in the repo:"
  diff -u "$T/new/$f" "$APP/$f" | head -60 | sed 's/^/    /' || true
  bad=1
done
[ "$bad" = 0 ] || die "local edits in altyazi-app (diff above: '-' is the repo version, '+' is the seedbox copy)."
for f in "$APP"/src/*; do
  b="src/$(basename "$f")"
  echo "$FILES" | grep -qx "$b" || echo "  note: extra file $b on the seedbox (left as it is)."
done
[ "$changed" = 1 ] && echo "  code: will update to ${REF:0:7}." || echo "  code: already at ${REF:0:7}."

# Public address(es) of the translator, from its Traefik labels.
HOSTS="$(docker inspect "$TSVC" --format '{{range $k, $v := .Config.Labels}}{{$v}}{{"\n"}}{{end}}' 2>/dev/null \
  | grep -oE 'Host\(`[^`]+`' | sed -E 's/Host\(`//; s/`$//' | sort -u || true)"
[ -n "${PUBLIC_HOST:-}" ] && HOSTS="$PUBLIC_HOST"
pub_tr() { local c; c="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "https://$1/tr/manifest.json" || true)"; echo "${c:-000}"; }
if [ -n "$HOSTS" ]; then
  for h in $HOSTS; do echo "  public address: https://$h  (/tr now answers HTTP $(pub_tr "$h"))"; done
else
  echo "  public address: none found in the Traefik labels (set PUBLIC_HOST=<host> to check one)."
fi

# Who used the translator lately (user agents only). "node" is the seedbox addon.
echo "  recent callers (user agent: requests):"
UAS="$(docker logs --since 168h "$TSVC" 2>&1 | grep -E '^req ' | grep -oE 'ua="[^"]*"' | sed -E 's/^ua="//; s/"$//' | sort | uniq -c | sort -rn | head -8 || true)"
if [ -n "$UAS" ]; then echo "$UAS" | sed 's/^/    /'; else echo "    (no requests in the log)"; fi
APPS="$(echo "$UAS" | awk '{ $1=""; sub(/^ /,""); print }' | grep -viE '^(node|curl|wget|python|undici|-|go-http|axios)' || true)"

echo "== 2/5 Backup"
B="$DIR/backups/translator-update-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -a "$APP/package.json" "$APP/Dockerfile" "$APP/src" "$B/"
cp -p "$TENV" "$B/altyazi.env"
echo "  backup: $B"
restore() {
  echo "  Putting the backup back..."
  rm -rf "$APP/src"; cp -a "$B/src" "$APP/src"
  cp -a "$B/package.json" "$B/Dockerfile" "$APP/"
  cp -p "$B/altyazi.env" "$TENV"
  docker compose up -d --build --no-deps --force-recreate "$TSVC" >/dev/null 2>&1 || true
  echo "  The translator is back as it was (code and altyazi.env)."
}

echo "== 3/5 Write code and altyazi.env"
for f in $FILES; do mkdir -p "$APP/$(dirname "$f")"; cp "$T/new/$f" "$APP/$f"; done
umask 077
tmp="$TENV.new"; cp -p "$TENV" "$tmp"
[ "$DROP_GEMINI" = 1 ] && sed -i '/^GEMINI_API_KEY=/d' "$tmp"
grep -q '^OPENROUTER_PRIMARY_MODEL=' "$tmp" || printf 'OPENROUTER_PRIMARY_MODEL=%s\n' "$PRIMARY" >> "$tmp"
if [ -z "$(val EXTERNAL_PASSWORD)" ]; then
  sed -i '/^EXTERNAL_PASSWORD=/d' "$tmp"
  printf 'EXTERNAL_PASSWORD=%s\n' "$(head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)" >> "$tmp"
  echo "  EXTERNAL_PASSWORD added (24 chars)."
else
  echo "  EXTERNAL_PASSWORD already set, kept."
fi
chmod 600 "$tmp"; mv "$tmp" "$TENV"
echo "  altyazi.env now has: $(grep -oE '^[A-Z_]+=' "$TENV" | tr -d '=' | tr '\n' ' ')"

echo "== 4/5 Rebuild nuvio-altyazi and check"
docker compose up -d --build --no-deps --force-recreate "$TSVC" || { restore; echo "STOPPED: rebuild failed."; exit 1; }
fail() { docker logs --tail 15 "$TSVC" 2>&1 | sed -E 's#/[A-Za-z0-9_-]{20,}#/<hidden>#g; s/^/    /'; restore; echo "STOPPED: $*"; exit 1; }
ok=0
for i in $(seq 1 20); do
  sleep 3
  if docker exec "$SSVC" node -e 'fetch("http://nuvio-altyazi:7000/tr/manifest.json").then(async r=>{const m=r.ok?await r.json():{};process.exit(r.ok&&!m.behaviorHints.configurationRequired?0:1)}).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
[ "$ok" = 1 ] || fail "the seedbox addon's address http://nuvio-altyazi:7000/tr did not answer."
echo "  internal /tr (seedbox addon's address): ok"
logs="$(docker logs "$TSVC" 2>&1 | grep -E 'OpenRouter first choice|Password for proxied|Gemini server key|Second subtitle source|OpenRouter fallback' | tail -5)"
echo "$logs" | sed 's/^/  log: /'
echo "$logs" | grep -q "OpenRouter first choice: $PRIMARY" || fail "the translator did not start with $PRIMARY first."
echo "$logs" | grep -q "Password for proxied requests: on" || fail "the outside password is not on."
for h in $HOSTS; do
  code=0
  for i in 1 2 3 4 5; do code="$(pub_tr "$h")"; [ "$code" != 200 ] && break; sleep 3; done
  [ "$code" = 200 ] && fail "https://$h/tr still answers from outside without a password."
  echo "  public https://$h/tr: refused (HTTP $code)"
  mf="$(curl -s --max-time 20 "https://$h/manifest.json" || true)"
  echo "$mf" | grep -q '"configurationRequired":true' && echo "  public https://$h/manifest.json: asks for setup (password)" \
    || echo "  public https://$h/manifest.json: unexpected answer (not fatal)"
done
# One tiny test sentence through the internal address (uses the first-choice model; a fraction of a cent).
docker exec "$SSVC" node -e '
  fetch("http://nuvio-altyazi:7000/api/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    .then((r) => r.json()).then((j) => console.log("  translation test: " + (j.ok ? "ok (" + j.sample + ")" : "FAILED: " + j.error)))
    .catch((e) => console.log("  translation test: " + e.message));' || true
# The seedbox addon's own view of the translator (no secrets).
docker exec "$SSVC" node -e '
  const fs = require("fs");
  const t = (fs.readFileSync("/config/seedbox.env", "utf8").match(/^ADDON_TOKEN=(.*)$/m) || [])[1] || "";
  fetch("http://127.0.0.1:7010/" + t.trim().replace(/^["\x27]|["\x27]$/g, "") + "/check")
    .then((r) => r.json()).then((c) => console.log("  seedbox addon check: " + JSON.stringify(c.subtitles)))
    .catch((e) => console.log("  seedbox addon check: " + e.message));' || true

echo "== 5/5 Done"
echo "  Translator: code ${REF:0:7}, $PRIMARY first, $( [ "$DROP_GEMINI" = 1 ] && echo 'placeholder Gemini key removed' || echo 'Gemini key unchanged'), closed to the outside."
echo "  Backup: $B (to undo: copy src/, package.json, Dockerfile back into altyazi-app and altyazi.env back, then rebuild nuvio-altyazi)."
if [ -n "$HOSTS" ]; then
  echo "  Nuvio: if Nuvio uses this translator's public address (not the Render one), that install stops working. To fix it:"
  for h in $HOSTS; do echo "    open https://$h/configure, type the password into 'Sunucu şifresi', install the link it gives in Nuvio, remove the old one."; done
  echo "    The password is on the seedbox only; see it yourself with: grep '^EXTERNAL_PASSWORD=' ~/apps/nuvio/altyazi.env"
  echo "    (don't paste it into any chat). If Nuvio uses the Render link, nothing to do."
  if [ -n "$APPS" ]; then
    echo "  Heads-up: apps other than the seedbox addon called the translator this week: $(echo "$APPS" | tr '\n' ';' | cut -c1-200)"
  fi
fi
exit 0
