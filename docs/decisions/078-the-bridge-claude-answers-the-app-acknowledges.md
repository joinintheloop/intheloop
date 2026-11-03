# 078: The bridge: Claude gives every answer, the app says "One moment" while it writes

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner (Nov 1): "Claude was a bit slow in some responses and the kind of basic things … is there a AI model or inference model … that I can even do on device or built in, or just have like a very basic just kind of host running in the app so that the app is fast." Then, after the first look: "still want to always use Claude. But if slower maybe as a host guide - give it feedback so it can be slower."

So the brief became: Claude always answers. Something fast and local only gives feedback while Claude works, so a slower Claude feels fine, and it must never claim, answer or decide anything.

Measured on this Mac (`docs/brain/research/2026-11-01-fast-meeting-host.md`): end of speech to Claude's first sound is about 5.5 to 6.5 s in the app. Recognition and hand-off take about 1.2 to 1.4 s, the model 2 to 3.5 s (much of it a tool call made before the first words, which costs a second round trip), and making the first sentence's sound with Kokoro about 1.6 s. For the person, that whole wait was silence with a "Thinking…" line.

## Options and choices

**What says the bridge's words**
- A (chosen). Fixed, content-free phrases in code (`src/core/meeting/bridge.ts`): a dozen acknowledgements ("One moment.", "Let me look."), a shorter set after a turn of five words or fewer ("Mm-hm.", "One sec."), and a few "still" lines. Instant, and their sound is made ahead. On 33 real turns from the owner's meetings, the judge found every line fine next to the reply Claude actually gave (after two phrases, "Got it." and "Right.", were dropped for sounding like agreement before a fragment).
- B. Apple's on-device model (Foundation Models, `SystemLanguageModel`, macOS 26): 0.9 s to its first words at the median warm (2.3 s p95; the first call after launch 6.6 s), 4,096 tokens of context, and asked only to acknowledge it answered for Claude in 19 of 51 turns ("Yes, the gallery page is complete.", "Yes, I can write the opening for you."). Measured with `scripts/fm-bridge.swift`; not shipped.
- C. A router where the on-device model or scripted rules answer routine turns themselves. The owner ruled it out: Claude always answers.

**When it speaks**
- A (chosen). 150 ms after the person's turn reaches the host, if Claude hasn't started; once more at 4.5 s if Claude still hasn't ("Still with you."). Never for the person's own moves (Next, Back, a slide: the section's words play at once) or while Claude is still talking. A card answer gets a short one.
- B. Only when Claude is slow (say after 2 s). Silence for the first two seconds is what felt slow; a late line also lands nearer Claude's first words.
- C. From the Mac shell the instant speech ends (~100 ms, before recognition). Faster still, but the shell doesn't know yet if the sound was a turn or a blip, and Claude's voice (Kokoro) lives in the service. Next step if the first-sound number isn't enough.

**Not talking over Claude, and not being heard as the person**
- The bridge line goes through the same speech queue as Claude's sentences, so Claude's first sentence waits for the rest of it (a short line is about 0.6 to 1 s) instead of overlapping. The shell's echo handling treats it like any of Claude's speech, so the mic doesn't take it for the person.
- **Late is worse than nothing.** A bridge line that hasn't started sounding 1 s after it was due (its sound still being made on a busy Mac), or when Claude says or shows anything, is dropped. On a Mac at load 40 a line once sounded 6.5 s late and once after Claude's card had come up; that is what this rule prevents.
- A barge-in while only a bridge line plays stops just that line: Claude's reply, still being written, isn't cut. The person's new words go to Claude as their next turn, as they would during "Thinking…".
- Bridge lines don't reach the transcript or the host's context; they are shown as Claude's caption while they sound.

**Default**
- A (chosen). On (`meeting.bridge`, default true), off with `"meeting": { "bridge": false }` in config.json. The owner asked for it, and it changes only what's said while Claude writes. No Settings switch yet (the UI principles ask for fewer controls); add one if it's wanted.

## Claude-side speedups (settings, defaults unchanged)
- `meeting.hostThinking: "off"` passes `thinking: { type: 'disabled' }`. Haiku 5.5 still reported thinking tokens with it (it thinks anyway), and it was no faster, so the default stays `adaptive`.
- `effort.host` (unset by default) sets the host's effort. `low` was quicker to the first sentence (median 2.7 s vs 4.4 s over about 31 turns each) with the same judged quality but a little less speakable; one run each, so not yet the default.
- A "speak first" instruction (a short sentence before any tool call) cut tool-first turns from 75% to 41% and the p95 from 11.9 s to 7.3 s, but its lead-ins invented things ("I'll book it", "sized for four"): judged "no invented work" fell from 94% to 78%. Not adopted; the prompt owner can try a stricter wording through `scripts/host-bench.ts --prompt-extra`.

## Consequences
- `scripts/host-bench.ts` (run, bridge, compare) and `evals/host-bench/judge.md` measure time to the first sound and to Claude's first sentence separately, judge each turn, and check bridge lines against real replies. `inloop eval --host-thinking/--host-effort` and `scripts/host-latency.ts --thinking/--effort` compare the Claude settings; `scripts/voice-timing.ts` prints the bridge line's time and Claude's own first words, and takes `--no-bridge`.
- Phone meetings: the Mac doesn't speak for them, so the bridge is silent there. The iPhone could play the same phrases itself on its end of speech (with `AVSpeechSynthesizer` or a few pre-made clips) without a network round trip; not built.
- No stored data changes; config gains three optional fields with defaults.
