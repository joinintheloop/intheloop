# The iPhone does everything the Mac does: the parity plan (ADR-067)

The owner, 2026-10-31, after a day with the app on his own iPhone: "the today screen is a bit lame … no ability to add a new loop … or view moodboards / other data … goal would be that iphone could fully run the app and functionality -- if user has a desktop running for the real claude calls." And: "allow name of the device -- default to iphone, but allow custom nickname / short name".

So the phone stops being a companion and becomes a full client. **The Mac stays the engine:** every Claude call, every file and every build runs there, on the person's own plan. The phone reads what the Mac publishes and asks the Mac to do things, over the same envelopes as before (ADR-040), on the same Wi-Fi or through Connect (ADR-041, ADR-048).

## The rules this plan keeps

1. **One protocol, additive.** `PROTOCOL` stays 2. New calls go on `PHONE_METHODS`, new snapshots are new `name`s the current app already decodes as "other", and new fields are optional. An older phone keeps working against a newer Mac, and a newer phone against an older Mac sees "your Mac needs an update" for a method it doesn't have (the hello's capabilities say which).
2. **The phone never names a path, and never sees one.** Loops, boards, pins, work, memories and past-work folders travel by id or by the name the Mac gave them. The Mac checks each id against its own list before it opens anything (a work path must be one `work:list` returned). Results are shaped for the phone: no `~/…` or `/Users/…`, no local URLs, pictures as capped JPEG data.
3. **Writes are commands.** Anything that changes something is in the hub's command ledger (`COMMANDS` in hub.ts): applied once per id, so a retry after a dropped connection never makes two loops. Two kinds:
   - **May wait** for a sleeping Mac, in the outbox and Connect's mailbox: a note, an answer, a save, About me, a memory edit, a pin add, move or edit, a charter edit, the voice, the phone's nickname (`PhoneMethod.queueable` and `parityQueueable` in Swift). About me carries the revision it was edited from (`aboutMeRev`), and the Mac refuses it if About me changed there since, so a queued edit never overwrites a newer one; the phone keeps the words.
   - **Live only**: create a loop, review or start or cancel a starting point, read a board again, export to Google, retry a build (`LIVE_ONLY` in hub.ts, `PhoneMethod.liveOnly`). The Mac refuses one that waited more than two minutes, so a loop never appears hours after the phone gave up on it; the phone never queues them. Some are slow (a review fetches and reads, an export runs Claude): the phone waits about two minutes (`PhoneMethod.slow`), and a retry with the same id waits for the first.
4. **Reads come as snapshots,** so a phone can show the truth while the Mac sleeps. Each is a value the Mac pushes when it changes (the Wi-Fi stream, and a sealed document in Connect, at most once a minute each) and the phone caches (`SnapshotCache`, one file per snapshot, boards by key). On the Wi-Fi a `phone:*` call answers the same data, for a pull to refresh. **Through Connect a `phone:*` call answers a pointer** (`{ snapshot: { name, board? } }`) and publishes the document now; the phone reads the document, because a 64 KB receipt can't hold a board.
5. **Sized for Connect.** A Connect command or receipt is at most 64 KB of base64 ciphertext; a snapshot document at most 700 KB. A JPEG inside JSON, sealed and base64'd again, grows about 1.8×, so a pin's picture through Connect is ≤ 30 KB of JPEG, and ≤ 900 KB on the Wi-Fi (the hub knows which carried the call). A board's thumbnails (about 200 px) share a 360 KB budget, newest first; the rest load with `phone:pin` `"thumb"`. If a document is still too big, Connect drops the pictures (the phone asks for each when shown). Text is clipped to the protocol's limits, and a board keeps its newest 300 pins (`more` says how many were left out).
6. **Mac-only stays Mac-only** where the phone would be a security hole or meaningless: pairing and approving phones, turning Connect on or off, the Claude account and API key, the trace viewer and evals, microphones and speakers, installing tools.

## Where it lives on the iPhone

Four tabs, like Things and Linear's iPhone apps: one job each, nothing deeper than two levels.

| Tab | What it holds |
| --- | --- |
| **Today** | The live banner, the next meeting with Meet now, For you (questions, decisions, feedback state), Your loops (a card opens the loop page), the moodboard peek, the week strip. **New loop** in Your loops' header (and in the hero with no loops yet) opens the Loops tab's New loop; **Moodboards** opens the Moodboard tab, and a saved tile its board. No gear: Settings are the You tab. |
| **Loops** | Every loop, the + New loop button (templates, From scratch, a starting point, from past work). A loop opens as one scrolling page with a segmented control: **Work** (the shelf, tap to view at phone width, pin a note), **Plan** (phases and tasks, the standard), **Minutes** (meetings, decisions, what was built), **Charter** (how Claude works with you, each part, editable). Tell Claude stays at the bottom. |
| **Moodboard** | "Everything you like" and each loop's board, Pinterest-style masonry with the Mac's filters (images, links, notes, colors, by link kind), the inbox (waiting, filed, Move), What this moodboard says. Save (the + and the share sheet) lands here. |
| **You** | Settings: about me, what Claude remembers, Claude's voice, this iPhone's name, your Mac and Connect (read only), past work. |

The meeting stays a full-screen cover over any tab, as now.

## The matrix

Columns: **Now** = on the phone today (yes / part / no). **Proto** = what the phone uses (new in **bold**). **Away** = through Connect with the Mac awake (✓), and with it asleep: *cache* (shows the last snapshot), *queue* (waits in the outbox and Connect's mailbox), *live* (needs the Mac awake), *–* (Mac only).

### A · Today, Home data and moodboards

| Mac feature | Now | iPhone design | Proto | Away |
| --- | --- | --- | --- | --- |
| Home: loops, status chips, progress | yes | Today and Loops tabs | `home` snapshot | ✓ · cache |
| Week calendar (meetings, held, builds) | part (7-day strip) | Today strip; a week view under it | `home.calendar` (7 days) | ✓ · cache |
| Calendar export (Add to Calendar) | no | Share sheet "Add to Calendar" on a booking, through EventKit on the phone | none (the booking's start, end, title and `inloop://` link are in `home`) | ✓ · cache |
| For you: questions, decisions, feedback | yes | Today | `home.inbox`, `questions:answer` | ✓ · queue |
| Live meeting banner, join | yes | Today | `home.live`, `meeting:start` | live |
| Moodboards: list of boards | no | Moodboard tab, a grid of covers | **`moodboards` snapshot**, **`phone:moodboards`** | ✓ · cache |
| A board: pins, filters, inherited pins | no | Masonry board; the filter chips match the Mac's | **`board` snapshot**, **`phone:board`** | ✓ · cache |
| A pin's picture, full size | no | Tap a pin | **`phone:pin`** (≤ 30 KB away, ≤ 900 KB on Wi-Fi) | ✓ · cache of what was opened |
| What this moodboard says (summary) | no | Card at the top of a board | in `board` | ✓ · cache |
| Read it again | no | Refresh on that card | **`moodboard:read`** (a little plan) | live |
| Save a picture, link or text | yes | + and the share sheet | `moodboard:save` (target or null) | ✓ · queue |
| Add a note, quote, color or link to a board | no | + on a board | **`moodboard:add`** (no files: pictures go through `moodboard:save`) | ✓ · queue |
| Inbox: waiting, filed, sorting | part (filed toast) | Inbox row at the top of the Moodboard tab | in `moodboards` | ✓ · cache |
| Move a pin, edit its why, remove it | no | Long-press menu on a pin | **`moodboard:change`** | ✓ · queue |
| Outer Loop: brain dump (ADR-069) | yes | Brain dump on Today and in You › Outer Loop; sorted on the Mac | **`outer:dump`** `[text]`, then **`outer:view`** until sorted | ✓ · queue |
| Outer Loop: keep, skip or move what Claude sorted | yes | The dump's review, grouped by where things go | **`outer:decide`**, **`outer:retry`** (a Keep can start a loop) | live |
| Outer Loop: the set-me-up interview, What's next | no | Mac only for now (the phone's follow-up) | – | – |

### B · A new loop: templates, From scratch, starting points, past work, the charter

| Mac feature | Now | iPhone design | Proto | Away |
| --- | --- | --- | --- | --- |
| Templates (the loop gallery) | no | New loop sheet, a card per template with its promise and role | **`catalog` snapshot** (`starters`), **`phone:catalog`** | ✓ · cache |
| From scratch (the open loop) | no | First card in the sheet | **`projects:create`** with no `loop` | live |
| Create from a template, sub-loop | no | Name it, say what it's for, Create | **`projects:create`** `{ title, loop, parent?, description? }` | live |
| Starting points: featured | no | A row in the New loop sheet | `catalog.featured` | ✓ · cache |
| Starting points: paste a GitHub link, review | no | Paste field, then the review card (what's in it, warnings) | **`starting:review`** (fetches and summarises on the Mac) | live |
| Start from it / cancel | no | Start my loop / Cancel | **`starting:start`**, **`starting:cancel`** | live |
| Past work: find loops in what you did with Claude | no | New loop sheet › From past work; and You › Past work | `catalog.pastWork` says whether there's any. **Not yet:** the Mac keeps one past-work run for its window, and a phone run would reset it; the phone needs its own session per caller, and `pastwork:sources` without paths, first (Codex) | live |
| The kickoff | yes | It's a meeting | `meeting:start` | live |
| The charter: parts, role, step, involvement | part (as text in a kickoff) | Loop › Charter: each part, tap to edit; role, step and involvement as pickers | **`loop.charter`** in the `loop` snapshot, the choices in `catalog.choices`, **`charter:set`** | ✓ · cache · queue |
| Role and step chip | no | The loop header | `LoopSummary.role` (already sent), `loop.charter` | ✓ · cache |

### C · The loop, in detail

| Mac feature | Now | iPhone design | Proto | Away |
| --- | --- | --- | --- | --- |
| The shelf (pages, decks, docs, sheets, images, PDFs) | yes | Loop › Work | `loop.work` | ✓ · cache |
| See the work, at phone width | no (meeting stage only) | Tap a piece: its pages as phone-width pictures; a deck one slide per card (ADR-061) | **`work:view`** `[project, path, { page?, part? }]` → `WorkView` (built, `src/phone/work-view.ts`): a context of its own, not the meeting stage's (the stage's renderer follows the live meeting and keeps six pictures; reusing it would move a meeting's stage). One shot per version, cut into pages (a slide card each; ~1,260 px of a long page) and parts (one ≤ 200 KB on the Wi-Fi; ≤ 30 KB strips through Connect); shelf thumbnails from the same shots | live; the last view cached on the phone |
| Pin a spot and leave a note | yes (in meetings), part (notes) | Tap the picture to point, then Tell Claude | **`work:point`** `[project, path, version, page, x, y]` → `WorkPoint` (the anchor, made while the Mac is awake), then `work:note` `[project, text, anchor]`, which may wait; on a cached view with the Mac asleep the phone sends the page and how far down instead | ✓ · queue |
| Plan: phases and tasks, progress | part (counts) | Loop › Plan | **`loop.plan`** | ✓ · cache |
| The standard (what good is, what done means) | no | Loop › Plan, at the top | **`loop.standard`** | ✓ · cache |
| Decisions | part (in minutes) | Loop › Minutes, and a Decisions list | **`loop.decisions`** | ✓ · cache |
| Feedback and whether it landed | part (Today) | Loop › Work, under Tell Claude | **`loop.feedback`** | ✓ · cache |
| Minutes of each meeting | yes | Loop › Minutes | `loop.meetings` | ✓ · cache |
| Google copies (Docs, Sheets, Slides) | no | A piece's ⋯ › Open in Google, Make a Google copy | **`loop.exports`**, **`work:export`** (a little plan) | ✓ · cache; live to make one |
| Try the build again after it stopped | no | The loop's status line | **`build:retry`** | live |
| Pre-join (what changed, agenda) | part | The Meet sheet | `join:info` | live |
| In a meeting: back, jump to a section, a deck's slide | part (Next only) | The meeting's agenda sheet | `meeting:go` (later: allowlist with its own checks) | live |
| Put back, bring back a change | no | The before/after's ⋯ | `meeting:put-back` (later) | live |

### D · Settings

| Mac feature | Now | iPhone design | Proto | Away |
| --- | --- | --- | --- | --- |
| About me | no | You › About me, one text field | **`settings.aboutMe`**, **`brain:set`** | ✓ · cache · queue |
| What Claude remembers: edit, forget, undo | no | You › Claude remembers, swipe to forget, Undo toast | **`settings.memories`**, **`brain:change`** | ✓ · cache · queue |
| Keep a loop out of the others | no | Same screen, a switch per loop | **`settings.loops`**, **`brain:change` leave-out** | ✓ · cache · queue |
| Claude's voice, speak, talk, listening | no | You › Voice (for meetings on the Mac; the phone's own call voice stays the phone's) | **`settings.voice`**, **`voice:set`** | ✓ · cache · queue |
| Voice lab: hear, score and choose voices (ADR-073) | no | You › Developer › Voice lab | `settings.voice`, `GET /v2/speech?voice=`, **`voice:rate`**, `voice:set` | ✓ · Wi-Fi only for the Mac's voices |
| Your phone: this iPhone's name | part (device name only) | You › This iPhone: a short name, default "iPhone" | **`phone:hello`** `{ name }` | ✓ · queue |
| Your Mac's phones list | no | You › Your Mac: who else is paired, read only | **`settings.phones`** | ✓ · cache |
| Rename a phone on the Mac | no | Mac Settings › Your phone (settings-design track) | **`phone:rename`** (Mac window only) | – |
| Connect status | yes (its own sheet) | You › Your Mac | `settings.connect` | ✓ · cache |
| Past work: what was read | no | You › Past work | later, with past work (its log names files) | live |
| Your name (from the Mac account) | no | You header | `settings.me.name` | ✓ · cache |
| How you look in meetings | no | Not on the phone (no camera on the phone yet) | – | – |
| Claude account, API key | no | Mac only: the key is in the Mac's Keychain | – | – |
| Connected tools | no | Read only list later; not in this round | – | – |
| Pair a phone, approve, Connect on/off | no | Mac only | – | – |
| Microphone, speakers, presenter style | no | Mac only (the phone's call has its own) | – | – |
| Trace viewer, evals | no | Mac only (developer tools) | – | – |

## Phases for the screen tracks

Each phase's protocol and Mac handlers are in place when it starts (this PR); a screen track builds SwiftUI over `InLoopKit` and `AppModel` only.

- **A · Today and moodboards.** Snapshots `moodboards`, `board`; calls `phone:moodboards`, `phone:board`, `phone:pin`, `moodboard:add`, `moodboard:change`, `moodboard:read`. Models `MoodboardsSnapshot`, `BoardSnapshot`, `PhonePin`, `PinPicture`. Today itself is the ios-today track's.
- **B · New loop and the charter.** Snapshot `catalog`; `loop.charter`; calls `phone:catalog`, `projects:create` (with `lengthMinutes` and `frequency` when changed), `starting:review`, `starting:start`, `starting:cancel`, `charter:set`. Models `CatalogSnapshot`, `PhoneStarter`, `PhoneFeatured`, `PhoneChoice`, `PhoneCharter`, `PhoneStartingReview`. Past work comes after its per-caller session.
- **C · The loop.** `loop.plan`, `loop.standard`, `loop.decisions`, `loop.feedback`, `loop.exports`; calls `work:export`, `build:retry`. Models `LoopPlan`, `PhoneDecision`, `PhoneFeedback`, `PhoneExport`, and `LoopSummary.role`, `lastBuild`, `parent`. **`work:view` is this phase's to build** (above), protocol and Mac side included.
- **D · You (Settings).** Snapshot `settings`; calls `phone:settings`, `brain:set`, `brain:change`, `voice:set`, `phone:hello`. Models `SettingsSnapshot`, `PhoneWelcome`. The nickname field and `DeviceNickname` storage in InLoopKit.

## The device's name

- The phone keeps a short nickname (`DeviceNickname` in InLoopKit, default "iPhone"; iOS no longer tells apps the device's own name), with a revision that goes up on each change. It sends it in the pairing request (`X-InLoop-Device` on Wi-Fi, the claim's label through Connect) and in **`phone:hello`** after every connect and when it changes (`AppModel.setNickname`).
- The Mac keeps two names per phone in `phone.json`: `nickname` with its `nicknameRev` (the highest revision wins, so a hello that waited in the relay never undoes a newer one) and `macName` (a rename on the Mac). Phones paired only through Connect keep theirs under `labels["c:<uid>"]`. It shows `macName || nickname || name`. **The Mac's rename wins on the Mac**; the phone keeps showing its own nickname. Settings gets `nickname` and `renamed` for "calls itself …" under a renamed phone. A phone paired before nicknames keeps the name it had as its nickname.
- `phone:hello` is bound to the transport's caller (the Wi-Fi pairing or the Connect identity), idempotent, and not in the ledger; it may wait in Connect's mailbox for a sleeping Mac. **`phone:rename`** is the Mac window's (`InLoopApi.phone.rename`), never the phone's.

## Decisions (each with what else could have been picked)

1. **Reads as snapshots pushed and cached, not calls.** B: every screen calls the Mac when it opens (simpler, but nothing to show while the Mac sleeps, and Connect's 64 KB receipts can't carry a board). C: mirror the Mac's files to the phone (heavy, and the phone would hold everything in plaintext on disk).
2. **Four tabs: Today, Loops, Moodboard, You.** B: Today plus a hamburger (hides the moodboards the owner asked to see). C: one long Today (the "lame" problem, bigger).
3. **The phone may create loops and start from starting points and past work, but only live** (the Mac awake), never queued. B: queue a "create" for a sleeping Mac (a loop would appear hours later with no kickoff booked, and a starting point's review is out of date by then). C: Mac only (what the owner asked to change).
4. **Pictures from the phone go through `moodboard:save`; `moodboard:add` takes no files.** B: let `moodboard:add` take base64 (two paths for the same picture, and the 25 MB Mac limit is wrong for a phone). C: no adding from the phone (the board is the thing to build up).
5. **Work is shown as pictures rendered on the Mac** (the stage renderer, at 390 px). B: serve the site's HTML to a WKWebView over the bridge (works on Wi-Fi only, needs a token in every subresource, and nothing through Connect). C: ship the HTML into the snapshot (too big for Connect, and runs the loop's scripts on the phone).
6. **The Mac's rename wins on the Mac; the phone's nickname wins on the phone.** B: one shared name, last writer wins (the Mac's list would change under the person). C: the phone's name only (the Mac couldn't tell two "iPhone"s apart).
7. **Settings writes queue; Connect, pairing and the account stay on the Mac.** B: everything from the phone (a stolen phone could turn Connect off or read the key's hint). C: settings read-only on the phone (not parity).

## What Codex's review of this plan changed
Codex read the plan against the code (2026-10-31) and found thirteen things; what changed:
- Strict per-method argument schemas in `src/phone/parity.ts` (zod `.strict()`), so a field the window may send but the phone may not (a file's bytes, the presenter style, a path) is refused, and Settings for the phone leaves out pairing codes and approvals. The deprecated `/v1` allowlist lost `trace:runs`.
- 30 KB pictures through Connect (was 40), and pointers instead of whole snapshots in Connect receipts.
- Live-only commands refused after two minutes; slow ones named for the phone's longer wait.
- One table of which commands may wait and which may not (above).
- Snapshot identities by name and key everywhere: Connect's documents (`board-<hmac>`), the cache (`board-<key>`), the bridge (`/v2/snapshot/board/<key|_account>`), and republishing; a charter change republishes its loop.
- Capabilities in Today's `mac` too, since through Connect the phone never sees the Mac's hello.
- About me's revision check; nickname revisions rather than clocks, across Wi-Fi and Connect-only phones.
- Past work and the work viewer held back until they have their own sessions and context.
- Its code review then found ten more, all fixed (some landed later through `v5-orphans`): slow calls now wait 150 s on both routes; edits wait in their own outbox (`SettingsEdits`) and in Connect's relay; a read through Connect answers only after its document is written; a board is sent again when Claude finishes reading it; Connect polls the snapshots a screen watches; charter and settings edits made on the Mac send the phone fresh copies; About me's check and write are one step; a sub-loop's board republishes when its loop's pins change; the account's board is `_account`, which no loop can be called.
- Pushed back on: work paths in `WorkPiece` and `work:export`. They're paths inside the loop's own `site/` folder (`index.html`), not paths on the Mac, and the Mac only accepts one its own `work:list` returned. Opaque ids would break the shipped phone app for no gain.

## Out of this round
- Past work from the phone, meeting back and jump, put back (above).
- Voice settings for the phone's own call (it has its own), how you look in meetings, connected tools, the trace viewer.
- Paging long histories (`history/` in Connect is reserved for it).
- Push notifications (APNs), which the release plan has separately.
