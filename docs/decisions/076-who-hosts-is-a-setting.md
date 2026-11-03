# 076: Who hosts meetings is a setting (Haiku by default, Sonnet one choice away)

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The host is the model in the meeting (`config.models.host`). It has been Haiku since ADR-016, and the 2026-10-31 comparison (`docs/brain/research/2026-10-31-host-model.md`) kept it there, with option C, "a setting", left for the owner. On the review page (Nov 1) he picked C: "let's make it adjustable -- C. also eval and test on speed".

The model was already a config value, read when a meeting starts, but nothing in the app could change it; only a hand edit of `~/InTheLoop/config.json` could.

## Options and choices
**What the setting offers.** (A) Two named choices, Haiku (fast, the default) and Sonnet (slower, sharper), with measured times in the help text. (B) Any model id, typed (power users only; a typo breaks every meeting). (C) Three choices with Opus (seconds slower per turn than Sonnet in a voice meeting, and far more plan usage, for a role that mostly follows a prepared plan). **A.** The list is `HOST_MODELS` in `src/core/host-model.ts`; the setting writes `models.host`, so a hand-edited id still runs and shows as neither choice, with a note.

**Where it lives on the Mac.** (A) Settings › Account, as a section under how In the Loop reaches Claude ("Who hosts your meetings"): it's about which Claude, next to the account that pays for it. (B) Audio and voice (closer to "how meetings sound", but that pane is already long, and the model isn't a sound). (C) A new Meetings pane (one more pane for one switch; the UI principles ask for fewer places). **A.** Not in the meeting's ⋯ menu: a session's model is fixed when it starts, and a mid-meeting switch would need the SDK's `setModel` and a story for what the new model has seen.

**Where it lives on the iPhone.** (A) You › Meetings on your Mac › **Who hosts**, its own short screen of two checked rows, shown only when the Mac's `settings` snapshot carries `voice.hosts`. (B) A section at the foot of You › Voice (one fewer row, but the Voice screen is about sound and the choice would be hidden under it). (C) Not on the phone (the brief asks for it). **A.**

**Protocol.** ADDITIVE, still PROTOCOL 2: `SettingsSnapshot.voice` gains optional `host` and `hosts`, and `voice:set` takes an optional `host` (one of `HOST_MODELS`). A new phone talking to an older Mac sees no `hosts` and offers nothing, so it never sends a `host` the old Mac's strict patch would refuse; an older phone ignores the new fields. No new capability name: the presence of `hosts` is the signal, which also works through Connect's cached documents.

**Per loop.** Not built. A loop has no settings sheet the person sees today (loop defaults come from templates; the charter is what the kickoff writes), so a per-loop choice would need new UI on both devices plus a rule for which wins. The cheap version, a `host` field in loop defaults that templates could set, would be invisible to the person. Revisit if someone wants Sonnet only for, say, board meetings; `LoopDefaultsSchema` is where it would go, read in `runMeeting` before `config.models.host`.

## Measured (see research/2026-11-01-host-model.md)
Over 16 meeting and presentation cases, 3 runs each: the same pass rate (40/48, 364/372 checks) for both; Sonnet a little clearer when presenting (clarity 7.6 vs 7.2, overall 9.3 vs 9.0). With streaming, first words after the person's turn: Haiku median 3.2 s (p90 6.3 s), Sonnet 5.0 s (p90 9.2 s). Sonnet's SDK estimate is about 6.5× Haiku's per meeting, on a similar token count. So Haiku stays the default, and the help text says "Haiku: answers in about 3 s. Sonnet: about 5 s, clearer on decisions. Uses more of your plan."

## Consequences
- The setting applies from the next meeting, on the Mac or the phone (phone meetings run on the Mac).
- Plan usage is still shown as the subscription's 5-hour and weekly windows; Sonnet uses more of them per meeting, which the help text says.
- `inloop eval --host <model>`, `scripts/host-latency.ts --host <model>` and `scripts/voice-timing.ts --host <model>` compare hosts without touching config.json.
