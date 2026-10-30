#!/bin/sh
# Builds "In the Loop.app" from the Swift package. Ad-hoc signed: fine for this Mac, not for
# distribution (that's M6). ARCHS="arm64 x86_64" builds a universal binary.
set -eu
cd "$(dirname "$0")"
ARCHS="${ARCHS:-$(uname -m)}"
FLAGS=""
for a in $ARCHS; do FLAGS="$FLAGS --arch $a"; done
# shellcheck disable=SC2086
swift build -c release $FLAGS
BIN="$(swift build -c release $FLAGS --show-bin-path)/InLoop"
APP="build/In the Loop.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/InLoop"
cp Info.plist "$APP/Contents/Info.plist"
cp packaging/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"
# Sign with a stable identity when there is one, so macOS remembers the microphone and camera
# permission across rebuilds (an ad-hoc signature changes every build, so it asks again).
ID="${INLOOP_SIGN_ID:-$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Apple Development:[^"]*\)".*/\1/p' | head -1)}"
if [ -n "$ID" ]; then
  codesign --force --sign "$ID" "$APP"
else
  codesign --force --sign - "$APP"
  echo "note: ad-hoc signed; macOS will ask for permissions again after each rebuild"
fi
echo "$APP ($(lipo -archs "$APP/Contents/MacOS/InLoop"))"
