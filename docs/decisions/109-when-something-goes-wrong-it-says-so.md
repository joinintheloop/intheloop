# 109: When something goes wrong it says so, and the work picks up again

- **Status:** accepted
- **Date:** 2026-11-10
- **Works with:** ADR-002 (auth), ADR-021 (the person's own Claude Code), ADR-093 (background jobs), ADR-097 (host providers)

## Context
A ship-readiness review on 2026-11-10 walked the four normal flows (first launch to first meeting, the meeting, between meetings, the installed app) by reading the code end to end. The happy path held. Slightly off it, the app went quiet or said something untrue:
- A build cut off by ⌘Q, a crash or a service restart never started again. Its state lived in memory (`lastBuild`), so Home said "Waiting to build" for good.
- Claude Code's own message about a failed request (usage limit, no credit, signed out) arrived as an assistant message and was spoken as Claude's line, every turn. A host that died jumped to "That's a wrap".
- A choice or confirm card answered in other words stayed up with its ask gone; a click on it locked every button on "Sending…".
- Onboarding reached "You're set" with Claude not connected, and a loop made without Apple's command line tools was left half-made, blocking every retry.
- ⌘Q ended a meeting or a build with no prompt; closing the window left the meeting running with no window.

## Options
1. **Fix each message where it's shown.** Cheapest, but the two real gaps (a build's state not surviving a restart, a host failure having no path out of the meeting) stay.
2. **Keep state where it survives, and give every failure one way to the person** (chosen).
3. **A supervisor process for builds**, separate from the service. It would survive a service crash, but it's a second long-lived process to ship and it still needs the same record on disk.

## Choice
2.
- **Builds:** `~/InTheLoop/.builds.json` (`BuildLedger`) records each loop's build as building, paused, failed (with why) or done. At launch the service restarts builds left at building or paused, one at a time. A build that finished its step isn't restarted (a small-step loop leaves tasks open on purpose), and one that failed waits for Try again, which Home's hero now has. Reaching the turn or spend limit with work to show counts as ready.
- **The host:** a Claude assistant message carrying `error` becomes a host `error` event, never words. The session closes the meeting and returns `hostFailed`; the service sends the window's existing `error` event, so the stage shows "The meeting stopped", the plain reason and Try again. A host process that dies mid-meeting takes the same path.
- **Cards:** an ask that resolves without a pick sends `answered` with no text, so the card comes down; a click for an ask that has moved on does the same.
- **First run:** `claudeBlock()` names what's missing (install, connect, sign in) and is checked at the Connect step, the last step and the pre-join. Making a loop removes its folder on any failure.
- **The shell:** quitting in a meeting or under a build asks; closing the window on a meeting leaves it; the Mac is kept awake while Claude builds; one copy of the app runs per home.

## Why
Each of these is one place a non-technical person stops trusting the app: it said it was working and wasn't. The ledger is a file rather than a field in each loop's `sessions.json` because it's the app's bookkeeping, not the loop's history, and shouldn't be committed with it. Revisit option 3 if builds need to outlive the app being closed.
