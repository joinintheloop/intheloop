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
codesign --force --sign - "$APP"
echo "$APP ($(lipo -archs "$APP/Contents/MacOS/InLoop"))"
