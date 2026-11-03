#!/usr/bin/env bash
# Runs a command with the Firestore and Auth emulators up (ADR-041), e.g.
#   scripts/with-emulators.sh npx vitest run test/firebase-rules.test.ts
# The emulators need Java 11+; macOS's /usr/bin/java is only a stub, so use Homebrew's
# openjdk@21 when there's no working one. Project "demo-inloop" never touches real resources.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! java -version >/dev/null 2>&1; then
  for j in /opt/homebrew/opt/openjdk@21 /opt/homebrew/opt/openjdk /usr/local/opt/openjdk@21; do
    if [ -x "$j/bin/java" ]; then export JAVA_HOME="$j" PATH="$j/bin:$PATH"; break; fi
  done
fi
command -v firebase >/dev/null || { echo "needs the Firebase CLI: npm i -g firebase-tools" >&2; exit 1; }
exec firebase emulators:exec --config firebase/firebase.json \
  --project demo-inloop --only auth,firestore "$*"
