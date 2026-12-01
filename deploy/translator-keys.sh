#!/usr/bin/env bash
# Run ON the seedbox, in a terminal (it asks for keys; or put them in a file nuvio-keys.txt first, see below):
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/mutlums/strem/<commit>/deploy/translator-keys.sh)"
# Makes the subtitle translator on the seedbox (nuvio-altyazi in ~/apps/nuvio) work like the Render one:
# server keys in altyazi.env, GPT-6 Luna (OpenRouter) first, the short /tr link on. Then runs subs-update.sh
# so the seedbox addon writes Turkish .srt files with it (internal address http://nuvio-altyazi:7000/tr).
#  - Keys go only into ~/apps/nuvio/altyazi.env (mode 600). Only their length is shown.
#    Three ways in, first match wins:
#      a) a file named nuvio-keys.txt anywhere up to 3 folders under your home (e.g. made in Filebrowser),
#         one key per line (sk-or-..., AIza..., and optionally "wyzie=<key>"); it is deleted after reading;
#      b) hidden paste;
#      c) if a hidden paste arrives empty, visible paste: the screen is wiped right after Enter.
#  - altyazi.env is backed up first; if the translator doesn't come up, the backup is put back.
#  - Touches only nuvio-altyazi (recreated, not rebuilt) and then nuvio-seedbox (via subs-update.sh).
set -euo pipefail
SUBS_REF="${SUBS_REF:-07ba9c713e3048f548c7fbc28d290ba74ef2c41f}"
DIR="$HOME/apps/nuvio"
TENV="$DIR/altyazi.env"
TSVC=nuvio-altyazi
SSVC=nuvio-seedbox
export DOCKER_HOST="${DOCKER_HOST:-unix://$HOME/.docker/run/docker.sock}"

die() { echo; echo "STOPPED: $*"; echo "Nothing was changed."; exit 1; }
has() { grep -qE "^$1=.+" "$TENV"; }

[ -f "$TENV" ] || die "~/apps/nuvio/altyazi.env not found."
cd "$DIR"
docker compose config --services | grep -qx "$TSVC" || die "service $TSVC not in compose.yaml."
docker compose config --services | grep -qx "$SSVC" || die "service $SSVC not in compose.yaml."
for c in "$TSVC" "$SSVC"; do
  docker ps --filter "name=^${c}\$" --format '{{.Names}}' | grep -qx "$c" || die "container $c is not running."
done
# The translator copy must know the "Luna first" setting (repo commit 004fca0 or later).
grep -q "OPENROUTER_PRIMARY_MODEL" "$DIR/altyazi-app/src/server.js" \
  || die "the translator on the seedbox is an older version without GPT-6 Luna. It needs updating first."
has ADDON_PASSWORD && die "altyazi.env has ADDON_PASSWORD, which turns the short /tr link off. Remove that line first."

echo "== 1/4 Keys (only their length is shown)"
NEW_OPENROUTER_API_KEY=""; NEW_GEMINI_API_KEY=""; NEW_WYZIE_API_KEY=""
wipe() { printf '\033[2J\033[3J\033[H' >/dev/tty; }
clean() { printf '%s' "$1" | tr -d '[:space:]' | sed -E "s/^[\"']+//; s/[\"']+$//"; }
RE_OR='^sk-or-[A-Za-z0-9_-]{20,}$'
RE_GM='^AIza[A-Za-z0-9_-]{30,}$'
RE_WZ='^[A-Za-z0-9_.-]{8,}$'

KEYFILE="$(find "$HOME" -maxdepth 3 -type f -iname 'nuvio-keys.txt' 2>/dev/null | head -1 || true)"
if [ -n "$KEYFILE" ]; then
  echo "  Reading keys from the file nuvio-keys.txt (it will be deleted afterwards)."
  while IFS= read -r line || [ -n "$line" ]; do
    line="$(clean "$line")"
    case "$line" in
      [Ww][Yy][Zz][Ii][Ee]=*|[Ww][Yy][Zz][Ii][Ee]:*) v="${line#*[=:]}"; [[ "$v" =~ $RE_WZ ]] && NEW_WYZIE_API_KEY="$v" ;;
      *=*) v="${line#*=}"; [[ "$v" =~ $RE_OR ]] && NEW_OPENROUTER_API_KEY="$v"; [[ "$v" =~ $RE_GM ]] && NEW_GEMINI_API_KEY="$v" ;;
      *) [[ "$line" =~ $RE_OR ]] && NEW_OPENROUTER_API_KEY="$line"; [[ "$line" =~ $RE_GM ]] && NEW_GEMINI_API_KEY="$line" ;;
    esac
  done < "$KEYFILE"
  if command -v shred >/dev/null 2>&1; then shred -u "$KEYFILE"; else rm -f "$KEYFILE"; fi
  echo "  File deleted. Found: OpenRouter ${#NEW_OPENROUTER_API_KEY} chars, Gemini ${#NEW_GEMINI_API_KEY} chars, Wyzie ${#NEW_WYZIE_API_KEY} chars."
  [ -n "$NEW_OPENROUTER_API_KEY" ] || has OPENROUTER_API_KEY || die "no OpenRouter key (sk-or-...) in the file."
  [ -n "$NEW_GEMINI_API_KEY" ] || has GEMINI_API_KEY || die "no Gemini key (AIza...) in the file."
else
  [ -r /dev/tty ] || die "no terminal to type the keys into, and no nuvio-keys.txt file."
  echo "   Tap the black terminal area first, then paste. Do not paste into the 'Ask AI' box."
  VISIBLE=0
  # ask VAR "label" regex optional
  ask() {
    local var="$1" label="$2" re="$3" optional="$4" v try
    if has "$var"; then
      echo "  $label: already in altyazi.env. Press Enter to keep it, or paste a new one."
    elif [ "$optional" = 1 ]; then
      echo "  $label (optional): paste it, or press Enter to skip."
    else
      echo "  $label: paste it and press Enter."
    fi
    for try in 1 2 3 4; do
      v=""
      if [ "$VISIBLE" = 1 ]; then
        read -r v </dev/tty || true
        wipe
        echo "  (screen wiped) $label:"
      else
        read -rs v </dev/tty || true; echo
      fi
      v="$(clean "$v")"
      if [ -z "$v" ]; then
        if has "$var" || [ "$optional" = 1 ]; then echo "    kept as it is."; return 0; fi
        if [ "$VISIBLE" = 0 ]; then
          VISIBLE=1
          echo "    0 characters arrived: hidden paste doesn't reach this terminal."
          echo "    Switching to visible paste: you will see the key, and the screen is wiped right after Enter."
          echo "    Don't take a screenshot before pressing Enter. Paste $label now:"
        else
          echo "    0 characters received (try $try). Paste again:"
        fi
        continue
      fi
      if [[ "$v" =~ $re ]]; then
        echo "    OK, ${#v} characters received."
        printf -v "NEW_$var" '%s' "$v"
        return 0
      fi
      echo "    ${#v} characters received, but that isn't a $label (try $try). Paste again:"
    done
    die "no usable $label. Other way: in Filebrowser make a file nuvio-keys.txt with the keys, one per line, and run this again."
  }
  ask OPENROUTER_API_KEY "OpenRouter key (starts with sk-or-)" "$RE_OR" 0
  ask GEMINI_API_KEY "Gemini key (starts with AIza)" "$RE_GM" 0
  ask WYZIE_API_KEY "Wyzie Subs key" "$RE_WZ" 1
fi

echo "== 2/4 Back up and write altyazi.env"
B="$DIR/backups/translator-$(date +%Y%m%d%H%M%S)"
mkdir -p "$B"; chmod 700 "$DIR/backups" "$B"
cp -p "$TENV" "$B/altyazi.env"
echo "  backup: $B"
restore() {
  echo "  Restoring altyazi.env from the backup..."
  cp -p "$B/altyazi.env" "$TENV"
  docker compose up -d --no-deps --force-recreate "$TSVC" >/dev/null 2>&1 || true
  echo "  Translator is back on its old settings."
}
umask 077
tmp="$TENV.new"
cp -p "$TENV" "$tmp"
setline() { # name value: replace or add one line, value never printed
  sed -i "/^$1=/d" "$tmp"
  printf '%s=%s\n' "$1" "$2" >> "$tmp"
}
[ -n "$NEW_OPENROUTER_API_KEY" ] && setline OPENROUTER_API_KEY "$NEW_OPENROUTER_API_KEY"
[ -n "$NEW_GEMINI_API_KEY" ] && setline GEMINI_API_KEY "$NEW_GEMINI_API_KEY"
[ -n "$NEW_WYZIE_API_KEY" ] && setline WYZIE_API_KEY "$NEW_WYZIE_API_KEY"
setline OPENROUTER_PRIMARY_MODEL "openai/gpt-6-luna"
chmod 600 "$tmp"; mv "$tmp" "$TENV"
unset NEW_OPENROUTER_API_KEY NEW_GEMINI_API_KEY NEW_WYZIE_API_KEY
echo "  altyazi.env now has: $(grep -oE '^[A-Z_]+=' "$TENV" | tr -d '=' | tr '\n' ' ')"

echo "== 3/4 Restart the translator and check it"
docker compose up -d --no-deps --force-recreate "$TSVC" || { restore; echo "STOPPED: restart failed."; exit 1; }
ok=0
for i in $(seq 1 15); do
  sleep 2
  if docker exec "$SSVC" node -e 'fetch("http://nuvio-altyazi:7000/tr/manifest.json").then(async r=>{const m=r.ok?await r.json():{};process.exit(r.ok&&/\(/.test(m.name||"")?0:1)}).catch(()=>process.exit(1))' 2>/dev/null; then ok=1; break; fi
done
logs="$(docker logs "$TSVC" 2>&1 | grep -E 'OpenRouter first choice|Second subtitle source|OpenRouter fallback|listening' | tail -4)"
echo "$logs" | sed 's/^/  /'
if [ "$ok" != 1 ]; then restore; echo "STOPPED: the short /tr link did not answer."; exit 1; fi
if ! echo "$logs" | grep -q "OpenRouter first choice: openai/gpt-6-luna"; then
  restore; echo "STOPPED: the translator did not start with GPT-6 Luna first."; exit 1
fi
# One tiny test sentence through the Gemini key (the fallback). Prints the Turkish sample or the error, no key.
docker exec "$SSVC" node -e '
  fetch("http://nuvio-altyazi:7000/api/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })
    .then((r) => r.json()).then((j) => console.log("  Gemini key test: " + (j.ok ? "ok (" + j.sample + ")" : "FAILED: " + j.error)))
    .catch((e) => console.log("  Gemini key test: " + e.message));' || true
echo "  Translator ready: GPT-6 Luna first, short link /tr on."

echo "== 4/4 Seedbox addon: Turkish .srt files with this translator"
echo "  (The translator part above is done. If this part stops, only the addon stays as it was.)"
TRANSLATOR_LINK="http://nuvio-altyazi:7000/tr/manifest.json" \
  bash -c "$(curl -fsSL "https://raw.githubusercontent.com/mutlums/strem/$SUBS_REF/deploy/subs-update.sh")"
