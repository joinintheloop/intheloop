# 046: The phone in the Mac app

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner wants the iOS companion to "just work": download it, scan a code on the Mac, done. Until now pairing and Connect were terminal-only (`inloop phone --pair`, `inloop connect on|pair|revoke`, a y/n prompt to admit a phone), and the stdio service served the phone only if a phone was already paired when it started. ADR-041 left "approve-on-Mac UI in the pairing sheet" as a follow-up. Three things had to be decided: where the phone runs, what a code on screen is before a phone uses it, and how a meeting started on the phone moves to the Mac.

## Options
1. **Where it runs.** (A) `PhoneHost` inside the app's own service (stdio.ts), driven through `phone:*` / `connect:*` service methods: one process, one hub and ledger, the window and phone share it. (B) A separate `inloop phone` process the app launches: isolates crashes, but two services and two ledgers. (C) The Swift shell owns the bridge and pairing: native networking, but a second implementation of the hub's rules.
2. **A code on screen.** (A) A LAN secret marked `pending` in `phone.json`, hidden from the list, removed if cancelled or expired, paired on first use. (B) Write the secret only once the phone shows up: impossible, the phone needs it to show up. (C) Pair at once: every opened-and-closed sheet leaves a phantom phone.
3. **Take over.** (A) The service keeps a phone meeting's room events; `meeting:takeover` turns Claude's voice back on (not saved), marks the meeting the Mac's, and returns the events for the window to replay. (B) Re-emit a state snapshot (stage, plan, ask): no transcript. (C) End the phone meeting and start a Mac one: loses the conversation.

## Choice
1A, 2A, 3A. With Connect on, the same code carries the invite; a claim shows "Approve Jack's iPhone?" on the Mac, and Deny also removes the code's LAN secret, since that phone scanned it too. Unpair removes the LAN secret, ends its open streams and revokes its Connect membership. The bridge runs while a phone is paired or a code is up, and stops when none is. Firebase loads only when Connect is used.

## Why
- One service keeps ADR-040's promise that the window and phone share one hub, ledger and meeting runner.
- A pending code is the only way to show a working QR without phantom phones.
- Replay keeps the conversation and the stage as the phone left them, with no new event types in the room.
- Revisit if the shell moves networking into Swift (the Keychain follow-up may be the moment), or if a meeting's event log grows past the replay cap (3,000 events).
