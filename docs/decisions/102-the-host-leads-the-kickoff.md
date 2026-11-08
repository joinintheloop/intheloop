# 102: The host leads the kickoff: the app walks the agenda, nudges once, hears short answers, and keeps the card on stage

- **Status:** accepted
- **Date:** 2026-11-08
- **Works with:** ADR-049 (nothing twice), ADR-055 (the kickoff), ADR-071 (one speaker at a time), ADR-078 (the bridge), ADR-099 (speak first, `Floor`)

## Context
The owner's first "Learn something" meeting (2026-11-08, `learn-claude-best-practices-fall-2026`, run `run_01m6ww495rf8b7d4gd7cpzacb2`): "host is not auto speaking, it's a bit weird", and "I liked the options being bottom row better than in chat". What the trace and `shell.log` show:

1. **Claude's voice was off.** `~/InTheLoop/config.json` has `voice.speak: false`, and the host's first turn after his click was told "Claude's voice is off". The welcome (06:04:37) was written, not said: no `play` until 06:06:32, when he pressed the line's play button; the next reply played the same way. A meeting with Claude's voice off is silent by design, so the "not speaking" was mostly this setting.
2. **Two short replies were thrown away.** At 06:06:23 and 06:06:29 the shell heard him (`utterance: 22 frames, 256 ms voiced` and `20 frames, 128 ms voiced`). The shell drops speech with under 350 ms voiced as a blip, and only lowers that to 190 ms while a decision card waits (`questionPending`). After a spoken question, a "yes" or "hello" (about 250–320 ms) was dropped.
3. **Nothing happened while he was quiet.** After the welcome's question the floor stayed open for two minutes with no prompt; he clicked Next.
4. **The agenda didn't move.** The host saved his answer and asked the next question in place, but never put the next part up: the stage sat on the role card while it asked about goals, and he moved it with Next twice and with "OK, what's next?".
5. **The role card's options were in the chat.** With the chat panel open (a natural place to be when Claude writes instead of speaking), the decision card moved into the chat as a plain list, without the role pictures.

Past lesson (ADR-099's amendments): prompt-only fixes for host behaviour failed evals; rules in the app held.

## Options
1. **Prompt-only:** tell the host to lead, show the next segment, and re-ask after silence. It can't see silence (it gets no turn while the person is quiet), and "show the next segment" is the instruction it already ignored.
2. **App rules, the host keeps the words** (chosen): the app moves the stage, keeps the clock, and decides when a short reply counts; the host is told exactly what happened and says the bridge and the question.
3. **The app says everything itself:** fixed lines for each kickoff part and each nudge. Steadier, but the kickoff is a conversation, and fixed lines can't use what the person just said.

## Choice
2:
- **The kickoff walks itself** (`kickoff-walk.ts`, `walkOn` in `host-tools.ts`): when a tool records the answer to the part on stage (`save_charter` parts for the opening, goals, look and details; the role or step pick or `set_role`; `save_standard`; `save_loop`; any charter save while one of the loop's own questions is up, or a pick on one of its question cards, ADR-103), the app puts up the next part nobody has seen, traces it as `stage.show` ("The app moved the kickoff on"), and the tool's result tells the host to bridge in a few words and ask it (for a decision, the app says its words when the host hasn't, then the host calls `ask_decision`). A part the person skipped with Next stays skipped. If the host already asked a question in this reply, only the charter card may follow (same card, another part lit); a card of its own waits and the host is told to show it after the answer. Live kickoffs only.
- **One nudge after a quiet question** (`nudge.ts`, `AppChannel`): when the floor opens after a line that ends on a question (within its last two sentences) or with a card up, a 20 s clock starts. Talking, a turn, a click, or a move resets it; muted or typing (the window sends `hold` with `meeting:floor`), away, or anything playing holds it. Then, once: after the host's own question the host gets a note (a `nudge` turn: no transcript line; `meeting.nudge` in the trace) to re-ask it more simply, offer example answers, or offer to move on; over a waiting card the app says "No rush. You can say one, like X or Y, or pick it on the card." No second nudge until the person acts. Not in a meeting the phone voices: the phone says Claude's words itself, and the floor opens on the Mac before it has finished (Codex review), so the clock would start mid-sentence. A "hearing" report holds until the window reports another floor, since a long answer's report is never refreshed (Codex review).
- **Short answers count after a spoken question:** `presence: listening` carries `question: true` when Claude's last line asked something or a card is up, and the Mac shell takes 190 ms voiced (not 350 ms) as a turn then (`Voice.answerWanted`).
- **The decision card stays on stage**, in the bottom row over the work, with the chat open too; the chat no longer carries a copy (`AskCard` lost `inChat`).

## Why
Each failure was one the app could see and the host couldn't: the stage, the clock, the mic. Moving the stage in the tool that records the answer keeps it in step with the words without a second round trip, and the host still writes the bridge from what was said. One nudge and a 20 s clock is a judgement call: long enough to think or read a card, short enough that nobody sits through two minutes; a second nudge would nag.

Not changed: Claude's voice being off stays the person's setting (Settings, the pre-join, the meeting's speaker button all save it). Whether turning it off in a meeting should last only that meeting is the owner's call.
