#!/usr/bin/env bash
# Archives the iOS app and exports it for App Store Connect (docs/phone/RELEASE.md, ADR-052).
#
#   scripts/ios-archive.sh              archive, then export a signed .ipa to ios/.build/export
#   scripts/ios-archive.sh --upload     archive, then upload it to App Store Connect (TestFlight)
#   scripts/ios-archive.sh --unsigned   archive only, without signing: checks that Release builds
#
# Signing is automatic with the team in ios/Config/Local.xcconfig (gitignored; copy
# Local.xcconfig.example). Xcode signs in with the Apple ID in Xcode › Settings › Accounts, or
# with an App Store Connect API key when ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID are set.
#
# The build number is the UTC time, YYYYMMDD.HHMM (ADR-052): it only goes up, from any branch or
# worktree. The version is MARKETING_VERSION in ios/Config/Base.xcconfig. The commit goes into
# Info.plist as InLoopGitCommit ("-dirty" when there were uncommitted changes).
#
# Output: ios/.build/archive/InLoop-<version>-<build>.xcarchive and ios/.build/export/.
# An archive needs about 1.5 GB free; the DerivedData folder is ios/.build/DerivedData.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IOS="$ROOT/ios"
OUT="$IOS/.build"
MODE=export
case "${1:-}" in
  "") ;;
  --upload) MODE=upload ;;
  --unsigned) MODE=unsigned ;;
  *) echo "usage: scripts/ios-archive.sh [--upload | --unsigned]" >&2; exit 2 ;;
esac

log() { printf '\033[2m[ios-archive]\033[0m %s\n' "$*"; }
die() { printf '[ios-archive] %s\n' "$*" >&2; exit 1; }

free_kb=$(df -k "$IOS" | awk 'NR==2 {print $4}')
[ "$free_kb" -gt $((1500 * 1024)) ] || die "only $((free_kb / 1024)) MB free; an archive needs about 1.5 GB"

if [ "$MODE" != unsigned ]; then
  grep -Eq '^[[:space:]]*DEVELOPMENT_TEAM[[:space:]]*=[[:space:]]*[A-Z0-9]{10}' "$IOS/Config/Local.xcconfig" 2>/dev/null \
    || die "no team: copy ios/Config/Local.xcconfig.example to ios/Config/Local.xcconfig and put your Team ID in"
fi

version=$(awk -F' *= *' '/^MARKETING_VERSION/ {print $2}' "$IOS/Config/Base.xcconfig")
now=$(date -u +%Y%m%d%H%M)
build="${now:0:8}.$((10#${now:8:4}))"
commit=$(git -C "$ROOT" rev-parse --short HEAD)
[ -z "$(git -C "$ROOT" status --porcelain -- ios)" ] || commit="$commit-dirty"
archive="$OUT/archive/InLoop-$version-$build.xcarchive"
log "version $version, build $build, commit $commit"

auth=()
if [ -n "${ASC_KEY_PATH:-}" ]; then
  auth=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "${ASC_KEY_ID:?set ASC_KEY_ID}" \
        -authenticationKeyIssuerID "${ASC_ISSUER_ID:?set ASC_ISSUER_ID}")
fi

(cd "$IOS" && xcodegen generate --quiet)

signing=()
[ "$MODE" = unsigned ] && signing=(CODE_SIGNING_ALLOWED=NO)
[ "$MODE" = unsigned ] || signing=(-allowProvisioningUpdates ${auth[@]+"${auth[@]}"})

log "archiving to ${archive#"$ROOT/"}"
xcodebuild archive \
  -project "$IOS/InLoopiOS.xcodeproj" -scheme InLoopiOS -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$OUT/DerivedData" -archivePath "$archive" \
  CURRENT_PROJECT_VERSION="$build" INLOOP_GIT_COMMIT="$commit" \
  "${signing[@]}" -quiet

plist="$archive/Products/Applications/In the Loop.app/Info.plist"
log "archived: $(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$plist") ($(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$plist"))"
[ "$MODE" = unsigned ] && { log "unsigned: not exported"; exit 0; }

options="$OUT/ExportOptions-$MODE.plist"
cp "$IOS/Config/ExportOptions.plist" "$options"
trap 'rm -f "$options"' EXIT
plutil -replace destination -string "$MODE" "$options"

rm -rf "$OUT/export"
xcodebuild -exportArchive -archivePath "$archive" -exportPath "$OUT/export" \
  -exportOptionsPlist "$options" -allowProvisioningUpdates ${auth[@]+"${auth[@]}"} -quiet
if [ "$MODE" = upload ]; then
  log "uploaded build $build; it shows in App Store Connect › TestFlight after processing (5–30 min)"
else
  log "exported: ${OUT#"$ROOT/"}/export/ (upload it with Transporter, or run again with --upload)"
fi
