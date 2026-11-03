# 040: How the companion phone reaches the Mac

- **Status:** accepted
- **Date:** 2026-10-30

## Context
The owner wants an iOS companion that "talks only to the In the Loop desktop app": Today, a loop's minutes, a note or an answer between meetings, and a text meeting taken from the phone (`docs/phone/PLAN.md`). Every Claude call must stay on the Mac and the person's own plan; the phone never holds a model credential. It has to work on the home Wi-Fi first and away from home later, opt-in, and not cost the owner money at dev scale. Retries are normal on phones (Wi-Fi drops mid-answer), and a note written twice is a real bug: it becomes two tasks.

## Options
1. **Claude Code Remote Control / channels.** Free and already authenticated, but they drive a Claude Code session, not In the Loop's service: no snapshots, no meeting controls, no allowlist we own.
2. **LAN only (HTTP + SSE, Bonjour, a paired bearer secret).** No server and no account; works tonight. Nothing away from home.
3. **iCloud (CloudKit) sync.** Apple-native, no server of ours; but Mac-to-phone latency is seconds to minutes, the Node service can't use CloudKit directly, and an Android phone could never join.
4. **Tailscale or a VPN.** Reaches the LAN bridge from anywhere, but asks every person to install and sign into a second product.
5. **Our own relay server.** Full control, but a server to run, secure and pay for, always on.
6. **Firebase (Firestore + anonymous Auth) as a mailbox.** Serverless, generous free tier, SDKs on both sides; but Google sees whatever we write, so it needs end-to-end encryption.

## Choice
2 now and 6 next (ADR-041), behind one message format and one hub:

- `src/phone/protocol.ts`: one envelope (`hello`, `call`, `result`, `events`, `snapshot`) for every transport.
- `src/phone/hub.ts` (`PhoneHub`): the only place phone requests are decided. It checks the envelope and `PHONE_METHODS`, keeps a command ledger (`~/InTheLoop/phone-ledger.json`, mode 600, 30 days / 5,000 commands) so a command id is applied once and a retry gets `repeat: true`, builds Today and Loop snapshots from the project files, and batches meeting events with `seq` and `boot`, without screenshots, the mic meter or local URLs and paths.
- `src/phone/bridge.ts` (LAN) and the coming `cloud.ts` (Firestore) only move envelopes.

## Why
- The LAN bridge needs nothing from the person but scanning a code, and is the fastest path for a meeting (typed line to caption).
- Firebase covers away-from-home without a server, at about $0.02–0.25 per connected person a month by both plans' estimates, and only for people who turn Connect on. Encryption keeps it a dumb mailbox.
- One hub means the allowlist, de-duplication and event shaping can't drift between transports, and the cloud mailbox (which may deliver twice) gets exactly-once for free.
- A command cut off by a crash is reported as "may not have happened", never re-run: at most once beats twice for notes and answers.
- Revisit if Remote Control grows an API for a custom app, if Tailscale-style networking ships inside iOS, or if Firestore's cost per person stops being small.
