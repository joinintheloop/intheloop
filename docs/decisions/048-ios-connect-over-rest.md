# 048: The iOS app reaches Connect over Firebase's REST APIs, Wi-Fi first

- **Status:** accepted
- **Date:** 2026-10-31

## Context
ADR-041 built Connect's Mac side and a Node reference phone (`src/phone/cloud-phone.ts`); the iOS app (ADR-045) left `Cloud/` empty. The phone needs very little of Firebase: anonymous sign-in and token refresh; Firestore gets of known paths; two kinds of create (a claim, a command) with a server timestamp; three bounded queries (live meetings, a meeting's event batches after a cursor, nothing else). Realtime matters only while a meeting runs. Constraints found tonight: simulator builds are unsigned (`CODE_SIGNING_ALLOWED: NO`), so they have no keychain entitlement (ADR-045's heads-up), and Firebase Auth's iOS SDK keeps its user in the keychain; the machine had ~15 GB free under heavy load.

## Options
1. **Firebase iOS SDK via SwiftPM (Auth + Firestore)** in a separate `InLoopCloud` target. Realtime listeners and an offline cache for free. But: firebase-ios-sdk plus abseil, gRPC, leveldb and friends is a few GB of checkouts and build products and a long cold build; Auth on an unsigned simulator fails at the keychain, so screenshots and the simulator live run would need signing; Swift 6 strictness friction; and a package-level dependency would make even `swift test` of the core resolve it.
2. **REST** (Identity Toolkit, Secure Token, Firestore v1) in `InLoopKit/Cloud`, polling. No dependency, Swift 6 clean, the refresh token in our own Keychain item (with the simulator fallback that already exists), and the same code runs in `swift test` against the emulators. Costs: polling instead of listeners, and a little Firestore value plumbing.
3. **A WebView running the JS SDK.** Shares the Mac's code, but a hidden browser per app, and crypto keys crossing a JS bridge.

## Choice
Option 2, behind `Session`: the Wi-Fi bridge first (about 2.5 s when Connect is there to fall back on), then Connect, then the cache.

- Polling: a live meeting's batches every 2 s (followed through its `meeting-ended` batch, not just until `live` flips), Today every 30 s, the Mac's presence every minute, receipts every 0.7 s for a few seconds after a call. Only while the app is in front.
- A note while the Mac sleeps is written to the mailbox and shown as "Waiting for your Mac · it gets it when it wakes"; the outbox lets later notes go behind it (the Mac drains in order) and asks for the receipt again with the same id.
- Unpair deletes the phone's anonymous account and wipes its keys.

## Why
- The phone's whole Firebase surface is about 300 lines we can read, and the rules bind it exactly as they bind the Mac (every request is the phone's own anonymous user).
- One e2e (`scripts/ios-connect-e2e.ts`) drives the real Mac code against the real Swift code in seconds; it took 28 reads and 4 writes on the phone side.
- Polling's extra reads are small: a 30-minute meeting followed away from home is about 1,800 reads (≈ $0.001), and an idle foreground minute about 18. Twenty such meetings a month add ≈ $0.02 per person to ADR-041's $0.06.

Revisit when the phone needs push (a meeting starting while the app is closed), when meeting latency away from home matters (listeners over the SDK, or Firestore's Listen channel), or once device builds are signed everywhere and the SDK's build cost is paid anyway.
