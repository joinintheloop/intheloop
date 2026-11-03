# In the Loop for iOS: the plan (merged, 2026-10-30)

Merged from two independent plans: Fable (product and design) and Codex (security and reliability). Full originals are kept with the overnight report. The owner's direction tonight: a companion app that talks only to the In the Loop desktop app; Wi-Fi direct, plus Firebase "Connect" for away from home, opt-in, maybe paid later; useful when the Mac is off (history, calendar, comments); great between meetings and able to take a meeting; name it iOS, not iPhone.

## The idea
The Mac is the office; the phone is the hallway. Every Claude call runs on the Mac, on the person's plan. The phone never holds a model credential. When the Mac is asleep, the phone says so plainly and still shows what it last saw.

## Screens (Fable)
Today (home: connection line, live banner, Next meeting with Meet now, **For you** inbox, a 7-day strip, Your loops), Loop (status, numbers, next meeting's plan, Tell Claude, On the shelf, Minutes, open questions), Meeting (stage card, orb + one caption, transcript, one bar: Chat · Next · ⋯ · Leave; a decision is a half sheet with big buttons, words first), After (decided, will build, next booking, rating), Pair (+ a Connect sheet). Mac-only: creating loops, settings, connectors, trace, evals, camera, screen share.

## One message format
`src/phone/protocol.ts`: `PhoneEnvelope { v: 2, id, ts, from, body }` with `hello`, `call`, `result`, `events` (seq + boot), `snapshot` (home | loop). LAN SSE frames and Firestore documents carry the same envelopes; transports only frame or encrypt. `scripts/phone-fixtures.ts` writes `ios/Fixtures/*.json`; Swift tests decode them. Additive changes only within a version.

## Reliability rules (Codex)
- Every call's envelope id is a command id. The Mac keeps a ledger and applies an id once; a retry gets the same result with `repeat: true`.
- "Sent" means the Mac answered. Until then: "Waiting for your Mac". Feedback written offline goes to a persisted outbox; meeting starts, answers and leaves are never replayed after an offline gap.
- One service instance serves the Mac window and the phone; the phone never drives a second meeting runner.
- Separate freshness signals: connected now, Mac awake, snapshot age, command delivery.

## Connect (Firebase, end-to-end encrypted, ADR-041)
- Project `in-the-loop-513121`, Firestore `nam5`, anonymous Auth. Spark-level usage; $10 budget alert set.
- Identities: the Mac and each phone sign in anonymously with **separate** uids. `users/{macUid}` exists only once Connect is turned on (the owner: "only create a user if they use this"). Sign in with Apple later links onto the same uid.
- Pairing without a server: the Mac creates a short-lived invite; the QR carries the LAN secret, the invite id and a per-phone pairing key. The phone writes a claim encrypted with that key; the awake Mac checks it and, in one transaction, consumes the invite, writes the phone's membership and the space key wrapped for that phone. No phone can admit itself.
- Encryption: AES-256-GCM (Node crypto / CryptoKit), random 96-bit nonce per write, HKDF-SHA256 per-purpose keys, AAD = full document path + envelope header. Plaintext only ids, times, revisions, sizes, states, roles and usage counters. Shared test vectors on both sides.
- Collections: `users/{U}`, `users/{U}/usage/{YYYY-MM}`, `users/{U}/macs/{M}` (+ `devices/{P}`, `keys/{epoch}`), `pairings/{I}` (+ `claims/{P}`), `…/snapshots/{home|loop-<hash>}`, `…/mailbox/{P}/commands/{C}` + `receipts/{C}`, `…/meetings/{S}/events/{batch}`. Default deny; rules tests in the emulator.
- Cost: ~$0.02–0.25 per connected user per month by the two estimates; $0 at dev scale.

## Taking a meeting
v1 is a text meeting from the phone: `meeting:start` with `{ channel: 'phone' }` runs it with Claude's voice off and no mic on the Mac; the Mac window, if open, says the meeting is on the phone. Next, decisions (choice, confirm, rate), Leave and the After card. Voice from the phone comes later (on-device speech recognition sending text; Claude's audio from the Mac on the LAN).

## Overnight build, three parallel tracks on `phone-companion`
1. **Mac** (`phone-mac`): `hub.ts` (allowlist, envelope dispatch, command ledger, events with seq/boot), snapshot builders (`phone:home`, `phone:loop`: inbox, minutes from sessions/decisions/commits), `questions:answer`, `meeting:start` for the phone channel, `meeting:next`, bridge v2 (`POST /v2/call`, `GET /v2/events`, `GET /v2/snapshot/:name`), `inloop phone --demo-home`. Tests.
2. **iOS** (`phone-ios`): `ios/Packages/InLoopKit` (Protocol, Transport, Store, Cache, Outbox, Pairing; no SwiftUI), the five screens to the wireframes, decision sheet, After card, `scripts/ios-shots.sh` (two sizes, light/dark), a recorded demo, Swift tests over the fixtures.
3. **Connect** (`phone-connect`): `firebase/` (rules, indexes, emulator config, rules tests), `src/phone/crypto.ts` + Swift `Crypto` with shared vectors, `src/phone/cloud.ts` (Mac: anonymous auth with a persisted refresh token, publish encrypted snapshots, drain the mailbox through the hub, write receipts and live events, usage counters), the pairing claim/approval flow, end-to-end against the emulator, then rules deployed to the real project and one live round trip with a scratch home. Swift `CloudTransport` lands after the iOS package does.

## Review loop, every PR
`npm run check` bare, exit 0; `xcodebuild test`; screenshots before/after; a recording of the flow; Codex review posted on the PR with what was fixed; design passes (glance, thumb, truth, calm, words first, fit).

## Owner decisions (morning)
Stay awake while Claude builds (default on?); APNs key and TestFlight timing; Connect free during beta?; whether the phone may start a new loop; 30-day cloud history retention.
