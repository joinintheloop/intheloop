#!/bin/sh
# Deploys web/ to Cloudflare (the assets-only Worker in wrangler.jsonc). Free.
# The promo video isn't kept in this repo (it's 4 MB and re-rendered often): it's copied in from
# the private companion repo, or from $SITE_MEDIA, into web/media/ (gitignored) before deploying.
set -eu
cd "$(dirname "$0")"
src="${SITE_MEDIA:-$HOME/Documents/intheloop-private/launch/video/out}"
mkdir -p media
if [ -f "$src/in-the-loop-wide-voice.mp4" ]; then
  cp "$src/in-the-loop-wide-voice.mp4" media/in-the-loop-wide.mp4
  ffmpeg -loglevel error -y -ss 20 -i media/in-the-loop-wide.mp4 -frames:v 1 -vf scale=1280:-2 -q:v 4 media/in-the-loop-wide.jpg
fi
[ -f media/in-the-loop-wide.mp4 ] || { echo "web/media/in-the-loop-wide.mp4 is missing (set SITE_MEDIA)"; exit 1; }
npx --yes wrangler@4 deploy
