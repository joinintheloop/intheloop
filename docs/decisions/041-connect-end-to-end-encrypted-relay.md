# 041: Connect, the end-to-end encrypted relay

- **Status:** accepted
- **Date:** 2026-10-31

## Context
ADR-040 chose the LAN bridge now and Firebase "Connect" for away from home. The owner wants Connect opt-in ("only create a user if they use this"), possibly paid later, and useful while the Mac is off: Today, a loop's minutes and calendar, and notes that wait for the Mac. Google must not be able to read any of it, the Mac stays the only place commands run, and nothing may need a server of ours. Two plans (`docs/phone/codex-plan.md` §3, `docs/phone/fable-plan.md` §3) proposed this; where they differed we followed Codex's security choices.

## Options
1. **Fable's shared space.** One space key for everyone, invites the phone consumes itself in a batched write (rules check the invite with `get()`), a plaintext `spaces/{id}` namespace. Simple, but the phone admits itself: anyone who saw the QR and is quicker becomes a member, and there's no per-phone key to revoke.
2. **Codex's Mac-approved pairing.** The phone only *claims* an invite with a blob sealed under a per-phone pairing key from the QR; the awake Mac checks it and, in one transaction, consumes the invite, creates the membership and writes the space key wrapped for that phone. Rules make that transaction the only way in. Per-phone keys for commands and receipts; revocation rotates the space key.
3. **Cloud Functions as the authority.** Pairing and admission checked server-side. Needs Blaze, a deployed function, and a trusted component we don't need yet.

## Choice
2, with the JS client SDK on the Mac (never the Admin SDK) so the rules bind the Mac too.

- **Identities:** Mac and each phone sign in anonymously with separate uids. `users/{U}` is created only by `inloop connect on`; `off` deletes everything the Mac wrote and the anonymous account itself.
- **Keys:** a random 256-bit pairing key per invite (in the QR only) and a space key per epoch. HKDF-SHA256 subkeys per purpose with versioned labels (`inloop/connect/v1/<purpose>|U|M|…`): claim, wrap, command, receipt from the pairing key; snapshot, meeting, events, label from the space key.
- **Sealing:** AES-256-GCM, a fresh random 96-bit nonce per seal; the additional data is the document path plus the header (purpose, epoch, revision, expiry), so a blob moved to another document, or with an edited header, doesn't open, and a reader rejects a revision lower than one it accepted. `src/phone/crypto.ts` and `EnvelopeCrypto.swift` share vectors (`ios/Fixtures/crypto/`).
- **Namespace:** `users/{U}` (+`usage/{YYYY-MM}_{M}`), `users/{U}/macs/{M}` (epoch, awake, lastSeen) with `devices/{P}` (+`keys/{epoch}`), `snapshots/{home|loop-<hmac>}`, `history/{H}` (reserved), `mailbox/{P}/commands/{C}` and `receipts/{C}`, `meetings/{S}` (+`events/{n}`); `pairings/{I}` (+`claims/{P}`). Plaintext is only ids, times, revisions, epochs, states, sizes and counters. Loop documents are named by an HMAC the phone learns from Today; project names never appear.
- **Rules** (`firebase/firestore.rules`): default deny; owner / Mac / active-phone predicates on every child path; invites get-by-id only, never listed; claims only under the caller's uid; membership only in the Mac's transaction that consumes an open, unexpired, claimed invite (`get` before, `getAfter` after), one-way revocation; content Mac-write, member-read, revisions only up, current epoch only; commands phone-create-own, immutable, bounded size, `createdAt = request.time`, expiry ≤ 2 min (live) or 30 days (durable) plus 5 min skew; receipts Mac-only; usage Mac-write owner-read, only up; every list bounded; no collection-group rules.
- **Delivery:** the Mac listens to each phone's mailbox while running and drains it on start; each command goes through `PhoneHub.handle`, whose ledger applies a command id once across LAN and cloud, and the receipt write and command delete are one batch. Snapshots: Today when the hub says loops changed and each loop whose summary changed, at most one write per document a minute. Meeting events: the hub's batches, regathered over 0.75 s, immutable, 24 h TTL. Presence: `awake` + `lastSeen` every 10 minutes.
- **Mac identity:** Node's Firebase Auth persistence is none, so `firebase.ts` persists the SDK's user (uid and refresh token) in `~/InTheLoop/connect.json`, mode 600, with the space and pairing keys. A restart keeps the uid; a different uid is refused rather than silently becoming a new account.

## Why
- No phone can admit itself or another phone; knowing an invite id grants a claim, nothing more, and only the person at the Mac says yes.
- A command is sealed with that phone's own key, so even another member can't forge it, and the rules bind the sender to the path.
- Revocation cuts reads at the rules at once and future content cryptographically (new epoch). What a phone already decrypted can't be recalled; that's stated in the UI copy, not hidden.
- Firestore stays a dumb mailbox: no Functions, no Admin credentials anywhere, no server to run.

## Cost
Measured on the emulator, one full round trip on a copy of the owner's scratch home (6 loops): the Mac 30 reads, 29 writes, 17 deletes (79 KB sealed); the phone 20 reads, 4 writes (including a retry of a queued note). Rules add about one dependent read per phone request (its membership) and one per Mac write (the Mac document).

Per connected person a month, generously (Mac awake 12 h a day, 20 thirty-minute meetings, 20 notes a day, Today opened 20 times a day): about 19,000 writes (event batches ~12,000, heartbeats 2,160, Today ≤ 3,000, notes 1,200, usage 360), 23,000 reads and 13,000 deletes (mostly event TTL), well under 10 MB stored and ~50 MB transferred. At nam5 prices ($0.06 / $0.18 / $0.02 per 100k reads / writes / deletes) that is **about $0.06 per person a month** before the free tier; the free tier (50k reads and 20k writes a day, project-wide) covers roughly 30 such people at $0. The dev project costs nothing. Rules are not billing enforcement: a hostile signed-in client can still spend reads, so a paid Connect needs a trusted counter, not the Mac's.

## Follow-ups
- The Mac's keys and refresh token move to the Keychain through the native shell.
- Swift `CloudTransport` on the phone, following `src/phone/cloud-phone.ts`.
- Approve-on-Mac UI in the pairing sheet (today: `inloop connect pair` asks y/n).
- Loop snapshots with many previews may exceed the cap and are published without thumbnails; page them (`history/`) when minutes grow.
- Revisit if Firestore's per-person cost grows past a few cents, or when Connect becomes paid.
