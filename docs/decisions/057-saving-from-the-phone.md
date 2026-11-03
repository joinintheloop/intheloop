# 057: Saving from the phone: a share extension that drops, an outbox that delivers, pictures over the Wi-Fi

- **Status:** accepted
- **Date:** 2026-10-31

The owner: "the companion iphone app should have a save feature — save to loop, and then in app (either phone or desktop) — anything saved gets sorted into loop moodboards". The Mac side is ADR-056 (`moodboard:save` writes `~/InTheLoop/moodboard/inbox/<id>.json` once, through the command ledger; Claude files it later). This is the phone side: "Save to In the Loop" in iOS's share sheet, a Save button in the app, and "Save to this loop" on a loop's page, all through one sheet (a preview, "Why I saved this", and Sort it for me / Everything / a loop).

## 1. Who delivers a share-sheet save

### Options
1. **The extension writes to an App Group folder; the app delivers.** The extension never needs the pairing secret, Connect's keys or the network; saving is a file write. The save waits until the app next runs (the app picks drops up on launch, on coming to the front and right after pairing).
2. **The extension sends it itself.** Arrives sooner when the Mac is up, but the extension would need the Keychain shared (a keychain access group), Connect's vault, and the retry logic, in a process iOS kills after a few seconds.
3. **Background App Refresh** to deliver drops with the app closed. Free to add later on top of 1; iOS decides when it runs.

### Choice
1. Each drop is `<id>.json` (written last, atomically) plus `<id>.jpg`, with its command id chosen in the extension, so a pick-up interrupted by a crash and repeated still sends it once. The app's loop list goes the other way as `loops.json`. Saves get their own `Outbox` (`saves`), so a picture never holds up a note and the notes' lists never show a save. The App Group id is `INLOOP_APP_GROUP` in `Base.xcconfig` (both entitlements files and Info.plist read it). Simulator builds stay unsigned (ADR-052), so they have no group container; there `AppGroup.directory()` uses a folder of the simulated device (`#if targetEnvironment(simulator)` only).

## 2. Pictures and Connect

### Context
Wi-Fi calls may be 2.2 MB (ADR-056), enough for the 1.5 MB JPEG the phone makes (ImageIO, at most 2048 px, no metadata). Connect's deployed rules cap a sealed command at 64 KB (`sealedOk(…, 'command', 65536)`): about 48 KB of envelope, about 36 KB of JPEG after two rounds of base64.

### Options
1. **Chunk pictures into many commands.** Full size anywhere, but rules and a reassembly protocol to change and deploy, and partial uploads to expire.
2. **Send a small JPEG over Connect** (the moodboards track's suggestion). Arrives at once, but at about 480 px, poor for a moodboard and for the builder looking at it.
3. **Links and text over Connect; pictures wait for the Mac's Wi-Fi.** Full quality, no rule change, but a Mac never on the phone's Wi-Fi never gets them.
4. **3, then 2 after a day.**

### Choice
4. `CloudTransport` refuses anything that won't seal under the limit with `TransportError.tooLarge` before writing; the outbox marks the save `held` (later items go past it, no timer retries it) and tries it again on each new connection. After `SaveLimits.holdForWiFi` (24 hours) still away, it shrinks the picture to fit one command (`SaveLimits.relayImageBytes`) and sends that through Connect, still sealed end to end. The picture's bytes live in a file beside the outbox, not in its JSON (which is rewritten on every state change), and go into the call only as it's sent. Revisit if Connect moves pictures to encrypted Cloud Storage.

## 3. What the confirmation says

The Mac answers `{ id, saved: true }` and files later, so the phone usually says "On its way" (or the chosen loop's moodboard). If a result carries `filed` (`SaveFiling`), it says "Sorted into Crumb and Co by Claude". The fixtures answer that way to show it; the real Mac doesn't yet.
