# In the Loop for iOS: the companion plan

*Fable, 2026-10-30. Planning only; nothing here is code. Read with `BRIEF.md`.*

## The one idea

The Mac is the office; the phone is the hallway. Between meetings the hallway is where you learn Claude is ready, answer the one question it has, glance at what it made, and say "the button should be green" while waiting for coffee. In a meeting the phone is a seat at the table, not a second office: a small stage, a caption, big decision buttons, a way to say "next". Everything Claude does still happens on the Mac, on the person's own plan. The phone never holds a model credential, and when the Mac is asleep the phone says so plainly and still shows what it last saw.

Design references, by name: **Things** (one calm Today list, no tab bar, swipe to act), **Linear mobile** (an inbox of what needs you, dense rows, status as a small colored mark), **Google Meet / Zoom mobile** (stage on top, one fading control bar, captions over the stage, a bottom sheet for "people/chat"), **FaceTime Live Captions** (the sentence being said, nothing else), **Apple Pay / Shortcuts sheets** (a decision as a half-height sheet with two or three big buttons), **Loom** (point at a thing, say a short thing, done), **Uber/Deliveroo Live Activities** (a build or a live meeting on the lock screen), **Fantastical's DayTicker** (a week strip with the time of day visible at a glance, which the owner asked for on the Mac), and **Slack notification actions** (answer from the banner without opening the app).

Rules from `docs/brain/ui-principles.md` carried over: four screens (Today, Loop, Meeting, After) plus first-run Pair; one control bar in a meeting; one sheet at a time; say it before you click it; calm by default (no badge except the count of things that need you; at most one nudge a day per loop, already decided on the Mac in `src/service/notices.ts`, which the phone reuses rather than inventing its own).

---

## 1. Features by screen

| Phone screen | What's on it | Desktop equivalent | Phone-only |
|---|---|---|---|
| **Today** (home) | Connection line ("Connected to Jack's Mac" / "Mac asleep since 9:40, showing last sync"); a live-meeting banner when one is on; **Next meeting** card with "Meet now" when the loop is `ready`; **For you**: open questions, decisions queued for the next meeting, feedback you sent and whether it landed; **Your loops** rows (status mark, one status line, next time); a 7-day strip with meetings and build stretches by time of day | `Home.tsx` (next meeting, project status, week calendar `projects:calendar`) | The For you inbox (Linear's Inbox); the strip is read-only and tappable |
| **Loop** | Status line and goal; three numbers (changes, open tasks, pieces of work); **Next meeting** with the plan's sections ("Claude has it planned: header, pricing, logo"); **Tell Claude** box (text now, voice memo later); **On the shelf** with small previews, tap to see a piece at phone width and pin a spot; **Minutes** of past meetings (date, decisions, what was built after); open questions you can answer early | Work view, `work:list`, `work:preview`, `work:note`, transcripts/`decisions.md`/`questions.md` | Answering a queued question before the meeting (today the Mac only asks in the meeting); comments that queue while the Mac is away |
| **Meeting** (following or taking) | Stage card (site at phone width, before/after as a swipe, slide, decision, text); the orb + one caption sentence (FaceTime Live Captions); transcript below; control bar: Chat · Next · ⋯ (Sections, Read instead of listen, Point) · Leave; a decision arrives as a half sheet | Meeting room: stage, caption (`spoken`), transcript, sidebar sections, `ask`/`answer`, `meeting:leave` | Taking the meeting as a chat meeting from anywhere on the Wi-Fi; "Next" as a thumb-sized button (#36) |
| **After** (end card) | What was decided, what Claude will build, the next booking with "Add to Calendar" (share the `.ics`) and a one-tap rating; then "Claude is building" progress until you leave | End screen, `meeting-ended`, `booked`, `rate` | The rating as five taps, not a dialog |
| **Pair / Connect** (first run + a settings sheet) | Scan the QR on the Mac (Camera app opens `inloop://pair`), or paste the link; later: "Connect away from home" toggle with one honest line about cost and that the cloud can't read your loops; "Unpair" | New: a **Pair a phone** item in the Mac's settings sheet showing a QR | Phone-only by nature |
| **Lock screen** (Phase 5) | Notification actions: "Claude is ready: 3 changes" → *Meet now* / *Later*; a decision card → *A* / *B*; Live Activity during a build ("2 of 5 · pricing page") and during a meeting; a small widget: next meeting + status | Notification Center notices (`notices:plan`, `build` notices) | All phone-only |

**Stays on the Mac** (deliberately not on the phone): creating loops and sub-projects, voice and device settings, API key/login, connectors and Copy to Google, the trace viewer and evals (a "Why this changed" link may open the Mac's viewer later), screen sharing, camera tiles, your look. Starting a loop from the phone is a reasonable Phase 6 item once the "Beyond websites" starters settle; it needs no new Mac code (`projects:create` exists) but it is a decision the owner should make (open question 4).

---

## 2. Phases

Each phase is one squash-merged PR (or two: Mac side and iOS side, when a reviewer would want them apart), with an ADR where a choice was real. Phase 1 is finishable tonight on the simulator with no Apple account changes.

### Phase 1: the remote on the same Wi-Fi (tonight)
What lands: the proof of concept made real. `src/phone/` grows `protocol.ts` (the one message format, below) and `hub.ts` (method allowlist, event shaping, snapshot building; `bridge.ts` becomes a transport over it). `inloop phone` stays the way to run it (`--pair`, `--demo-meeting`, new `--demo-home` with a scripted set of loops for screenshots). iOS: the four screens as drawn below in their Phase 1 form (Today without the week strip, Loop without minutes, Meeting following-only, no After), an `Outbox` that holds feedback written while the Mac is away and sends it when the connection returns, a cache of the last snapshot per kind, Swift tests over protocol fixtures, and `scripts/ios-shots.sh`.
Done when: `npm run check` is green with `test/phone-protocol.test.ts` and `test/phone-hub.test.ts` added; `xcodebuild test` passes for `InLoopKitTests` on an iPhone 16 simulator; `scripts/ios-shots.sh` writes Pair, Today, Loop and Meeting screenshots (light and dark) to `scratch/ioshots/`; a 60-second simulator recording shows the demo meeting followed and a decision answered; stopping `inloop phone` leaves Today showing "Showing what you saw 2 minutes ago". ADR-038 (companion bridge) written.

### Phase 2: between meetings, properly
Today gets For you and the week strip; Loop gets Minutes, previews and pin-and-comment; the Mac's settings sheet gets **Pair a phone** (QR from the `qrcode` package, rendered in the window; `phone:pair`, `phone:list`, `phone:unpair` methods); the service gets `meetings:history`, `questions:answer` (an early answer recorded as the person's, the way a transcript quote is), and `work:shot` (a phone-width screenshot of a work item, cached by content hash, through `Screenshotter`). The phone's WKWebView loads `work:preview`'s origin on the LAN and injects the Mac's click-to-point client so a tap makes the same anchor JSON `work:note` already takes.
Done when: `scripts/ios-smoke.sh` pairs a simulator to a scratch home, comments on a pinned element and the note appears in `feedback/` with its screenshot; screenshots of every Today/Loop state (connected, Mac away, empty, building); the Mac's `ui-shots` include the pairing sheet.

### Phase 3: take a meeting (text)
`meeting:start` joins `PHONE_METHODS` with a new option `{ channel: 'phone' }`: the Mac's `AppChannel` runs with the voice off and the mic closed, the Mac window (if open) shows "This meeting is on your phone", and `meeting:next` lands with #36. The phone Meeting screen gets the stage card (site in WKWebView at phone width; before/after and change screenshots fetched on demand from `GET /v1/shot/<id>` rather than inlined in the stream), the control bar, Sections sheet, decision sheet, and the After card. Pre-join on the phone is one screen: the agenda, "Claude is ready" or "nothing new", and Join.
Done when: a real 10-minute meeting on a scratch loop is run entirely from the simulator, with a transcript, a decision with a quote, and a booking written on the Mac; a `scripts/ios-timing.ts` reports send → first caption under 3 s on the LAN; `work-shots`-style overflow checks pass for the stage card at 393 and 375 pt wide.

### Phase 4: Connect (away from home)
Firebase: `firebase/` at the repo root (`firestore.rules`, `firebase.json`, emulator config, `rules.test.ts`), `src/phone/cloud.ts` (the Firestore transport over the hub), `src/phone/crypto.ts` (AES-256-GCM, key from pairing), `src/phone/snapshot.ts` publishing. iOS: `CloudTransport`, `Crypto.swift` (CryptoKit), the Connect toggle, "Mac asleep" presence. The owner turns Connect on in the Mac's settings sheet; that is the moment a `users/{uid}` document is created, and never before.
Done when: with the LAN bridge off, the simulator reads a snapshot and queues a comment through the Firestore emulator, the Mac drains it into `feedback.md`; rules tests show a non-member reads nothing and a used invite admits no one; the emulator's usage counters match the plan's estimate for one day of use. ADR-039 (cloud relay, end-to-end encrypted).

### Phase 5: on your lock screen (needs the owner's Apple items)
APNs key, TestFlight, Sign in with Apple capability. One small Cloud Function (`firebase/functions/push.ts`) that sends a *content-free* push ("Something changed") when a snapshot or live doc changes; the phone's Notification Service Extension decrypts the real words from Firestore and rewrites the banner, so even the notification text never passes the cloud in clear. Notification actions, the Live Activity (`InLoopWidgets` extension: build progress, live meeting), the Home widget, and Sign in with Apple linked onto the anonymous uid (same uid, nothing migrates).
Done when: a TestFlight build on the owner's phone answers a decision from the lock screen and `decisions.md` shows it; the Live Activity follows a build; cost is still under the guard.

### Phase 6: voice from the phone, and the rest
On-device `SFSpeechRecognizer` turns speech into text sent as `meeting:say`; Claude's voice comes from the Mac as PCM over `GET /v1/audio` on the LAN (Kokoro already makes sentences ahead), with `AVSpeechSynthesizer` reading the same captions when only the cloud is reachable; tap-to-interrupt. Then: a voice memo as feedback on Loop, Share Extension ("send this photo/link to my bakery loop"), iPad width, Android (Kotlin, same protocol fixtures).

---

## 3. Data model (Firebase)

Principle: the cloud is a dead drop. It holds encrypted blobs, the metadata needed to route and bill them, and nothing it can read about the work.

**Identity.** Both the Mac and the phone sign in with anonymous Firebase Auth. The Mac's uid is the account: `users/{macUid}` is created only when Connect is turned on (the owner's "only need to create a user if they use this"), and Sign in with Apple later *links* onto that uid (`linkWithCredential`), so nothing moves. A phone is a member of the Mac's space, not an account of its own.

**Joining a space without a server.** When the Mac turns Connect on it creates `spaces/{spaceId}` (random id) and a 256-bit space key, kept in `~/InTheLoop/phone.json` (mode 600, as today). "Pair a phone" writes `spaces/{spaceId}/invites/{inviteId}` (random, unguessable, `expiresAt` = 10 minutes, `used: false`) and shows a QR whose link is `inloop://pair?space=…&invite=…&key=…&hosts=…&port=…&id=…&secret=…`: the LAN secret and the cloud key travel together, once, over the camera. The phone signs in anonymously, then in **one batched write** creates `members/{phoneUid}` `{ role: 'phone', invite: inviteId, joinedAt }` and sets the invite's `used: true, usedBy: phoneUid`. The rules make that batch the only way in.

**Collections.**

| Path | Plaintext (rules, ordering, billing) | Encrypted payload |
|---|---|---|
| `users/{uid}` | `createdAt`, `tier` (`free`), `appleLinked` | none |
| `users/{uid}/usage/{YYYY-MM}` | `writes`, `bytes`, `meetings`, `liveMinutes` (the Mac increments them; billing later) | none |
| `spaces/{spaceId}` | `owner`, `createdAt`, `keyId` (which key encrypts; rotation = re-pair) | `macName` |
| `spaces/{s}/invites/{inviteId}` | `createdAt`, `expiresAt`, `used`, `usedBy` | none |
| `spaces/{s}/members/{uid}` | `role` (`mac`/`phone`), `invite`, `joinedAt`, `lastSeen` | `deviceName` |
| `spaces/{s}/presence/mac` | `awake` (bool), `at` (heartbeat every 15 min while awake; `asleep` written on sleep/quit) | none |
| `spaces/{s}/snapshot/{kind}` | `rev`, `updatedAt`, `bytes`; `kind` is `loops`, `calendar`, `inbox`, or `loop-<hash>` (one per project, id is `sha256(key ‖ name)[:16]` so project names never appear) | `ProjectSummary[]`, `CalendarEvent[]`, the For you items, or one loop's work list + minutes + decisions + questions + thumbnails (≤ 120 KB JPEGs, so a doc stays well under 1 MiB) |
| `spaces/{s}/mailbox/{msgId}` | `from`, `createdAt`, `kind` (`call`/`comment`/`answer`), `state` (`queued`/`done`/`failed`), `doneAt` | the `PhoneEnvelope` (method, args, or the comment) and, when done, the result or error. TTL 7 days |
| `spaces/{s}/live/{meetingId}` | `state` (`on`/`ended`), `startedAt`, `channel` (`mac`/`phone`) | none |
| `spaces/{s}/live/{meetingId}/events/{seq}` | `seq`, `ts` | a batch of `UiEvent`s (coalesced over 250 ms). TTL 24 h |

**Encryption.** AES-256-GCM, 12-byte random nonce, AAD = the document path plus `kind`, so a blob can't be moved to another doc. Node `crypto` on the Mac, CryptoKit on the phone; `test/phone-crypto.test.ts` encrypts fixtures and `InLoopKitTests` decrypts them. Nothing semantic is plaintext: no project names, no text, no screenshots.

**Rules (approach, not code).** `isMember(s)` = `exists(/spaces/s/members/{auth.uid})`; `isMac(s)` = member with role `mac`; `isOwner(s)` = `space.owner == auth.uid`. Users read/write only their own `users/{uid}`. A space is created only with `owner == auth.uid`. Invites: created by the owner; `get` allowed to anyone who knows the id (it's a 128-bit secret), `list` never; update only when `used` goes false → true, `usedBy == auth.uid`, `request.time < expiresAt`, and no other field changes. Members: create only for your own uid with a valid unused invite (checked with `get()` on the invite in the same batch), delete by the owner. Snapshot, presence and live: read by members, write by the Mac. Mailbox: create by any member with `from == auth.uid` and payload under 64 KB; `state`/result updates by the Mac only. Tests run against the emulator with `@firebase/rules-unit-testing`.

**Cost.** Per connected user per month, generous: ~1,500 snapshot writes (coalesced to one a minute at most), ~1,600 live-event writes (4 meetings), ~2,900 presence writes, ~200 mailbox; ~5,000 reads. At Firestore's prices that is about **$0.02–0.03 per user per month**, and the Spark plan's free quota covers dev scale with nothing to pay. Anonymous Auth is free; no Storage, no Functions until Phase 5 (one function on Blaze, a few cents). Guard: switch to Blaze only when the owner turns on push, with a $5 budget alert. 1,000 connected users would be about $25/month, which is why Connect is the chargeable feature later.

---

## 4. iOS architecture

```
ios/
  project.yml                       xcodegen; one app target + extensions later
  Packages/InLoopKit/               platform-neutral Swift package (no SwiftUI import)
    Protocol.swift                  PhoneEnvelope, UiEvent, ProjectSummary… Codable mirrors of ipc.ts
    Transport.swift                 protocol MacTransport { hello, call, events, snapshot?, send(mailbox) }
    LANTransport.swift              Bonjour + HTTP/SSE (today's MacLink, moved)
    CloudTransport.swift            Firestore + anonymous auth (Phase 4)
    Crypto.swift                    AES-GCM with the space key (Phase 4)
    Session.swift                   picks a transport: LAN hello within 2.5 s, else cloud, else cache
    Store.swift                     the app's state; a reducer over UiEvent + snapshots
    Cache.swift                     last snapshot per kind, JSON in Application Support
    Outbox.swift                    comments/answers written while away; drained in order
    Pairing.swift, Keychain.swift   the link parser; secrets in the Keychain
  Packages/InLoopKit/Tests/         decode every fixture; reducer tests; outbox order; transport fakes
  Sources/InLoopiOS/                the app: App, Today, Loop, Meeting, After, Pair, Theme, Orb
  Extensions/Widgets/               Live Activity + widget (Phase 5)
  Extensions/NotificationService/   decrypts push content on device (Phase 5)
  Fixtures/                         JSON written by scripts/phone-fixtures.ts, checked in
  UITests/                          XCUITest screenshot runs driven by scripts/ios-shots.sh
```

- **State.** `@Observable` `Store` on the main actor, fed by `Session`. Views read the store; intents (`say`, `answer`, `comment`, `join`, `next`, `leave`) go through `Session`, which routes to the live transport or the `Outbox`. The reducer is pure, so the Phase 1 tests cover the live meeting without a network.
- **Transport selection.** `Session` tries LAN first because it is free and fast; falls back to cloud when Connect is on; otherwise shows the cache with the "showing what you saw" line. Switching is silent except for the connection line.
- **Offline.** Cache per snapshot kind with a `rev`; the Outbox persists to disk, retries with backoff, and a sent comment shows "Sent" only when the Mac has answered (the Mac's `work:note` result), with "Waiting for your Mac" until then. Nothing is ever lost quietly.
- **Deep links.** `inloop://pair`, `inloop://project/<name>`, `inloop://session/<project>/<id>` are the Mac's own links, handled the same way (`onOpenURL`), so a calendar invite's link opens the phone's pre-join when the Mac isn't the one clicking it. Universal links later.
- **Testing.** Unit: fixture decoding (`Fixtures/*.json` from the TypeScript side), reducer, outbox, link parsing, crypto round trips. UI: `scripts/ios-shots.sh` boots an iPhone 16 and an iPhone SE simulator, launches with `INLOOP_PAIR` and `INLOOP_SHOW=<screen>`, drives `inloop phone --demo-home --demo-meeting`, and saves light/dark screenshots and one recording; it flags any view that scrolls sideways or clips a caption, the way `ui-shots` and `work-shots` do on the Mac. Simulator only until Phase 5.

---

## 5. Mac-side changes

**One message format.** `src/phone/protocol.ts` defines, with zod, `PhoneEnvelope = { v: 1, id, ts, kind }` with variants `call {method, args}`, `result {for, result | error}`, `event {event: UiEvent}`, `events {events: UiEvent[]}` (a coalesced batch), `snapshot {kind, rev, payload}`, `comment {project, text, anchor?}`, `answer {Answer}`. SSE frames carry one envelope per `data:` line; Firestore mailbox and live docs carry the same envelope encrypted. `scripts/phone-fixtures.ts` writes one example of every variant to `ios/Fixtures/`, and both test suites read them; drift fails a test on either side.

**`src/phone/hub.ts` (`PhoneHub`).** Owns `PHONE_METHODS`, `phoneEvent` shaping, subscribers, the snapshot builder (`snapshot.ts`: `loops` from `projects:list`, `calendar` from `projects:calendar(now, 7)`, `inbox` from open questions and queued decisions, `loop-<hash>` from `work:list` + `meetings:history` + thumbnails), the mailbox executor (an envelope in, a result out, through `InLoopService.call`), and a 1-minute coalescer so a build's progress doesn't write a snapshot per event. `bridge.ts` (LAN) and `cloud.ts` (Firestore) are transports that only move envelopes. `stdio.ts` creates the hub when any phone is paired, not behind `INLOOP_PHONE=1`.

**Service methods added.** `meeting:start` with `{ channel: 'phone' }` (voice off, mic closed, window told); `meeting:next`; `meetings:history(project)` (held meetings from `sessions.json`, each with its transcript path, decisions and the tasks built after); `questions:answer(project, id, text)`; `work:shot(project, path)`; `phone:pair`, `phone:list`, `phone:unpair`, `phone:connect(on)`; `GET /v1/shot/<id>` and later `/v1/audio` on the bridge. Allowlist grows accordingly; everything else stays refused (the test already checks `brain:set`, `connectors:list`, `trace:promote`, `projects:create`).

**Window.** A **Phone** section in the settings sheet: paired phones, Pair a phone (QR + link), Connect away from home (off by default; one line of cost and privacy), and, during a phone-run meeting, "This meeting is on your phone · Take over" on the Mac's meeting screen. Notifications keep being decided in `notices.ts`; the hub publishes the same `Notice` objects so the phone (and later the push function) never invents a second nudge policy.

**Sleep.** A Mac that sleeps is a phone that goes quiet. `presence/mac` is written `asleep` on `NSWorkspace.willSleep` and the Mac's menu bar gets a "Stay awake while Claude builds" switch (`caffeinate` while a builder run is active). Owner decision; see risks.

---

## 6. Taking a meeting from the phone

**Realistic v1 (Phase 3): a chat meeting, as a seat at the table.** The Mac's listen-only/chat mode (#25) is the floor every meeting must clear, and the phone is its best case. You join from Today or Loop ("Meet now" when ready, or at the booked time; pre-join is one screen with the agenda and Join). The Mac starts the meeting with the voice off and the mic closed; nothing plays in an empty room. On the phone the stage card shows the current item: a site at phone width (the stage bar on the Mac already has a phone-width mode, so Claude's pages are built for it), a before/after as a horizontal swipe, a slide, text. The caption under the orb is the sentence Claude would be saying (`spoken`, which still fires with the voice off); the transcript scrolls below. **Next** moves to the next section and cuts the host off (#36). A decision arrives as a half-height sheet with its words on top and two or three big buttons; "Something else" opens the keyboard. Pointing is a tap on the stage card: a ring appears where you tapped, and your next line carries the anchor. Leave shows the After card. Latency target: typed line → first caption under 3 s on the LAN.

**What comes later (Phase 6):** your voice, recognized on the phone (on-device `SFSpeechRecognizer`), sent as text; Claude's voice as PCM streamed from the Mac on the LAN (the sentences Kokoro already makes ahead), and `AVSpeechSynthesizer` reading the captions when only the cloud is reachable; tap the orb to interrupt. A real call feel (CallKit, AirPods route, Dynamic Island) is the step after, and only if people take meetings from the phone often; the Mac remains the better room.

**Not planned:** camera tiles, screen sharing, live edits from the phone, two devices in one meeting at once (the Mac shows "on your phone" and offers Take over instead).

---

## 7. Risks and open questions (ranked)

1. **A sleeping Mac is a dead companion.** The owner wants "some functionality if desktop is off": the plan gives a synced snapshot and a queue, never a meeting. The honest line on Today ("Mac asleep since 9:40") and the Stay awake switch are the mitigations. *Ask:* should "Stay awake while Claude builds" default on?
2. **The daily-open loop depends on Phase 5 (APNs).** Without push, away-from-home freshness is pull-only (background refresh is best-effort). Phases 1–4 still earn opens on Wi-Fi and after the Mac's own notification. *Ask:* when can the APNs key and TestFlight happen?
3. **Firebase account and plan.** Which Google account owns the project; Spark now, Blaze (with a $5 alert) only when push lands. *Ask:* confirm, and whether Connect is free during the beta.
4. **End-to-end encryption forecloses server features.** No server-side search, no readable push bodies (solved with the Notification Service Extension), no web view of your loops. Deliberate; recorded in ADR-039.
5. **Two channels, one meeting.** A phone-run meeting while the Mac window is open needs a clear owner (the phone) and one way back (Take over). Easy to get subtly wrong; covered by Phase 3's smoke test.
6. **Protocol drift between TypeScript and Swift.** Fixtures on both sides fail fast; `UiEvent` additions on the Mac must stay additive (unknown variants decode to `.other`, as today).
7. **Snapshot size and freshness.** Thumbnails make `loop-<hash>` docs grow; capped at 120 KB of JPEG per loop and coalesced writes. If a loop has many pieces, the oldest lose their thumbnail first.
8. **Anonymous uid loss.** Reinstalling the phone app means re-pairing (a QR scan); reinstalling the Mac app without `~/InTheLoop/phone.json` means re-creating the space. Acceptable; say so in the sheet.
9. **Local-network permission on real devices** (iOS asks once; a "no" looks like "Mac not found"). The Pair screen explains before the prompt, like the Mac's mic line.
10. *Ask:* bundle id and team (`com.intheloop.ios` under AllButNew LLC?), iPad later or never, and whether the phone may start a loop (`projects:create` exists; it is a product call, not an engineering one).

---

## 8. Review loop

**Every phase:** `npm run check` bare and read; `xcodebuild test` for InLoopKit; `scripts/ios-shots.sh` before and after (two widths, light/dark, Dynamic Type at XL on Today and Meeting), with the shots attached to the PR as the Mac's `ui-shots` are; a simulator recording (`simctl io recordVideo`) of the phase's one flow; Codex review on the PR with findings answered on it; a Keep/Adjust/Undo card to the owner the same day; ADR when a choice was real; `docs/ARCHITECTURE.md` gets a "The phone" section in Phase 1's PR; devlog at the end of each session.

**Design-loop passes** (each a checklist run on the screenshots, failures become a fix or a noted exception):
1. *Glance:* the first line of every screen answers "what's happening, and what do you need from me" in under two seconds.
2. *Thumb:* the primary action sits in the bottom 40% of the screen (Send, Join, Next, the decision buttons); nothing essential hides under a top-right menu.
3. *Truth:* every phone action is visible on the Mac afterwards (`feedback.md`, `decisions.md`, a transcript, a run); the smoke script asserts it.
4. *Calm:* no badge but For you's count, one connection line, no spinner before 250 ms, nothing that says "error" when "Mac asleep" is the truth.
5. *Words first:* a decision shows its words before its buttons; a caption never shows two sentences; the live banner says what Claude is doing, not that something is "active".
6. *Fit:* no sideways scroll, no clipped caption, no stage card narrower than 343 pt; checked by the script.

**Phase gates:** Phase 1 ends with the recording and shots reviewed by the owner (Keep/Adjust/Undo); Phase 3 ends with a real meeting taken from the simulator; Phase 4 ends with the rules tests and the cost line; Phase 5 ends on the owner's own phone.

---

## Wireframes (iPhone 16, portrait, 393 pt)

Palette: pine `#2f6f62` for the brand and connection, amber `#e0a422` for "ready" and the decision letter, warm paper in light, the dark call surface during a meeting (as `Theme.swift` has today). Serif only for the one line that matters on a screen (the caption, the next meeting's title), SF Pro for the rest.

**Today** (home; Things-style single list, no tab bar)
```
┌───────────────────────────────────────┐
│ ● Connected to Jack's Mac        (…)  │
│                                       │
│ ┃ A meeting is on                  ›  │  ← only when live; dark pill
│ ┃ ◉ Claude is showing the header      │
│                                       │
│ NEXT MEETING                          │
│ Crumb and Co                          │  ← serif
│ Tomorrow 9:00 · 3 changes ready       │
│ ┌──────────────┐ ┌──────────────────┐ │
│ │  Meet now    │ │ What's ready  ›  │ │  ← Meet now only when status=ready
│ └──────────────┘ └──────────────────┘ │
│                                       │
│ FOR YOU                           2   │  ← the only count in the app
│ ? Use the Instagram logo, or the      │
│   drawn emblem?            Crumb  ›   │
│ ✓ "Button should be green" · landed   │
│                                       │
│ THIS WEEK                             │
│ Mo  Tu  We  Th  Fr  Sa  Su            │
│ ·   ▮   ·   ▮▮  ·   ·   ·             │  ← tall marks = meetings, low = builds, by hour
│                                       │
│ YOUR LOOPS                            │
│ ▌ Crumb and Co        3 changes ready │  ← amber mark = ready
│   Thu 9:00                          › │
│ ▌ Party plan      Claude is building  │
│   2 of 5 · menu page                › │
│ ▌ Coaching                 Up to date │
│   Mon 7:30                          › │
└───────────────────────────────────────┘
```
Mac away: the first line becomes "○ Mac asleep since 9:40 · showing what you saw 12 min ago"; Meet now is hidden; the Tell Claude box on Loop says "Queued until your Mac is back".

**Loop**
```
┌───────────────────────────────────────┐
│ ‹ Today                               │
│ Crumb and Co                          │  ← large title
│ 3 changes ready to show you           │  ← pine
│ A bakery site people can preorder on  │
│ ┌────────┐ ┌────────┐ ┌────────┐      │
│ │  3     │ │  4     │ │  6     │      │
│ │changes │ │ open   │ │ pieces │      │
│ └────────┘ └────────┘ └────────┘      │
│ NEXT MEETING · Thu 9:00               │
│ Claude has it planned: header,        │
│ pricing, your logo                    │
│                                       │
│ TELL CLAUDE                           │
│ ┌───────────────────────────────────┐ │
│ │ The preorder button should be…    │ │
│ └───────────────────────────────────┘ │
│ [ Send to Claude ]          🎙 (P6)   │
│                                       │
│ ON THE SHELF                          │
│ ┌─────┐ ┌─────┐ ┌─────┐ ┌─────┐       │  ← thumbnails, swipe sideways
│ │home │ │menu │ │deck │ │sheet│       │    tap = full width + tap-to-pin
│ └─────┘ └─────┘ └─────┘ └─────┘       │
│                                       │
│ MINUTES                               │
│ Tue 28 Oct · 2 decisions · built 3    │
│   ✓ Instagram logo · ✓ Friday launch› │
│ Thu 23 Oct · 1 decision · built 5   › │
└───────────────────────────────────────┘
```

**Meeting** (taking it; Meet/Zoom mobile layout, dark surface, bar fades after 3 s)
```
┌───────────────────────────────────────┐
│ LIVE · CRUMB AND CO            Done   │
│ ┌───────────────────────────────────┐ │
│ │                                   │ │
│ │     [ site at phone width ]       │ │  ← WKWebView from the Mac's preview;
│ │          ◎ ← ring where you tapped│ │    before/after = swipe between two
│ │                                   │ │
│ │ ──────── 2 of 5 · pricing ─────── │ │  ← section position
│ └───────────────────────────────────┘ │
│  ◉  The preorder button is now        │  ← serif caption, one sentence
│     green, as you asked.              │
│ ───────────────────────────────────── │
│ Claude  The header scales down…       │  ← transcript, newest at bottom
│                            You  Yes,  │
│                       much better.    │
│ Claude  One call for you on the logo  │
│                                       │
│ ┌───────────────────────────────────┐ │
│ │ Type to Claude                 ↑  │ │
│ └───────────────────────────────────┘ │
│   💬        ⏭ Next        ⋯     Leave │  ← one bar: Chat · Next · ⋯ · Leave
└───────────────────────────────────────┘
```
⋯ holds Sections (a sheet listing the plan; current highlighted), Read instead of listen, Point. Following a Mac-run meeting is the same screen without the text box's send turning into your turn: it still sends, as the proof of concept does today.

**Decision** (half sheet, Apple Pay-style; words first)
```
┌───────────────────────────────────────┐
│ ░░░░░░░░░░ stage dimmed ░░░░░░░░░░░░ │
│ ┌───────────────────────────────────┐ │
│ │ ───                               │ │
│ │ ◉ One call for you on the logo    │ │
│ │                                   │ │
│ │ Use your Instagram logo, or       │ │  ← the host's words
│ │ keep the drawn emblem?            │ │
│ │                                   │ │
│ │ ┌───────────────────────────────┐ │ │
│ │ │ A  Use my Instagram logo      │ │ │  ← amber letter, big targets
│ │ └───────────────────────────────┘ │ │
│ │ ┌───────────────────────────────┐ │ │
│ │ │ B  Keep the drawn emblem      │ │ │
│ │ └───────────────────────────────┘ │ │
│ │   Something else…                 │ │  ← opens the keyboard
│ └───────────────────────────────────┘ │
└───────────────────────────────────────┘
```
Between meetings the same sheet answers an open question from For you; the answer is recorded as yours, quoted, and the meeting plan drops it.

**After** (end card)
```
┌───────────────────────────────────────┐
│                 ◉                     │
│        That's the meeting.            │  ← serif
│                                       │
│ DECIDED                               │
│ ✓ Use the Instagram logo              │
│ ✓ Green preorder button               │
│                                       │
│ CLAUDE WILL BUILD                     │
│ · Pricing page · Logo swap · Footer   │
│                                       │
│ NEXT MEETING                          │
│ Thursday 9:00                         │
│ [ Add to Calendar ]                   │  ← shares the .ics
│                                       │
│ How was it?    ○ ○ ○ ○ ○              │  ← five taps; 1–2 asks one line
│                                       │
│ ▸ Claude is building · 1 of 3         │  ← live until you leave; Live Activity later
│                                       │
│ [ Done ]                              │
└───────────────────────────────────────┘
```

**Pair** (first run) and the Connect sheet
```
┌───────────────────────────────────────┐   ┌───────────────────────────────────┐
│ ◉                                     │   │ PHONE                             │
│ Your loops, from your phone           │   │ Jack's iPhone · paired Oct 30     │
│ In the Loop runs on your Mac, with    │   │ [ Pair another phone ]  (QR)      │
│ your Claude plan. This is its remote. │   │                                   │
│                                       │   │ Connect away from home        ○   │
│ ① On your Mac: Settings › Pair a phone│   │ Your phone reaches this Mac when  │
│ ② Point the camera at the code        │   │ you're out, through a relay that  │
│ ③ Same Wi-Fi the first time           │   │ can't read your loops. Free while │
│                                       │   │ In the Loop is in beta.           │
│ ┌───────────────────────────────────┐ │   │                                   │
│ │ inloop://pair?…          (paste)  │ │   │ Stay awake while Claude builds ●  │
│ └───────────────────────────────────┘ │   └───────────────────────────────────┘
│ [ Pair with my Mac ]                  │     ↑ the Mac's settings sheet (Phase 2/4)
│                                       │
│ iOS will ask to find devices on your  │
│ Wi-Fi. That's how it finds your Mac.  │
└───────────────────────────────────────┘
```

---

## What Phase 1 does tonight, in order

1. `src/phone/protocol.ts` + `hub.ts`; `bridge.ts` becomes a transport; `scripts/phone-fixtures.ts`; tests; `inloop phone --demo-home`.
2. `ios/Packages/InLoopKit` carved out of the PoC (Protocol, LANTransport, Store, Cache, Outbox) with tests over the fixtures.
3. Today, Loop, Meeting screens brought to the wireframes' Phase 1 form; the Outbox and the "showing what you saw" line.
4. `scripts/ios-shots.sh`, screenshots and the recording into `scratch/ioshots/`.
5. ADR-038, the Architecture section, the devlog, one PR on `phone-companion`.
