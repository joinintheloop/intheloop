#!/bin/sh
# Builds a self-contained, signed "In the Loop" for one architecture and wraps it in a DMG
# (ADR-015). Everything the app needs is inside it: the window, the service as one bundled JS
# file, Node, and the Claude Code binary. Nothing to install but Apple's command line tools
# (for git), which the app offers to install.
#
#   scripts/package-mac.sh arm64|x64 [--notarize <keychain-profile>]
#
# Signing uses $INLOOP_DIST_ID, else the first "Developer ID Application" identity in the
# keychain. Without one it signs ad hoc (runs on this Mac only).
set -eu
cd "$(dirname "$0")/.."

ARCH="${1:?usage: package-mac.sh arm64|x64 [--notarize profile]}"
NOTARY=""
[ "${2:-}" = "--notarize" ] && NOTARY="${3:?keychain profile name}"
case "$ARCH" in
  arm64) SWIFT_ARCH=arm64 ;;
  x64) SWIFT_ARCH=x86_64 ;;
  *) echo "arch must be arm64 or x64"; exit 1 ;;
esac

VERSION="$(node -p "require('./package.json').version")"
NODE_VERSION="$(node -p "process.versions.node")"
CACHE="scratch/.package-cache"
OUT="dist-mac/$ARCH"
APP="$OUT/In the Loop.app"
RES="$APP/Contents/Resources"
mkdir -p "$CACHE"
rm -rf "$OUT"
mkdir -p "$RES/service/dist/service" "$RES/node" "$APP/Contents/MacOS"

echo "== window"
npx electron-vite build >/dev/null
cp -R out/renderer "$RES/renderer"

echo "== service (one bundled file; the SDK stays a package so it can find its binary)"
npx esbuild src/service/stdio.ts --bundle --platform=node --format=esm --target=node22 \
  --external:@anthropic-ai/claude-agent-sdk --external:playwright --external:electron \
  --external:@huggingface/transformers --external:onnxruntime-node \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
  --outfile="$RES/service/dist/service/stdio.mjs" --metafile="$CACHE/service-meta.json" --log-level=warning
# Kokoro runs in a worker thread next to the service (ADR-018); the service looks for it there.
npx esbuild src/core/voice/kokoro-worker.ts --bundle --platform=node --format=esm --target=node22 \
  --external:@huggingface/transformers --external:onnxruntime-node \
  --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
  --outfile="$RES/service/dist/service/kokoro-worker.mjs" --metafile="$CACHE/kokoro-meta.json" --log-level=warning
# Core finds these folders up from the running file (PACKAGE_ROOT); examples/ holds the featured starting points (ADR-065).
cp package.json "$RES/service/package.json"
cp -R prompts templates examples "$RES/service/"
mkdir -p "$RES/service/node_modules/@anthropic-ai"
cp -R node_modules/@anthropic-ai/claude-agent-sdk "$RES/service/node_modules/@anthropic-ai/"

echo "== natural voice (Kokoro's runtime, ADR-018; no eSpeak, ADR-020)"
for d in $(node scripts/prod-deps.mjs @huggingface/transformers); do
  mkdir -p "$RES/service/$(dirname "$d")"
  cp -R "$d" "$RES/service/$d"
done
# Only this Mac's ONNX runtime (the package ships every OS and CPU), and no type definitions.
ORT="$RES/service/node_modules/onnxruntime-node/bin/napi-v3"
find "$ORT" -mindepth 1 -maxdepth 1 ! -name darwin -exec rm -rf {} +
find "$ORT/darwin" -mindepth 1 -maxdepth 1 ! -name "$ARCH" -exec rm -rf {} +
rm -rf "$RES/service/node_modules/@types"
# transformers.js imports sharp for images, which speech never uses. sharp's libvips is
# LGPL-3.0, so ship a stub instead (ADR-020): it only has to load, never run.
rm -rf "$RES/service/node_modules/sharp" "$RES/service/node_modules/@img"
mkdir -p "$RES/service/node_modules/sharp"
echo '{"name":"sharp","version":"0.0.0-stub","main":"index.js","license":"MIT"}' > "$RES/service/node_modules/sharp/package.json"
echo 'module.exports = function sharp() { throw new Error("image processing is not included in In the Loop"); };' > "$RES/service/node_modules/sharp/index.js"
node scripts/license-check.mjs "$RES/service/node_modules"
# Packages bundled into the window and the service don't bring their licence files, so their texts
# go in one file (#214). Fails the build if one has none to ship.
node scripts/bundled-licenses.mjs "$RES/LICENSES.txt" out/renderer-modules.json \
  "$CACHE/service-meta.json" "$CACHE/kokoro-meta.json"
[ -s "$RES/LICENSES.txt" ] || { echo "LICENSES.txt was not written"; exit 1; }
# The model itself downloads on first run (~160 MB) to ~/Library/Application Support.

# Claude Code itself is not bundled: the app runs the person's own install (ADR-021), so the
# DMG doesn't redistribute Anthropic's binary.

echo "== Node $NODE_VERSION ($ARCH)"
NODE_TGZ="$CACHE/node-v$NODE_VERSION-darwin-$ARCH.tar.gz"
[ -f "$NODE_TGZ" ] || curl -fsSL -o "$NODE_TGZ" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-darwin-$ARCH.tar.gz"
tar -xzf "$NODE_TGZ" -C "$CACHE" "node-v$NODE_VERSION-darwin-$ARCH/bin/node"
cp "$CACHE/node-v$NODE_VERSION-darwin-$ARCH/bin/node" "$RES/node/node"

echo "== shell ($SWIFT_ARCH)"
(cd mac && swift build -c release --arch "$SWIFT_ARCH" >/dev/null)
cp "$(cd mac && swift build -c release --arch "$SWIFT_ARCH" --show-bin-path)/InLoop" "$APP/Contents/MacOS/InLoop"
# The build number is the count of commits, so every build handed out can be told apart
# ("0.1.0 (412)" in Settings › About and at the top of the log).
BUILD="$(git rev-list --count HEAD 2>/dev/null || echo 1)"
sed -e "s|<string>0.1.0</string>|<string>$VERSION</string>|" \
  -e "s|<key>CFBundleVersion</key><string>1</string>|<key>CFBundleVersion</key><string>$BUILD</string>|" \
  mac/Info.plist > "$APP/Contents/Info.plist"
cp mac/packaging/AppIcon.icns "$RES/AppIcon.icns"
cp mac/Sources/SpeexDSP/COPYING "$RES/SpeexDSP-COPYING"
cp LICENSE "$RES/LICENSE"

echo "== sign"
ID="${INLOOP_DIST_ID:-$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)}"
if [ -z "$ID" ]; then
  echo "note: no Developer ID identity; signing ad hoc (this Mac only)"
  ID="-"
fi
SIGN="codesign --force --timestamp --options runtime --sign"
[ "$ID" = "-" ] && SIGN="codesign --force --sign"
# Inside out: every executable, then the app with its own entitlements.
$SIGN "$ID" --entitlements mac/packaging/node.entitlements "$RES/node/node"
find "$RES" -type f \( -name '*.node' -o -name '*.dylib' \) -exec $SIGN "$ID" {} \;
$SIGN "$ID" --entitlements mac/packaging/app.entitlements "$APP"
codesign --verify --deep --strict "$APP"

if [ -n "$NOTARY" ]; then
  # The app is notarized and stapled before it goes in the disk image, so the copy people drag to
  # Applications carries its own ticket and opens the first time without a connection.
  echo "== notarize the app"
  ZIP="$OUT/app.zip"
  ditto -c -k --keepParent "$APP" "$ZIP"
  xcrun notarytool submit "$ZIP" --keychain-profile "$NOTARY" --wait
  rm -f "$ZIP"
  xcrun stapler staple "$APP"
fi

echo "== disk image"
DMG="$OUT/InTheLoop-$VERSION-$ARCH.dmg"
STAGE="$OUT/dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "In the Loop" -srcfolder "$STAGE" -format UDZO -ov "$DMG"
rm -rf "$STAGE"
[ "$ID" != "-" ] && codesign --force --timestamp --sign "$ID" "$DMG"

if [ -n "$NOTARY" ]; then
  echo "== notarize the disk image"
  xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY" --wait
  xcrun stapler staple "$DMG"
fi

# The same file under a name without the version: the site's Download button points at it.
cp -c "$DMG" "$OUT/InTheLoop-$ARCH.dmg"

du -sh "$APP" "$DMG"
echo "$DMG"
if [ -z "$NOTARY" ] && [ "$ID" != "-" ]; then
  echo ""
  echo "WARNING: not notarized. On anyone else's Mac, macOS will refuse to open this build."
  echo "         For a build to hand out: scripts/package-mac.sh $ARCH --notarize <profile>"
fi
