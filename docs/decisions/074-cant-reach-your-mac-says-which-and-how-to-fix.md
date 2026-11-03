# 074: "Can't reach your Mac" says which case it is, and what fixes it

- **Status:** accepted
- **Date:** 2026-11-01

## Context
On the review card for "With the Mac offline, a loop says so in one line instead of a greyed Meet now", the owner (Nov 1): "Make it clear -- and how to fix. So is the computer offline? need to be on same wifi? remind that In the Loop runs locally from your computer, etc."

The phone said "Jack's Mac mini is asleep or away", "isn't answering", or "Meet now comes back when your Mac does", whatever the reason. It knows more than that: whether Connect is on and whether its relay answered (and when the Mac was last heard from), the phone's own network (NWPathMonitor: Wi-Fi, mobile data, none), and whether iOS refused to let it look on the local network. It didn't know whether the Mac was asleep or In the Loop was closed: on the Wi-Fi both look like silence.

## Options and choices
**Where the diagnosis lives.** (A) A pure function in InLoopKit, `Reach.diagnose(facts) → cause`, and `ReachAdvice` for the words (headline, a short fix, the detail, the fix button, a four-item checklist with what's known marked), unit-tested; the app gathers the facts. (B) Each screen works it out from `AppState.Connection` as before (five places, already drifting apart). (C) A new `OfflineReason` per case in the reducer (mixes what the Mac said with what the phone's radio says; every `switch` on it changes). **A.**

**Telling asleep from closed on the Wi-Fi.** (A) The Mac says so on its way out, ADDITIVE: a `mac-away` event (`why: sleep | quit`) on the event stream. The Mac app's shell watches `NSWorkspace.willSleep/didWake` and calls `mac:power` on its service; `PhoneHost.power` sends `mac-away` and, with Connect on, marks the Mac asleep in the relay at once (and awake again on wake) instead of after 2.5 missed heartbeats (up to 25 minutes). Quitting sends `quit` from `PhoneHost.stop`. The phone keeps it as `AppState.macAway` until the Mac answers again. (B) Infer it (a Mac on Bonjour but not answering): Bonjour goes when the app quits too, so it can't tell. (C) Say "asleep or closed" always. **A.** An older Mac never says, and the phone falls back to "isn't answering" with the checklist; an older phone reads the event as nothing.

**Order of causes** (most certain first): the relay says asleep (unless the Mac said it quit) → the phone has no network → the Mac's own word (closed, or went to sleep) → Local Network refused → Connect on and the relay didn't answer → Connect off and not on a Wi-Fi → on a Wi-Fi and nothing answered → unknown.

**Local Network permission.** (A) Read it off the Bonjour browse the phone already does: iOS answers `kDNSServiceErr_PolicyDenied` when it's off, so the phone stops waiting and says so, with Open Settings. (B) Ask with a dedicated probe connection (another request, the same answer). (C) Leave it to the checklist. **A.**

**The design.** (A) One calm line where the app says it today (Today's connection line, a loop's freshness line, under where Meet now would be on Today's hero and a loop's header, New loop's note and its waiting screen, the You tab's row) that opens one small sheet, "Can't reach Jack's Mac mini": the likely cause first, the fix as a button where there is one (Open Settings; Turn on Connect, which opens You › Your Mac inside the sheet), Try again, the four-item checklist, and the reminder that In the Loop runs on the Mac and that notes and saves wait on the phone. (B) A banner across every screen (louder than ui-principles' "calm by default"). (C) The words inline with no sheet (no room for the checklist on a card). **A.** Queued notes say the case too ("Waiting on this iPhone · Jack's Mac mini is asleep").

**Network changes.** When NWPathMonitor says the phone came back online while the Mac was out of reach, the phone looks again at once instead of at its next retry (up to 30 s).

## Notes
- Fixtures: `INLOOP_MAC=asleep|slept|closed|nolocal|cellular|nonet|unknown` and `INLOOP_CONNECT=asleep|norelay`; `INLOOP_SHOW=reach` opens the sheet over Today. `ios/UITests/ReachSheetTests.swift` opens the sheet in each case.
- `macAway` is only cleared when the Mac answers, so a phone that never reconnects after a quit keeps saying "closed" even if the app has since reopened and the Mac gone to sleep. The checklist still lists both.

**Protocol:** ADDITIVE. A new event type `mac-away` `{ why }` and a new stdio method `mac:power` between the Mac app's shell and its service. Still PROTOCOL 2. **Data model:** none on disk; the relay's existing `awake` and `lastSeen` fields are written at sleep and wake as well as on the heartbeat.
