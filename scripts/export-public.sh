#!/usr/bin/env bash
# Path B of docs/FLIP.md: a fresh-history copy of main, for the public repository.
#
#   cd "$TMPDIR" && ~/Documents/intheloop/scripts/export-public.sh \
#     --name "<publishing name>" --email "<no-reply address>"
#
# Clones main alone into a new folder, rewrites every commit (authors, committers, trailers,
# "#123" in messages, the private word list, home paths, the workers.dev address), drops
# the owner's old notes from history, then checks the result and exits 1 if anything is
# found. It never pushes: the export has no remote and a pre-push hook that refuses, and it
# refuses to run inside a checkout. Publishing is a separate, deliberate step (FLIP.md).
#
# Options (defaults in brackets):
#   --name, --email   the identity every commit gets (required; the email must be a no-reply)
#   --out DIR         where the export goes; must not exist [$TMPDIR/intheloop-export]
#   --maps DIR        the private rules [~/Documents/intheloop-private/launch/export-maps]
#   --source URL      [https://github.com/jackinthesandbox/intheloop.git]
#   --slug OWNER/REPO the source on GitHub, for "owner/repo#123" [jackinthesandbox/intheloop]
#   --site-host HOST  replaces the workers.dev address [joinintheloop.com]
#   --home-user NAME  /Users/NAME becomes /Users/sam [this Mac's user]
#   --check-clone DIR re-run only the checks, on a fresh clone of what was published (it
#                     may have an origin remote and no hook); exits 1 if anything is found
set -euo pipefail
export PYTHONDONTWRITEBYTECODE=1   # no __pycache__ in the checkout

die() { echo "export-public: $*" >&2; exit 2; }

NAME='' EMAIL='' CHECK=''
OUT="${TMPDIR:-/tmp}"; OUT="${OUT%/}/intheloop-export"
MAPS="$HOME/Documents/intheloop-private/launch/export-maps"
SOURCE='https://github.com/jackinthesandbox/intheloop.git'
SLUG='jackinthesandbox/intheloop'
SITE_HOST='joinintheloop.com'
HOME_USER="$(basename "$HOME")"
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 needs a value"
  case "$1" in
    --name) NAME="$2" ;;
    --email) EMAIL="$2" ;;
    --out) OUT="$2" ;;
    --maps) MAPS="$2" ;;
    --source) SOURCE="$2" ;;
    --slug) SLUG="$2" ;;
    --site-host) SITE_HOST="$2" ;;
    --home-user) HOME_USER="$2" ;;
    --check-clone) CHECK="$2" ;;
    *) die "unknown option $1 (see the top of this script)" ;;
  esac
  shift 2
done

# --- refusals, before anything is written --------------------------------------------------
in_git() { git -C "$1" rev-parse --git-dir >/dev/null 2>&1; }
[ -n "$NAME" ] && [ -n "$EMAIL" ] || die '--name and --email are required'
case "$EMAIL" in
  *noreply*|*.invalid) ;;
  *) die "--email must be a no-reply address (GitHub's …@users.noreply.github.com, or ….invalid for a dry run)" ;;
esac
if in_git "$PWD"; then
  die "refusing to run inside a git checkout ($PWD): cd \"\$TMPDIR\" first. The export is made in a fresh clone of its own."
fi
if [ -n "$CHECK" ]; then
  [ -d "$CHECK/.git" ] || die "--check-clone needs a clone ($CHECK has no .git)"
  OUT="$(cd "$CHECK" && pwd)"
  PARENT="$(dirname "$OUT")"
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/export-check.XXXXXX")"
else
  [ ! -e "$OUT" ] || die "$OUT already exists; remove it or pass a new --out"
  [ ! -e "$OUT.work" ] || die "$OUT.work already exists; remove it or pass a new --out"
  PARENT="$(dirname "$OUT")"
  [ -d "$PARENT" ] || die "$PARENT does not exist"
  if in_git "$PARENT"; then die "--out must be outside any git repository ($PARENT is inside one)"; fi
  OUT="$(cd "$PARENT" && pwd)/$(basename "$OUT")"
  WORK="$OUT.work"
  mkdir -m 700 "$WORK"
fi
for f in replace.txt messages.txt forbidden.txt forbidden-case.txt emails-allowed.txt; do
  [ -f "$MAPS/$f" ] || die "missing $MAPS/$f (the private maps; see docs/FLIP.md, Path B)"
done
for tool in git-filter-repo gitleaks python3; do
  command -v "$tool" >/dev/null || die "needs $tool (brew install $tool)"
done

LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")/export-public" && pwd)"
SRC="$WORK/source.git"
CREATED='' FILTERED=''
cleanup() {
  # a clone that was made but not yet rewritten and checked is the private history: never leave it
  if [ -n "$CREATED" ] && [ -z "$FILTERED" ] && [ -z "$CHECK" ]; then rm -rf "$OUT"; fi
  # the source clone holds the private history, and the generated files quote what they
  # search for or name this Mac's paths; keep only the report and the path list
  rm -rf "$WORK/source.git" "$WORK/source-tip" "$WORK/notes-lines.txt" "$WORK/notes-pointer.md" \
    "$WORK/generated-forbidden.txt" "$WORK/generated-rules.txt" "$WORK/config.json" \
    "$WORK/leaks-tip.json" "$WORK/leaks-export.json"
}
trap cleanup EXIT
exec > >(tee "$WORK/report.txt") 2>&1

echo "== Export of $SLUG main, as $NAME <$EMAIL>, into $OUT"
git clone --quiet --bare --single-branch --branch main --no-tags "$SOURCE" "$SRC"
if [ -z "$CHECK" ]; then
  CREATED=1
  git clone --quiet --no-local --single-branch --branch main --no-tags "$SRC" "$OUT"
  [ "$(git -C "$OUT" rev-parse main)" = "$(git -C "$SRC" rev-parse main)" ] || die 'clone mismatch'
fi
BEFORE="$(git -C "$SRC" rev-list --count main)"
mkdir "$WORK/source-tip" && git -C "$SRC" archive main | tar -x -C "$WORK/source-tip"

export EXPORT_PUBLIC_SETTINGS
EXPORT_PUBLIC_SETTINGS="$(python3 -I -B -c 'import json,sys; print(json.dumps(dict(zip(sys.argv[1::2], sys.argv[2::2]))))' \
  name "$NAME" email "$EMAIL" source "$SOURCE" slug "$SLUG" maps_dir "$MAPS" \
  site_host "$SITE_HOST" home_user "$HOME_USER")"
echo '== Maps generated from the repository'
python3 -I -B "$LIB/maps.py" "$SRC" "$WORK"
export EXPORT_PUBLIC_CONFIG="$WORK/config.json" EXPORT_PUBLIC_LIB="$LIB"

if [ -n "$CHECK" ]; then
  echo "== Checks only, on $OUT"
  status=0
  EXPORT_PUBLIC_PUBLISHED=1 python3 -I -B "$LIB/verify.py" "$OUT" "$SRC" "$WORK" || status=$?
  exit "$status"
fi

echo '== Rewriting history (git filter-repo)'
# No --force: filter-repo itself refuses anything but a fresh clone.
git -C "$OUT" filter-repo --quiet \
  --file-info-callback 'import os, sys
sys.path.insert(0, os.environ["EXPORT_PUBLIC_LIB"])
import rewrite
return rewrite.file_info(filename, mode, blob_id, value)' \
  --commit-callback 'import os, sys
sys.path.insert(0, os.environ["EXPORT_PUBLIC_LIB"])
import rewrite
rewrite.commit(commit)'

# Nothing to push to, and a hook that refuses until someone removes it on purpose.
for r in $(git -C "$OUT" remote); do git -C "$OUT" remote remove "$r"; done
cat > "$OUT/.git/hooks/pre-push" <<'HOOK'
#!/bin/sh
echo "This is an unreviewed public export. Read docs/FLIP.md (Path B), then delete .git/hooks/pre-push to publish it." >&2
exit 1
HOOK
chmod +x "$OUT/.git/hooks/pre-push"
# so a global core.hooksPath can't bypass it (relative: hooks run from the top of the clone)
git -C "$OUT" config core.hooksPath .git/hooks
git -C "$OUT" reflog expire --expire=now --all
git -C "$OUT" gc --quiet --prune=now
FILTERED=1
AFTER="$(git -C "$OUT" rev-list --count main)"

echo "== Commits on main: $BEFORE before, $AFTER after"
echo '== Checks'
status=0
python3 -I -B "$LIB/verify.py" "$OUT" "$SRC" "$WORK" || status=$?
echo "== Every path in the export's history: $WORK/paths.txt (read it before publishing)"
echo "== Report: $WORK/report.txt"
exit "$status"
