# 067: The phone does everything the Mac does, with the Mac as the engine

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner, after a day with the iPhone app (2026-10-31): "the today screen is a bit lame … no ability to add a new loop - is that intentional? or view moodboards / other data … goal would be that iphone could fully run the app and functionality -- if user has a desktop running for the real claude calls." And: "allow name of the device -- default to iphone, but allow custom nickname / short name".

The phone was built as a companion (ADR-040): Today, a loop's page, meetings, notes and saves. Creating loops, moodboards, the charter and settings were Mac only. Claude, the files and the builds must stay on the Mac: they run on the person's own plan, and the phone holds no model credential. Connect (ADR-041) carries 64 KB commands and receipts and 700 KB snapshot documents, and the Mac is often asleep.

## Options
**How the phone reads**
1. **A: snapshots, pushed when they change and cached.** The moodboards, each board, the catalog, settings and a loop's detail are values the Mac publishes (the Wi-Fi stream; a sealed Connect document at most once a minute) and the phone keeps. On the Wi-Fi a `phone:*` call returns the same data; through Connect it returns a pointer and the phone reads the document.
2. **B: a call per screen.** Simpler, but nothing to show while the Mac sleeps, and a board doesn't fit a 64 KB receipt.
3. **C: mirror the files.** Heavy, and the phone would hold everything in plaintext.

**What the phone may change**
1. **A: everything the window does, except the Mac's own controls,** through the existing service methods, with strict per-method argument checks on top (`src/phone/parity.ts`) and the command ledger. Writes that make sense later may wait for a sleeping Mac; writes that only make sense now (create a loop, a starting point, an export) are refused after two minutes.
2. **B: everything, queued alike.** A loop could appear hours after the phone gave up on it.
3. **C: reads only.** Not what the owner asked.

**The phone's name**
1. **A: two names on the Mac.** The phone's nickname (highest revision wins) and the Mac's own rename (wins on the Mac).
2. **B: one shared name, last writer wins.** The Mac's list would change under the person.
3. **C: the phone's name only.** The Mac couldn't tell two "iPhone"s apart.

## Choice
A, A and A. The plan, the feature matrix and the phases for the screens are in `docs/phone/PARITY.md`.

- **Additive.** `PROTOCOL` stays 2: new methods on `PHONE_METHODS`, new snapshot names (`moodboards`, `board`, `catalog`, `settings`) an older phone decodes as "other", and new optional fields on the loop snapshot (`charter`, `plan`, `standard`, `decisions`, `feedback`, `exports`) and on Today's `mac` (`capabilities`).
- **No paths.** Loops, boards, pins and memories travel by name or id; a piece of work by its path inside the loop's own `site/` folder, accepted only if the loop's `work:list` returned it. Results are reshaped for the phone (no past-work folders, no pairing codes, no repo file lists), and pictures are small JPEGs: 200 px thumbs within a 360 KB budget per board, a pin's picture ≤ 30 KB through Connect and ≤ 900 KB on the Wi-Fi.
- **Mac only:** pairing and approving phones, Connect on or off, the Claude account, connected tools, the trace viewer and evals, devices, the presenter style, and for now past work (the Mac keeps one run for its window) and the work viewer (it needs a context of its own, not the meeting stage's).
- **Conflicts.** About me carries the revision it was edited from; the Mac refuses a stale one and the phone keeps the words.
- **The name.** `phone:hello` `{ name, rev }` after each connect and on change, bound to the caller the transport vouches for, not in the ledger. `phone.json` keeps `nickname`, `nicknameRev` and `macName` per Wi-Fi phone and under `labels["c:<uid>"]` for Connect-only ones. `phone:rename` is the Mac window's.

## Why
The person judges the phone by whether it can do the thing in front of them. Snapshots let it answer truthfully while the Mac sleeps, which is most of the time a phone is in someone's hand. Keeping the engine on the Mac keeps the cost and the security story ADR-040 and ADR-041 already made.

## Consequences
- Screen tracks build on `InLoopKit` (models in `Protocol/Parity.swift`, `SnapshotRequest`'s new cases, the reducer's new state) and `AppModel.refresh`, `ask` and `setNickname`; they don't touch the protocol.
- The Mac does more for a phone: thumbnails with `sips` (cached beside the board's own), a moodboards document and one per changed board in Connect. Firestore writes stay at most one per document per minute; at the current scale the cost is unchanged (well under $1 a month).
- An older Mac answers "can't do" for the new methods; a phone checks Today's `capabilities` first.
- Fixed on the way: Today's snapshot spread its own promise when a save had been filed that day, sending only the filings (the Connect and Wi-Fi Today then failed to decode on the phone).

## Addendum: the tab shell and the Moodboard tab (phone track A, 2026-10-31)

**The shell.** `RootTabs` (ios/Sources/InLoopiOS) is a native `TabView` with four `NavigationStack`s: Today · Loops · Moodboard · You. Today keeps `AppModel.path`, so loop links, the tour and fixture runs still land there; the meeting cover and the app's sheets hang off the TabView, and the call pill and "Saved" ride above the tab bar on every tab. Option B was a custom tab bar of our own (more brand, but loses the system's Liquid Glass bar, accessibility and muscle memory); C was one Today with a menu to the rest (what the owner called lame). The glyphs are drawn in the identity, not SF Symbols: the Open O, stacked loops, a pinned card, a person, rendered once to template images; selected ones keep pine with the amber dot, as `.alwaysOriginal`.

**The Moodboard tab.** The inbox row on top (waiting, Claude sorting, the latest filing and its reason; the Inbox screen moves a filing with `moodboard:change` `move`, as the Mac's does), then "Everything you like" full width and each loop's board in a two-column grid with its sub-loops after it. A board is the Mac's cork: Claude's reading pinned on top (the line and palette, the rest a tap away; Read again is `moodboard:read`), the Mac's filter chips by the same rules (`mood-filter.ts`: one per kind present, none for a one-kind board, remembered per board), and the pins in a two-column masonry, each a little crooked, straightening when pressed. Inherited pins say "from <loop>" and are changed on the board they're pinned to. Notes, quotes, colors and links pin with `moodboard:add`; pictures go through the Save sheet aimed at the board (`moodboard:save` with a target).
- **The cork at night:** option A (chosen) a deep walnut cork with the pins still paper, so a phone in the dark isn't a light box; B the Mac's light cork in dark mode too; C fully dark cards, which lose the paper-on-cork feel.
- **"What this moodboard says" on a phone:** A (chosen) the one line and the palette, with Style, References and Avoid a tap away, so the pins start above the fold; B everything open, as on the Mac; C a separate screen.
- **Offline:** a board or the list shows what the Mac last sent with one honest line ("Your Mac is asleep. You're seeing what it sent 12 min ago."), and says when the board changed on the Mac since (`boardIsStale`). Pin adds and edits are tried live and say plainly when they didn't reach the Mac; the outbox takes only `PhoneMethod.queueable`, so queueing `parityQueueable` writes is left for later.
- **Fixtures:** the demo set has its own moodboards, boards and pictures (`ios/Fixtures/demo/moodboards.json`, `board-*.json`, `mood/`, made by `scripts/ios-mood-demo.py`), drawn stand-ins like the Mac's ui-shots, and `FixtureTransport` answers `phone:pin`, `moodboard:add`, `:change` and `:read`. `INLOOP_TAB` and `INLOOP_MOOD` open a tab, board, pin or the Add sheet for screenshots.

## Addendum, Oct 31: the Loops tab, New loop and the charter on the iPhone (phase B)
What phase B built (`LoopsTab.swift`, `NewLoop*.swift`, `StartingPointReview.swift`, `Charter*.swift`) and the calls it made:

- **Loops as cards, sub-loops inside their loop's card.** Each card says the state, the role chip, the next meeting and what Claude is doing now (the Open O turns while Claude works). B: a plain list like Mail's (says less, the owner asked for more than "boring"). C: sub-loops as their own cards with an indent (the tree is harder to read on a phone).
- **New loop is four pages on the pine field** (what and from what; the role; the step size; what you decide, with a recap and Create), the Mac's kickoff cards turned into a setup flow. B: one long sheet (the role cards alone are a screen and a half). C: leave the role to the kickoff, as the Mac's sheet does (the owner asked for the choice on the phone; "Decide in the first meeting" keeps that path).
- **The role cards' words live on the phone** (`RoleCards`, copied from `role-info.ts`), because `catalog.choices.roles` carries only the label and line. A role a newer Mac adds shows from its line. B: add `card` and `rhythm` to the protocol (cleaner; a protocol change for words that rarely move, left for later).
- **A sleeping Mac:** New loop can still be set up from the cached catalog, and Create becomes "Create when my Mac wakes": the sheet waits, open, and makes the loop the moment the Mac answers. Nothing is queued (`projects:create` is live only). B: refuse until the Mac is awake (loses what was typed). C: queue it (ruled out above).
- **Charter edits made while the Mac sleeps wait on the iPhone** (`CharterPending`, kept in UserDefaults) and go when it's back, shown on the charter meanwhile. The shared outbox only takes `PhoneMethod.queueable` (notes, answers, saves), not `parityQueueable`, so these don't sit in Connect's mailbox yet. B: widen the outbox to `parityQueueable` (shared with tracks A and D; one change for all three, best done once in the foundation).
- **Slow calls are patient:** `AppModel.ask` sends a `PhoneMethod.slow` call's same envelope again for about two minutes (the Wi-Fi request times out after 8 s; the Mac's retry waits for the first), so a starting point's review or a new loop isn't reported lost while the Mac is still working.
- **Protocol, additive:** `PhoneStartingReview.removed` (what was taken out before anything was copied, paths inside the starting point's repo), so the phone's review card says it as the Mac's does.
- **Fixtures:** `demo/catalog.json` is generated from the real templates and featured starting points; the demo's Today has roles and one sub-loop; the fixtures' Mac makes loops, reviews starting points and saves charters.

## Addendum (phase C, 2026-10-31): the work viewer
- **`work:view` and `work:point` are reads with a context of their own** (`src/phone/work-view.ts`), not the meeting stage's: the stage follows the live meeting and keeps six pictures, and a phone browsing a deck must not move what a meeting shows. B: reuse `StageImages` with a fake stage event (simpler, but a browse during a meeting evicts the meeting's pictures and races its "newest stage wins"). C: render on the phone from HTML (decision 5 above).
- **One full-page shot per version, cut into pages and parts on request.** B: a shot per page (more browser work; a long page renders five times). C: pre-render every part for both routes (wasted work for pieces nobody opens).
- **Through Connect a page comes in strips of ≤ 30 KB, on the Wi-Fi in one part of ≤ 200 KB.** B: one smaller, blurrier picture per page through Connect (unreadable text at 30 KB). C: pages only on the Wi-Fi (not parity).
- **Pointing is a live call; a note made from it may wait.** `work:point` answers the anchor from the shot's element map, refused for a version the phone no longer has. With the Mac asleep on a cached view, the phone sends the page and how far down instead (no selector). B: send the element map with each part so the phone points offline (too big for a 64 KB receipt). C: no pointing outside meetings.
- **Shelf thumbnails come from the same shots,** made in the background when a loop snapshot is built (ten newest, 140 KB per loop), kept in the loop's ignored `.inloop/phone-view/`. B: no thumbnails (an icon per kind). C: render them all synchronously in the snapshot (a slow first snapshot).
- Fixed on the way: `sips` ignores a crop that ends exactly at the picture's bottom and returns the whole picture; `sipsCrop` stops a pixel short (the stage had the same latent bug for the last window of a page).

## Addendum D: the You tab (2026-10-31)
The You tab is Settings on the iPhone: a pine header with your name, the Mac it works with and this iPhone's nickname (renamed in place; "On your Mac it's called …" when the Mac renamed it), then About me, What Claude remembers (edit, swipe to forget with Undo, a switch per loop to keep it to itself), Voice (for meetings on the Mac), Your Mac (Connect, the phones on that Mac, Unpair) and About (version, privacy, the Fraunces licence). Row icons are drawn with the Mac sidebar's pen (`SettingsGlyphs.swift`), in soft sage tiles.

**Where Settings edits wait.** `parityQueueable` said they may wait for a sleeping Mac, but the notes' outbox only took `queueable`, and nothing held them.
1. **A: an outbox of their own** (`Outbox(accepts: parityQueueable)`, in `SettingsEdits.swift`), drained with the notes' one whenever the Mac answers on the Wi-Fi or through Connect. Screens show the edit applied to the last snapshot (`SettingsSnapshot.apply`, shared with the fixture Mac) with "Waiting for your Mac" until the Mac's new snapshot has it.
2. **B: the notes' outbox.** Today would list a voice change as feedback for a loop.
3. **C: Connect's mailbox too** (`PhoneMethod.durable`). Then `ask` from other screens would see a relayed write as "not delivered" and could send it twice; left for when every screen writes through an outbox. So while the Mac sleeps behind Connect, a Settings edit waits on the phone, not in the relay.

**About me conflicts.** A second edit made before the first reached the Mac replaces it, from the same revision. If the Mac refuses one (About me changed there since), the phone keeps the words and shows the Mac's message with what the Mac has now, and the person picks "Keep mine" (sent again from the Mac's revision) or "Use the Mac's". Leaving the screen with changes saves them, as Notes does.

**Connect on this iPhone.** The Mac's own Connect switch stays on the Mac. You › Your Mac has this iPhone's: off leaves Connect here (it reaches the Mac on its Wi-Fi only); on opens the scanner for a code from the Mac. B: status only (the person can't fix it from the phone). C: hide it (the old Settings sheet's "Away from home" line had no way to act).

## Addendum: the tracks together (preview v5, 2026-11-01)
Phases A–D and ios-today (Today redesigned, on preview v4) were built apart; preview v5 joins them.

- **Today's New loop opens the Loops tab's sheet over Today**, and the loop it makes opens on Today's own stack. B: switch to the Loops tab and open New loop there (the person lands somewhere other than where they tapped). C: a second, smaller New loop for Today (two flows to keep in step).
- **Moodboards on Today switches to the Moodboard tab; a saved tile opens the board it went to**, or the inbox while Claude is still sorting it. B: tiles open nothing (ios-today's placeholder). C: push the board onto Today's stack (the same board then lives in two tabs' histories).
- **Today has no gear.** The old Settings sheet (which Mac, Connect, Unpair, this iPhone's name) duplicated You › Your Mac, so it is gone, and anything that asked for it (`AppModel.settingsOpen`, `INLOOP_SHOW=settings`) now switches to the You tab. Today's top bar is the date, "Today" and Save to moodboard. B: keep the gear and point it at the You tab (two ways to one place, and a gear on Today reads as "Today's settings"). C: keep the sheet (two Settings that drift apart).
- **The loop page keeps "Save to its moodboard"** (ADR-057's third door, on ios-today's old `LoopView`, which phase C replaced) as a pin in its bar, white on the pine header and pine once it scrolls. B: a full-width button above Tell Claude (the page's foot is already the composer). C: leave it out (loses a door the share sheet's users expect).
- **What New loop or a charter edit couldn't save shows on the loop page** (`CharterNotes`, which only B's stand-in page showed), as a dismissable line above the segments.
- **Names that collided** once the tracks met were renamed in the tracks' files; Today's kept theirs: `LoopHeroField`, `YouHeroField`, `PineFieldButtonStyle`, `ChipFlowLayout`, `LoopsTabCard`, `LoopsTabMonogram`, `LoopGlyphTile`.
- `ios/UITests/TodayWiringTests.swift` taps Today's New loop, Moodboards and a loop card on the fixture Mac.
