#!/usr/bin/env bash
# Screenshots of every iOS screen and state, and a recorded demo, from fixtures (no network).
#
#   scripts/ios-shots.sh                 build, then shots on two sizes, light and dark, + video
#   scripts/ios-shots.sh --no-video      shots only
#   scripts/ios-shots.sh --video-only    the demo video only
#   scripts/ios-shots.sh --no-build      reuse the last build
#   scripts/ios-shots.sh --only today,meeting --looks light --devices iphone16
#   scripts/ios-shots.sh --devices iphone16,se,max     add an iPhone 16 Pro Max
#
# Output: scratch/ioshots/<device>-<light|dark>-<state>.png and scratch/ioshots/demo.mp4
# (scratch/ is gitignored). Uses its own simulators ("InLoop iOS 16", "InLoop iOS SE"), created
# on first run, so it never fights another session's simulator. Every simctl call has a timeout:
# a stray system dialog once blocked a run. It never uses `simctl openurl` (that raised an
# "Open in…" dialog); launch environment variables drive the app instead (ios/Sources/InLoopiOS/Launch.swift).
#
# Env: INLOOP_IOS_DERIVED (DerivedData folder, default scratch/ios-derived),
#      INLOOP_IOS_OUT (output folder, default scratch/ioshots),
#      INLOOP_IOS_SIMS (the simulators' name prefix, default "InLoop iOS"; give each session
#      running this at the same time its own).
# States ending in -land are taken in landscape (the meeting turns; the PNG is turned upright).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DERIVED="${INLOOP_IOS_DERIVED:-$ROOT/scratch/ios-derived}"
OUT="${INLOOP_IOS_OUT:-$ROOT/scratch/ioshots}"
SIMS="${INLOOP_IOS_SIMS:-InLoop iOS}"
BUNDLE=com.intheloop.ios
BUILD=1 SHOTS=1 VIDEO=1 ONLY="" LOOKS="light dark" DEVICES="iphone16 se"
while [ $# -gt 0 ]; do
  case "$1" in
    --no-video) VIDEO=0 ;;
    --video-only) SHOTS=0 ;;
    --no-build) BUILD=0 ;;
    --only) ONLY="$2"; shift ;;
    --looks) LOOKS="${2//,/ }"; shift ;;
    --devices) DEVICES="${2//,/ }"; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

log() { printf '\033[2m[ios-shots]\033[0m %s\n' "$*"; }

# Runs a command, killing it after N seconds. macOS has no `timeout`.
with_timeout() {
  local secs=$1; shift
  "$@" &
  local pid=$!
  ( sleep "$secs"; kill -TERM "$pid" 2>/dev/null ) &
  local watchdog=$!
  local status=0
  wait "$pid" || status=$?
  kill "$watchdog" 2>/dev/null || true
  wait "$watchdog" 2>/dev/null || true
  return $status
}

runtime() {
  xcrun simctl list runtimes -j | python3 -c '
import json,sys
rs=[r for r in json.load(sys.stdin)["runtimes"] if r["platform"]=="iOS" and r["isAvailable"]]
print(sorted(rs,key=lambda r:[int(x) for x in r["version"].split(".")])[-1]["identifier"])'
}

# The device with this name, created if missing.
device() {
  local name=$1 type=$2 id
  id=$(xcrun simctl list devices available -j | python3 -c '
import json,sys
name=sys.argv[1]
for rt,ds in json.load(sys.stdin)["devices"].items():
  for d in ds:
    if d["name"]==name: print(d["udid"]); sys.exit()' "$name")
  if [ -z "$id" ]; then
    id=$(xcrun simctl create "$name" "$type" "$(runtime)")
    log "created $name ($id)" >&2
  fi
  echo "$id"
}

boot() {
  local id=$1
  if ! xcrun simctl list devices | grep "$id" | grep -q Booted; then
    xcrun simctl boot "$id" 2>/dev/null || true
    # bootstatus can wait on background setup long after the phone is usable: bounded, not fatal.
    with_timeout 180 xcrun simctl bootstatus "$id" -b >/dev/null 2>&1 || log "  (still settling; going on)"
  fi
  # A new simulator spends its first hours analysing its sample photos at 100%+ CPU, which
  # made each launch take a minute. It isn't needed for screenshots.
  xcrun simctl spawn "$id" launchctl disable user/501/com.apple.mediaanalysisd >/dev/null 2>&1 || true
  xcrun simctl spawn "$id" launchctl stop com.apple.mediaanalysisd >/dev/null 2>&1 || true
  xcrun simctl status_bar "$id" override --time "2026-10-30T10:00:00.000-07:00" --dataNetwork wifi --wifiMode active --wifiBars 3 \
    --cellularMode active --cellularBars 4 --operatorName "" --batteryState charged --batteryLevel 100 >/dev/null 2>&1 || log "  (status bar override refused)"
}

# Launches the app with INLOOP_* settings ("KEY=value" pairs), fresh each time.
launch() {
  local id=$1; shift
  with_timeout 20 xcrun simctl terminate "$id" "$BUNDLE" >/dev/null 2>&1 || true
  local data
  data=$(xcrun simctl get_app_container "$id" "$BUNDLE" data 2>/dev/null || true)
  [ -n "$data" ] && rm -f "$data/Library/Caches/inloop-ready" "$data/Library/Caches/inloop-go"
  (
    export SIMCTL_CHILD_INLOOP_FIXTURES=1
    for kv in "$@"; do export "SIMCTL_CHILD_$kv"; done
    with_timeout 120 xcrun simctl launch "$id" "$BUNDLE" >/dev/null ||
      { sleep 2; with_timeout 120 xcrun simctl launch "$id" "$BUNDLE" >/dev/null; } ||
      echo "[ios-shots]   launch failed" >&2
  )
  # The app writes this once its screen has settled (AppModel.markReady); a busy Mac can take
  # many seconds to draw a first frame, so a fixed sleep isn't enough.
  data=$(xcrun simctl get_app_container "$id" "$BUNDLE" data 2>/dev/null || true)
  local waited=0
  while [ -n "$data" ] && [ ! -f "$data/Library/Caches/inloop-ready" ] && [ $waited -lt 90 ]; do
    sleep 1; waited=$((waited + 1))
  done
}

shot() {
  local id=$1 file=$2
  if with_timeout 30 xcrun simctl io "$id" screenshot "$file" >/dev/null 2>&1; then
    log "  $(basename "$file")"
  else
    log "  $(basename "$file") FAILED"
  fi
}

# The states: name, seconds to settle, then INLOOP_* settings.
STATES=(
  "today|2|INLOOP_SHOW=today"
  "today-more|2|INLOOP_SHOW=today INLOOP_SCROLL=bottom"
  "today-asleep|2|INLOOP_SHOW=today INLOOP_MAC=asleep"
  "today-live|2|INLOOP_SHOW=live"
  "loop|4|INLOOP_SHOW=loop:crumb INLOOP_NOTE=Make_the_preorder_button_green."
  "loop-more|2|INLOOP_SHOW=loop:crumb INLOOP_SCROLL=bottom"
  "loop-asleep|2|INLOOP_SHOW=loop:crumb INLOOP_MAC=asleep"
  "loop-building|2|INLOOP_SHOW=loop:party"
  "meeting|3|INLOOP_SHOW=meeting"
  "meeting-before|3|INLOOP_SHOW=meeting-before"
  "meeting-voice|3|INLOOP_SHOW=meeting-voice"
  "meeting-point|4|INLOOP_SHOW=meeting-point"
  "meeting-chat|3|INLOOP_SHOW=meeting-chat"
  "meeting-cut|12|INLOOP_SHOW=meeting-cut"
  "meeting-cut-chat|14|INLOOP_SHOW=meeting-cut-chat"
  "meeting-long|10|INLOOP_SHOW=meeting-long"
  "today-pill|3|INLOOP_SHOW=meeting-pill"
  "meeting-land|10|INLOOP_SHOW=meeting INLOOP_ORIENT=landscape"
  "meeting-before-land|10|INLOOP_SHOW=meeting-before INLOOP_ORIENT=landscape"
  "decision|3|INLOOP_SHOW=decision"
  "after|2|INLOOP_SHOW=after"
  "pair|2|INLOOP_SHOW=pair"
  "pair-scan|5|INLOOP_SHOW=scan"
  "approve|4|INLOOP_SHOW=approve INLOOP_CONNECT=on"
  "settings|4|INLOOP_SHOW=settings INLOOP_CONNECT=on"
  "today-away|2|INLOOP_SHOW=today INLOOP_CONNECT=away"
  "today-asleep-connect|2|INLOOP_SHOW=today INLOOP_CONNECT=asleep"
)

wanted() { [ -z "$ONLY" ] || [[ ",$ONLY," == *",$1,"* ]]; }

mkdir -p "$OUT"
if [ "$BUILD" = 1 ]; then
  log "building (signing off) into $DERIVED"
  (cd "$ROOT/ios" && command -v xcodegen >/dev/null && xcodegen generate --quiet || true)
  xcodebuild -project "$ROOT/ios/InLoopiOS.xcodeproj" -scheme InLoopiOS \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath "$DERIVED" -configuration Release \
    CODE_SIGNING_ALLOWED=NO -quiet build
fi
APP=$(find "$DERIVED/Build/Products" -maxdepth 2 -name "In the Loop.app" -path "*Release-iphonesimulator*" | head -1)
[ -d "$APP" ] || { echo "no build at $DERIVED; run without --no-build" >&2; exit 1; }

PHONE=$(device "$SIMS 16" com.apple.CoreSimulator.SimDeviceType.iPhone-16)
SMALL=$(device "$SIMS SE" com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation)
# The big screen only when asked for (--devices max): most runs don't need a third simulator.
MAX=""
[[ " $DEVICES " == *" max "* ]] && MAX=$(device "$SIMS Max" com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro-Max)

if [ "$SHOTS" = 1 ]; then
  for pair in "iphone16:$PHONE" "se:$SMALL" "max:$MAX"; do
    label=${pair%%:*} id=${pair#*:}
    [[ " $DEVICES " == *" $label "* ]] || continue
    log "$label: booting"
    boot "$id"
    with_timeout 240 xcrun simctl install "$id" "$APP" || { log "  install timed out; skipping $label"; continue; }
    xcrun simctl ui "$id" content_size large
    for look in $LOOKS; do
      xcrun simctl ui "$id" appearance "$look"
      for s in "${STATES[@]}"; do
        IFS='|' read -r name wait settings <<<"$s"
        wanted "$name" || continue
        # Underscores stand for spaces in a setting's value.
        kvs=()
        for kv in $settings; do
          v=${kv#*=}
          kvs+=("${kv%%=*}=${v//_/ }")
        done
        launch "$id" "${kvs[@]}"
        sleep "$wait"
        shot "$id" "$OUT/$label-$look-$name.png"
        # The simulator saves a turned app sideways: stand it up.
        [[ "$name" == *-land ]] && sips -r 270 "$OUT/$label-$look-$name.png" >/dev/null 2>&1
      done
    done
    # Big text: Today and the meeting at the largest standard size.
    if [ "$label" = iphone16 ] && { wanted today || wanted meeting; }; then
      xcrun simctl ui "$id" appearance light
      xcrun simctl ui "$id" content_size extra-extra-extra-large
      launch "$id" "INLOOP_SHOW=today"; sleep 2; shot "$id" "$OUT/$label-light-today-xxxl.png"
      launch "$id" "INLOOP_SHOW=meeting"; sleep 2; shot "$id" "$OUT/$label-light-meeting-xxxl.png"
      xcrun simctl ui "$id" content_size large
    fi
    with_timeout 20 xcrun simctl terminate "$id" "$BUNDLE" >/dev/null 2>&1 || true
  done
fi

if [ "$VIDEO" = 1 ]; then
  log "recording the demo on iPhone 16"
  boot "$PHONE"
  with_timeout 240 xcrun simctl install "$PHONE" "$APP"
  xcrun simctl ui "$PHONE" appearance light
  xcrun simctl ui "$PHONE" content_size large
  with_timeout 20 xcrun simctl terminate "$PHONE" "$BUNDLE" >/dev/null 2>&1 || true
  rm -f "$OUT/demo.mp4"
  # Launch first, record once the app has drawn Today, then tell the tour to go (a file in its
  # Caches), and stop when it says it's done: the video opens on Today and ends on the After
  # card however slow this Mac is tonight.
  launch "$PHONE" "INLOOP_SHOW=tour"
  data=$(xcrun simctl get_app_container "$PHONE" "$BUNDLE" data)
  rm -f "$data/Library/Caches/inloop-tour-done"
  reclog=$(mktemp -t inloop-rec)
  xcrun simctl io "$PHONE" recordVideo --codec=h264 --force "$OUT/demo.mp4" >"$reclog" 2>&1 &
  rec=$!
  # simctl says "Recording started" once frames are really being written (seconds later on a
  # busy Mac); only then does the tour begin.
  waited=0
  until grep -q "Recording started" "$reclog" || [ $waited -gt 60 ]; do sleep 0.5; waited=$((waited + 1)); done
  sleep 1
  rm -f "$reclog"
  touch "$data/Library/Caches/inloop-go"
  waited=0
  while [ ! -f "$data/Library/Caches/inloop-tour-done" ] && [ $waited -lt 120 ]; do
    sleep 1; waited=$((waited + 1))
  done
  sleep 1
  rm -f "$data/Library/Caches/inloop-go"
  kill -INT "$rec"
  wait "$rec" 2>/dev/null || true
  log "  demo.mp4 ($(du -h "$OUT/demo.mp4" | cut -f1))"
fi
log "done: $OUT"
