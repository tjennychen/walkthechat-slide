#!/usr/bin/env bash
# walkthechat-slide shot.sh -- render one bare <section> fragment standalone and screenshot it.
# Usage: bash shot.sh NN   (NN may carry a letter suffix, e.g. 08b)
# Reads  work/fragments/sNN.html, renders via the shell (_shell_head + fragment + _shell_foot)
# into a temp written INSIDE $WTC_SLIDE_HOME so its relative style.css + fonts/fonts.css resolve,
# then Chrome --screenshot -> work/shots/sNN.png at 1920x1080.
set -euo pipefail

NN="${1:-}"
if [ -z "$NN" ]; then
  echo "shot.sh: missing NN argument (usage: bash shot.sh NN)" >&2
  exit 2
fi

# --- resolve HOME: dir of this script (resolve symlinks) ---
SOURCE="${BASH_SOURCE[0]}"
while [ -h "$SOURCE" ]; do
  DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
  SOURCE="$(readlink "$SOURCE")"
  [[ "$SOURCE" != /* ]] && SOURCE="$DIR/$SOURCE"
done
SCRIPT_DIR="$(cd -P "$(dirname "$SOURCE")" >/dev/null 2>&1 && pwd)"
HOME_DIR="${WTC_SLIDE_HOME:-$SCRIPT_DIR}"
WORK="${WTC_SLIDE_WORK:-$PWD/work}"

# --- probe Chrome per the env contract ---
probe_chrome() {
  local c
  for c in "${WTC_SLIDE_CHROME:-}" "${CHROME:-}" \
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    "/Applications/Chromium.app/Contents/MacOS/Chromium" \
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
    "google-chrome" "google-chrome-stable" "chromium" "chromium-browser" \
    "/usr/bin/google-chrome" "/usr/bin/chromium" "/usr/bin/chromium-browser" \
    "microsoft-edge"; do
    [ -z "$c" ] && continue
    if [ -x "$c" ]; then echo "$c"; return 0; fi
    if command -v "$c" >/dev/null 2>&1; then command -v "$c"; return 0; fi
  done
  return 1
}
CHROME_BIN="$(probe_chrome)" || { echo "shot.sh: no Chrome/Chromium/Edge found (set WTC_SLIDE_CHROME)" >&2; exit 3; }

FRAG="$WORK/fragments/s${NN}.html"
if [ ! -f "$FRAG" ]; then
  echo "shot.sh: fragment not found: $FRAG" >&2
  exit 4
fi

HEAD="$HOME_DIR/_shell_head.html"
FOOT="$HOME_DIR/_shell_foot.html"
for f in "$HEAD" "$FOOT"; do
  [ -f "$f" ] || { echo "shot.sh: shell file missing: $f" >&2; exit 5; }
done

mkdir -p "$WORK/shots"
OUT="$WORK/shots/s${NN}.png"

# --- build a uniquely named temp INSIDE HOME so relative assets resolve ---
TMP="$HOME_DIR/.shot_s${NN}_$$_${RANDOM}.html"
cleanup() { rm -f "$TMP"; }
trap cleanup EXIT
cat "$HEAD" "$FRAG" "$FOOT" > "$TMP"

"$CHROME_BIN" \
  --headless=new \
  --disable-gpu \
  --hide-scrollbars \
  --force-device-scale-factor=1 \
  --virtual-time-budget=3500 \
  --run-all-compositor-stages-before-draw \
  --screenshot="$OUT" \
  --window-size=1920,1080 \
  "$TMP" >/dev/null 2>&1 || true

if [ ! -f "$OUT" ]; then
  echo "shot.sh: Chrome did not produce $OUT" >&2
  exit 6
fi

echo "shot -> shots/s${NN}.png"
