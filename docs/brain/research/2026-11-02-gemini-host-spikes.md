# Gemini as a meeting host: first spikes (2026-11-02)

**Why.** The owner: "I'll want to test multiple - so also build out with Gemini api so I can test." Claude stays the brain for real work; only the host is up for comparison. Design: `docs/design/host-and-worker.md` (the full tables are in its section 7).

**How.** `scripts/spikes/` on this Mac mini: a lean host prompt and five tools (`show_segment`, `capture_feedback`, `ask_decision`, `delegate`, `check_pending`) on a synthetic meeting (Little Box Meals, from the `board-meeting` eval case), seven turns. The free-tier key from the Keychain, never logged. Synthetic only, because the free tier lets Google use prompts to improve its products.

## What we found
- **Gemini Live (`gemini-3.8-live`, native audio out) is the fast one:** socket open 0.12 s, setup 0.35 s, first audio **1.2 s** after the end of speech (p95 2.2 s) when our own end-of-speech drives `activityEnd`; it delegated the deep question 4 of 4 times it heard it whole. The app today: 5.7 to 6.2 s.
- **Gemini's own voice detection cuts people off:** it answered "What does one" and "Sorry." in 4 of 6 spoken turns. Our shell's detector must decide when a turn ends.
- **Gemini text, free tier:** `gemini-3.5-flash-lite` first words 1.7 s median but 20 s at p95 (the free tier's tail), delegated 6 of 6 deep turns, asked the planned decision 0 of 3. `gemini-3.8-flash` allows 20 requests a day on this key and answered 503 "high demand" before that; `gemini-3.7-flash` shares its quota; `gemini-3.5-flash` is 5 a minute and came back empty on 3 turns when thinking used the output cap.
- **Quality to work on, whatever the provider:** narrating the screen, moving the agenda on unasked, and once reading its own tool call aloud as markdown (Live).
- **Claude, same lean host:** not measured; Claude Code requests from the session that ran these hung at `requesting`. The script is committed for Phase 3. Baseline stays `2026-11-01-fast-meeting-host.md`.

## Cost
Nothing billed: the Gemini key is on an unbilled project (free tier), and no billing or paid API was touched. About 120 Gemini text requests and 25 Live sessions.
