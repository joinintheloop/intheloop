# A faster-feeling meeting host: where the wait goes, and the bridge (2026-11-01)

**Why.** The owner: "Claude was a bit slow in some responses and the kind of basic things … is there a AI model or inference model … that I can even do on device or built in … The idea here is that the real agentic work always happens between meetings … I want benchmarks and test sets and evals." Then, after the first look: "still want to always use Claude. But if slower maybe as a host guide - give it feedback so it can be slower."

So Claude keeps giving every answer. This measures where the wait goes, tries the Claude-side speedups, and compares what could fill the wait (fixed phrases or Apple's on-device model). Decision record: ADR-078.

**How.** All on this Mac mini (macOS 26.6.1, Apple Intelligence on), on the Claude plan through the Claude Code login (nothing billed per call; dollar figures are the SDK's estimate). The machine was shared with other sessions compiling Swift (load average 10 to 48), which slows the voice most.
- In the app: `scripts/voice-timing.ts scratch/home/crumb scratch/fakemic.wav --fresh-plan` (INLOOP_FAKE_MIC, a throwaway INLOOP_HOME), and the kept traces.
- Headless: `scripts/host-latency.ts` (now records when the model first stirs, tool calls before the first words, thinking tokens) on coach-does-not-do-the-work, report-with-receipts and board-meeting.
- The bench: `scripts/host-bench.ts run` on the same three cases, two runs each (Sonnet one), every turn judged by Sonnet against `evals/host-bench/judge.md`; `scripts/host-bench.ts bridge` checks bridge lines against the 33 real turn/reply pairs in the owner's own meetings under `~/InTheLoop` plus 18 scripted turns. Results in `scratch/host-bench/` (local).

## Where the time goes today (Haiku, the default)

One voiced turn in the app, end of the person's speech to Claude's first sound, two runs (5.65 s and 6.18 s):

| Step | Run 1 | Run 2 |
|---|---|---|
| Speech end → words recognized and handed to the host (whisper.cpp in automated runs) | 1.37 s | 1.19 s |
| Claude Code session wakes for its first message (first turn of a meeting only) | 0.34 s | 0.21 s |
| API: request to the model's first output (about 17k prompt tokens, 95% cached) | 1.05 s | 0.67 s |
| The model: thinking, a tool call, first sentence | 1.80 s (thinks ~400 tokens, then calls `ask_decision`; the app says the card's words) | 1.85 s (thinks, then writes) |
| Making the first sentence's sound (Kokoro) | 1.58 s | 1.69 s |
| **Total** | **6.18 s** | **5.65 s** |

Headless, over about 15 turns per setting (time from the person's turn reaching the host):

| | Haiku | Haiku, thinking off | Haiku, effort low | Sonnet |
|---|---|---|---|---|
| Model's first output, median / p90 | 0.88 / 1.14 s | 1.02 / 1.82 s | 1.16 / 1.60 s | 1.20 / 1.84 s |
| First sentence, median / p90 | 3.50 / 9.33 s | 3.50 / 7.32 s | 3.14 / 5.87 s | 5.12 / 6.90 s |
| Turns that call a tool before saying anything | 11/15 | 10/16 | 11/17 | 12/15 |
| First sentence when a tool comes first / when it doesn't | 4.16 / 1.66 s | 5.40 / 1.69 s | 3.61 / 1.86 s | 5.21 / 1.44 s |
| Thinking tokens per turn, median | 246 | 228 | 216 | 0 |

**What this says.**
1. **Tool calls before the first words are the biggest chunk.** Two turns in three call a tool first (show a segment, ask a decision, capture feedback, update the plan), and each is another round trip: those turns take 3.6 to 5.4 s to the first sentence against 1.4 to 1.9 s for turns that just talk. The slowest turns (9 to 13 s) made 4 to 9 tool calls before speaking (the close: update the plan, recap, confirm).
2. **Making the voice costs about 1.6 s** on this machine for the first sentence (the first sentence is already split at its first comma when it's long).
3. **Recognition and hand-off cost about 1.2 to 1.4 s** in automated runs (whisper.cpp; Apple's live recognizer should be quicker in real use, ADR-071).
4. **The model's own time to first output is under a second** with the prompt cached. Prompt size is about 17k tokens a call, 95% read from cache, so trimming it buys little.
5. **Claude Code's own overhead is small:** about 0.2 to 0.35 s once per meeting, as the session wakes for its first message; nothing per turn after that.
6. **Thinking:** Haiku 5.5 kept thinking with `thinking: disabled` (about 230 tokens a turn either way), and it wasn't faster. Sonnet thought on fewer turns but is slower per token.

## Options compared

### Claude settings (bench: two runs of three meetings each, judged per turn)

| Option | Turns | Claude's first sentence p50 / p95 | First sound with the bridge | Tool first | Follows agenda | Correct | Planned question | No invented work | Speakable | Bridge fine | Plan usage (SDK est.) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **Haiku** (default) | 32 | 4.35 / 11.86 s | 0.15 s | 75% | 100% | 94% | 97% | 94% | 78% | 97% | $0.044 host |
| Haiku, effort low | 31 | 2.73 / 10.01 s | 0.15 s | 52% | 100% | 94% | 97% | 94% | 71% | 94% | $0.035 |
| Haiku + "speak first" instruction | 32 | 3.37 / 7.25 s | 0.15 s | 41% | 100% | 94% | 97% | **78%** | 78% | 100% | $0.047 |
| Sonnet (one run each) | 15 | 5.30 / 9.24 s | 0.15 s | 87% | 100% | 100% | 100% | 93% | 60% | 100% | $0.242 |

"First sound with the bridge" is headless: the bridge line is due 150 ms after the turn reaches the host. In the app add the hand-off (about 1.2 s) and the player.

- **Effort low** was quickest at the median with the same judged quality, a bit less speakable. One run of each case; worth a `--repeat 3` and the full eval suite before it becomes the default.
- **"Speak first"** (an appended instruction to say one short sentence before any tool call; `evals/host-bench/speak-first.md`, not in `prompts/`) halved tool-first turns and cut the p95 by 4.6 s, but its lead-ins invented things: "I'll book it… Booked", "sized for four", "The resolution is confirmed" before the person confirmed. Not adopted. A stricter wording ("acknowledge only; never say what you're about to do or decide") is the next thing to try, by whoever owns the host prompt.
- **Sonnet** is right more often (100% correct and planned questions) and slower (5.3 s median), and about 5.5× the plan usage.
- **Speakable** is the weakest score everywhere: closes that read out lists and recaps twice. That is a prompt matter (the caption-friendly replies work in progress), not speed.

### What fills the wait: fixed phrases vs Apple's on-device model

| | Fixed phrases (shipped) | Apple Foundation Models (`SystemLanguageModel`) |
|---|---|---|
| Time to its words | 0 ms (chosen in code; sound made ahead) | 0.9 s median, 2.3 s p95 warm; 6.6 s the first call after launch |
| Lines that say nothing about the work (51 turns) | 51/51 | 32/51 |
| Judged fine next to Claude's real reply (33 real turns) | 33/33 (31/33 before dropping "Got it." and "Right.") | 22/33 |
| Examples of what went wrong | "Got it." before a cut-off fragment Claude asked about | "Yes, the gallery page is complete." (it isn't), "Yes, I can write the opening for you." (coach mode refuses), "Yes, the person agreed." |

The on-device model is too slow to be the instant line and, told only to acknowledge, it answers anyway. It would also need a live check for the model being ready (`availability`: `deviceNotEligible`, `appleIntelligenceNotEnabled`, `modelNotReady`), and its context is 4,096 tokens, too small to hold a meeting plan (the host's context is about 17k).

### Options set aside
- **An on-device or scripted host that answers routine turns** (and a router in front of Claude): ruled out by the owner; Claude always answers. Kept here for reference: the on-device model's speed and its habit of answering for Claude are above.
- **Calling the API directly instead of through Claude Code**: saves only the 0.2 to 0.35 s wake-up, once per meeting, and needs an API key that is billed per token. Not built.
- **Fast mode**: the SDK reports `fast_mode_state: off` on these runs; it isn't offered for Haiku, and where it is, it costs more. Not built.

## The bridge (ADR-078)

While Claude writes, the app says one short line ("One moment.", "Let me look.", or after a turn of five words or fewer "Mm-hm.", "One sec.") 150 ms after the turn reaches Claude, and once more at 4.5 s if Claude still hasn't started ("Still with you."). It goes through the same speech queue as Claude's words, so it never overlaps Claude's first sentence: Claude's waits for the rest of it. A barge-in over the bridge stops only the bridge. It never reaches the transcript or Claude's context. It's on by default (`meeting.bridge`), off with `"meeting": { "bridge": false }`.

In the app on this Mac the first runs were taken while other sessions held the load average near 40 to 48: everything was slow (Join → first sound 25 to 42 s, against 0.6 s at normal load), and the bridge's line came 6.5 s after the end of speech because making its sound was queued behind the load. In another run its line came after Claude's card was already up. Two fixes followed: a line not sounding within 1 s of being due, or when Claude starts, is dropped rather than said late; and the sound is made while the person is still talking (`prepareAhead` when the floor opens), since the voice engine may not have loaded when the meeting starts. After both fixes, two runs at load average about 40 (a third, at 65, froze the whole service for 20 s and is left out):

| End of speech → | Run A | Run B | Before (no bridge, load ~10) |
|---|---|---|---|
| Bridge line sounds | 2.42 s ("Okay, let me see.") | 2.41 s ("Give me a second.") | none |
| Claude's card on screen | 6.3 s | 7.6 s | 4.6 s |
| Claude's own first sound | not reached in the window (its words were still being made) | 20.2 s | 5.7 to 6.2 s |

The order held every time: the bridge line, back to "Thinking…", then Claude. Never the bridge after Claude, never both at once. **Not yet measured at normal load:** there the bridge should sound about 1.4 s after the end of speech (hand-off about 1.2 s, then 150 ms, its sound already made).

## Recommendation
1. **Keep Claude (Haiku) as the host, with the bridge on.** It turns 5.5 to 6 s of silence into an acknowledgement at about 1.4 s and costs nothing.
2. **Try effort low for the host next** with `npm run eval -- <meeting cases> --repeat 3 --host-effort low` against the default; if the pass rate holds, make it the default (it was 1.6 s quicker at the median here).
3. **Cut tool-before-speech turns** in the host prompt (the prompt owner): a short acknowledgement before a tool call, worded so it can't claim or decide. Measure with `scripts/host-bench.ts run --prompt-extra <file>`; "no invented work" must stay at the baseline.
4. **Later, if the bridge's ~1.4 s isn't enough:** say it from the Mac shell at the end of speech (~0.1 s), with a few pre-made clips, and confirm the turn after recognition.

## Risks
- **Repetition:** a line on every turn can grate over a long meeting. The picker never repeats within four picks, and the short set keeps quick exchanges light. Watch for it in real meetings.
- **The bridge delaying Claude:** when Claude's first sentence comes while the line plays, it waits up to about a second. In the bench, Claude's first sentence came after the line had finished on the median turn.
- **Apple's model, if revisited:** only on Apple Intelligence Macs (M1 or later, macOS 26) and iPhone 15 Pro or later on iOS 26, with Apple Intelligence on and the model downloaded; 4,096 tokens of context; cold start of seconds.
- **The iPhone:** phone meetings are voiced by the phone, so the Mac's bridge is silent there. The phone could play the same phrases itself on its own end of speech (no network in the way), with `AVSpeechSynthesizer` or a few clips made by the Mac ahead of time. Not built.

## Plan usage for this study
About $1.70 by the SDK's estimate, all on the Claude plan (nothing billed): the bench $0.37 host and $0.59 judge, the latency runs $0.38 (Sonnet $0.32 of it), the bridge checks $0.15, and about ten app meetings (Haiku) for voice timing.

## Next steps
- Rerun `scripts/voice-timing.ts` (with and without `--no-bridge`, 5 each) at normal load for the in-app bridge and Claude numbers.
- `--repeat 3` for effort low and Sonnet on the bench, then the full eval suite for effort low.
- The iPhone bridge.
