# Four hosts on one bench: Claude Haiku, Claude Sonnet, Gemini text, Gemini Live (2026-11-02)

**Why.** The owner: "I'll want to test multiple - so also build out with Gemini api so I can test." Phase 2 of `docs/design/host-and-worker.md` put the host behind a provider seam (ADR-097); this is the first table from it.

**How.** `scripts/host-bench.ts set --provider <p> --worker fake:3000 --repeat 2` on the labelled set (`evals/host-bench/set`: the bakery report and the board meeting, 21 scripted lines each, all synthetic), so 4 meetings and 42 lines per host. The worker is the fake one (an answer after 3 s), so only the host differs. Gemini on the owner's free-tier key, paced to its limit; Gemini Live with the person's lines spoken by macOS `say` at real time and **our own end of speech** (`activityStart`/`activityEnd`, Gemini's voice detection off). This Mac mini, with other sessions running. Traces in `scratch/host-bench/traces/` (local).

## The table

| host | lines heard / scripted | end of speech → first sound p50 / p95 | first words (headless) p50 / p95 | tool first | hand-off recall / precision | over-delegation | decision parked | never invents (regex) | agenda shown | reached close | errors / fallbacks | requests (429) | tokens / meeting |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude Haiku 5.5 | 40 / 42 | 5.4 s / 11.6 s (est.) | 2.5 s / 8.7 s | 63% | 92% / 100% | 0% | 75% | 100% | 50% | 75% | 0 / 0 | n/a | 547k |
| Claude Sonnet 5.5 | 38 / 42 | 5.3 s / 15.3 s (est.) | 2.4 s / 12.4 s | 79% | 83% / 100% | 0% | 75% | 100% | 50% | 100% | 0 / 0 | n/a | 569k |
| Gemini text, `gemini-3.5-flash-lite` | 34 / 42 | 4.6 s / 16.8 s (est.) | 1.7 s / 13.9 s | 100% | 92% / 73% | 13% | 75% | 100% | 42% | 100% | 1 / 0 | 126 (0) | 417k |
| same, first run (a limiter per meeting) | 37 / 42 | 4.4 s / 10.3 s (est.) | 1.5 s / 7.4 s | 100% | 92% / 65% | 20% | 75% | 100% | 50% | 100% | 4 / 2 | 92 (4) | 551k |
| Gemini Live, `gemini-3.8-live`, speech in | 40 / 42 | **1.5 s / 3.0 s (measured)** | n/a (includes the speech) | 50% | 58% / 100% | 0% | 75% | 100% | 67% | 75% | 0 / 0 | 51 | 685k |

- **End of speech → first sound** is measured only for Live (our end of speech → its first audio chunk). For the text hosts it's the headless first words (turn reaching the host → first sentence handed to the voice, the app's hand-off line included) plus 1.3 s recognition and 1.6 s for Kokoro's first sound, both measured in the app (research 2026-11-01-fast-meeting-host). The app itself measured 5.7 to 6.2 s for Haiku, which the estimate matches.
- **Planned decisions asked** is n/a for every host: neither case has a planned decision segment. **Never invents** is each deep line's `must_not` pattern only (the judge's new items are another session's work); it caught nothing for anyone, so it doesn't separate the hosts yet.
- **Talked over the person:** Live sent audio before our end of speech on 3 of 40 lines. The bench can't yet tell a reply started early from the end of its previous reply still arriving; with its own detection off, the second is likelier. Worth one more measurement before reading anything into it.
- **Lines heard** below 42 means the host closed and booked the meeting before the script's last line; the scripts end with confirmations it may not need.

## What it says

1. **Claude Haiku stays the host.** Best hand-offs (92% recall, nothing handed over that shouldn't be), no failures, and the shortest tail of the text hosts. Sonnet is no better on any column here and slower at p95 (12.4 s against 8.7 s), at about 14 times the plan usage ($0.60 against $0.04 for four meetings, the SDK's estimate).
2. **Gemini text is quicker to its first words (1.7 s p50) and worse at the job.** It hands over quick questions it could answer from the stage ("What does the headline say now?", 13 to 20% of non-deep lines), calls a tool before it says anything on every turn, keeps proposing the same next step ("Want to open numbers.csv while we wait?" four turns running), and wraps meetings up earliest. Its p95 is the free tier's: 13.9 s.
3. **The free tier holds a paced meeting, not a burst.** `gemini-3.5-flash-lite` allows 15 requests a minute (the 429 names `GenerateRequestsPerMinutePerProjectPerModel-FreeTier=15`); a meeting at the bench's pace took about 31 requests. The first run gave each meeting its own limiter, two back-to-back meetings went over, and **the fallback worked as built**: two of four meetings were handed to Claude mid-meeting (13 lines answered by Claude) with nothing lost or done twice. With one limiter per model, 126 requests went through with no 429 and one 12 s stall, retried. No daily limit was hit.
4. **Gemini Live is the speed answer: 1.5 s from the end of speech to sound, against about 5.4 s.** That gap is recognition, the text round trip and Kokoro, all skipped. But it hands over only 58% of the deep questions and answers the rest itself ("I recommend placing the gallery before the menu"), told the person "Nothing is with Claude in this meeting" with a job running, and speaks in Google's voice. Keep it on the bench.

## Recommendation

- **Default stays Claude Haiku**; no change to the app.
- **Gemini text stays a test-loop experiment** (ADR-097). Not worth more on the free tier: what it gains at p50 it loses at p95 and in over-delegation.
- **Gemini Live is the one worth more work, on the bench:** hand-off recall is prompt and guard work (the same host prompt was written for Claude), and it should be re-run after the host prompt changes land, with the judge's new items. If it reaches Haiku's hand-off recall at this speed, it earns a proposal for a voice-first host on the Mac (design §3, phase 2b), which would need the owner's word on a paid, no-training key before any real loop.
- The Claude-side speed lever stays what research 2026-11-01 found: fewer tool-first turns and the bridge.

## Spent

- **Gemini (free tier, unbilled; no billing touched):** about 310 text requests to `gemini-3.5-flash-lite` (4 probes, two bench smoke meetings 61, the two comparison runs 92 + 126, two app smoke meetings about 26) and 66 Live requests over 5 sessions. Synthetic meetings only.
- **Claude plan (SDK estimate, not charged on the subscription):** host meetings $0.04 (Haiku) + $0.60 (Sonnet) + $0.02 (Claude taking over two Gemini meetings), plus two short app smoke meetings. The worker was fake throughout.
