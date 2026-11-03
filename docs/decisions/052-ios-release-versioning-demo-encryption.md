# 052: Releasing the iOS app: timestamp build numbers, a demo on the Pair screen, exempt encryption

- **Status:** accepted
- **Date:** 2026-10-31

Getting the iOS app (ADR-045) ready for TestFlight left three choices someone could make differently. The rest is configuration, listed in `docs/phone/RELEASE.md`: an asset catalog (the Mac icon redrawn for iOS's grid, with dark and tinted variants; the accent and launch colors), a privacy manifest, signing in `ios/Config/Base.xcconfig` with the team in a gitignored `Local.xcconfig`, and `scripts/ios-archive.sh`.

## 1. The build number

### Context
App Store Connect wants every upload of a version to carry a higher `CFBundleVersion`. The repo is worked on from many worktrees and branches at once and lands by squash merge, and archives will be made from whichever one is ready.

### Options
1. **The git commit count** (`git rev-list --count HEAD`). Ties a build to history, but it isn't monotonic across branches: a long branch archived today and `main` archived tomorrow can go down, and squash merges shrink `main`'s count relative to the branches it came from.
2. **A UTC timestamp, `YYYYMMDD.HHMM`.** Always goes up, from any checkout; says when it was built. Two components, so each stays a small integer.
3. **Let Xcode or App Store Connect manage it** (`manageAppVersionAndBuildNumber`). No script logic, but the number is only known after upload, isn't reproducible locally, and Xcode rewrites the archive.

### Choice
2. `ios-archive.sh` passes `CURRENT_PROJECT_VERSION=YYYYMMDD.HHMM` (UTC, minutes without a leading zero) and the commit as `InLoopGitCommit` in Info.plist, so a build still traces to its commit. Builds from Xcode and the screenshot scripts say `1`. The version people see stays `MARKETING_VERSION` in `Base.xcconfig`, bumped by hand. Versions are set on the project, not the app target, so a widget extension gets the same ones (App Store Connect rejects an extension whose versions differ).

## 2. A demo for App Review

### Context
App Review has no Mac running In the Loop, and an app that shows only a pairing screen is rejected as incomplete (Guideline 2.1). The app already runs on a fixture Mac (`FixtureTransport`, the demo set in `ios/Fixtures/demo/`) for screenshots and the demo video, but only from launch environment variables.

### Options
1. **"Try a demo" on the Pair screen.** A second `AppModel` on `Launch.tryDemo` (fixtures, Today) shown in place of the real one, under a "Demo" banner with Exit. Anyone can reach it; nothing is stored, so leaving drops it.
2. **A hidden gesture or a review-only pairing code.** Keeps the Pair screen clean, but reviewers miss hidden things, and a magic pairing code would sit in the real pairing path.
3. **A demo Mac in the cloud** for reviewers to pair with. The real thing end to end, but a server to run and keep alive, and Claude usage on someone's plan.

### Choice
1. The entry is one line pinned under the Scan and Paste buttons ("No Mac nearby? Try a demo"), so it is in view without scrolling, and quiet so pairing stays the obvious path. The banner sits above every screen but the meeting, which is full screen (Exit returns once you leave it). Unpair in the demo's settings, or opening a real pairing link, leaves the demo. In the demo the voice is simulated (no microphone or speech prompts) and Connect isn't set up. `INLOOP_DEMO=1` opens straight into it, for screenshots.

## 3. Export compliance

### Context
Connect encrypts the person's own data end to end with AES-256-GCM and HKDF-SHA256 (ADR-041), and everything else goes over TLS. Every app with encryption is an export under US rules; App Store Connect asks on each build unless `ITSAppUsesNonExemptEncryption` answers it.

### Options
1. **`ITSAppUsesNonExemptEncryption = NO`.** The algorithms are standard and the implementation is the operating system's (CryptoKit, `URLSession`), with no crypto library in the app. Apple's guidance is that using the encryption built into the OS is exempt from documentation upload, and App Store Connect's own question ("standard encryption algorithms instead of, or in addition to, using or accessing the encryption within Apple's operating system") is answered "no".
2. **`YES`, with an export compliance code**, after classifying the app as mass-market (5D992.c, EAR 740.17(b)(1)) and uploading documentation. The most conservative reading; paperwork for each region, and France asks for a declaration.
3. **Leave the key out** and answer in App Store Connect each time. The same answer, asked again on every build, and it blocks TestFlight until someone clicks.

### Choice
1. The key is set in `project.yml`'s Info.plist properties. Revisit if the app ever bundles its own crypto (OpenSSL, libsodium, a Firebase SDK that brings BoringSSL) or invents its own scheme: that is no longer the OS's encryption, and the answer becomes 2. This is a reading of Apple's guidance, not legal advice; `docs/phone/RELEASE.md` has the reasoning to check.
