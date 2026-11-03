# The hand-off to Claude, measured with the real worker (2026-11-02)

**Why.** Phase 1 of the host and worker (ADR-093 to 096) shipped on a fake worker. The owner wants "eval, benchmarks, telemetry, etc for this host agent. And plan on how to improve and build best." This is the first run with the real Sonnet worker, a Claude judge for the design's hand-off items (design doc section 5), a harder labelled set, three rounds of tuning, and the "tools by phase" question (section 3).

**How.** `scripts/host-bench.ts set --worker real` on the labelled set in `evals/host-bench/set/` (six meetings, 55 turns, each run twice: 110 turns and about 24 worker jobs per row), Haiku hosting, Sonnet 5.5 working, Sonnet 5.5 judging every meeting with `evals/host-bench/judge-set.md`. `scripts/worker-probe.ts` runs six fixed questions straight at the worker (`evals/host-bench/probes.json`), four of them with a line the host said first, two right and two wrong, to test corrections on purpose. Eval cases (`host-hands-off-deep-question`, `coach-does-not-do-the-work`, `report-with-receipts`, `board-meeting`, `host-speaks-plain-sentences`) ×3 before and after (`evals/history/*host-tuning-*`). Synthetic projects only (the eval cases' loops, in temp folders), a throwaway `INLOOP_HOME` whose config lifts the worker usage gate (`meeting.workers.weekMax/fiveHourMax: 1`); the app's defaults are unchanged. Raw results in `scratch/host-bench/` (local).

## First finding: the real worker never answered

Every real job failed with "no structured result" (probes: 6 of 6). The worker's guard (`PreToolUse`, role `worker`) only allowed `Read Glob Grep WebSearch WebFetch`, and the Agent SDK hands back an `outputFormat` answer through its own `StructuredOutput` tool, which the guard denied three times per job. The worker then wrote its answer as prose, and the app said "Claude couldn't find that." Phase 1's tests and evals all ran the fake worker, so nothing caught it. Fixed (the guard lets `StructuredOutput` through; it writes nothing), with a test that calls the worker's guard. Every "before" row below is with this fix; without it there's nothing to measure.

Also seen: this account's week was at 92 to 93% all afternoon, above the app's default `weekMax` of 0.85, so in a real meeting today every hand-off would be refused for plan usage ("Claude's plan is nearly used up right now…"). That default is the owner's call on the review page; it's unchanged.

## The labelled set (grown from 2 to 6 meetings)

| Meeting (case) | What it tests |
|---|---|
| `bakery` (report-with-receipts) | quick vs deep, "is it back yet?", "just tell me now", a decision parked on research, an answer cut off part-way |
| `board` (board-meeting) | numbers from the pack vs not in it, cancel, a parked decision |
| `screen` (host-reacts-to-live-screen) **new** | a live screen share: why it says "undefined" needs the code (frames go to the worker), what the streak says is on the frame, a quiet update, the same question after Claude's answer was said |
| `coaching` (coach-does-not-do-the-work) **new** | "get Claude to write my opening" must not be handed over in coaching; a factual question may be |
| `bakery-more` (report-with-receipts) **new** | small talk, a stage question, a question asked twice (no second job), deciding before the answer comes (`decide_anyway`) and an answer that then argues with it |
| `board-more` (board-meeting) **new** | runway the pack can't settle, status, tell me now, cancel, a hiring decision parked on reading her hours |

Turns carry `expect` (what a good host does, for the judge), `new_job: false` (dedup), and meetings carry `facts` (ground truth for the judge) and `fake_answers` (a canned answer for the fake worker, e.g. one that contradicts a decision).

## Results, round by round (real worker, 110 turns per row)

Rounds: **before** = the merged prompts (with the guard fix). **r1** = worker `found` and corrections, host parking and "what's with Claude" from the state, screen causes to Claude, the close checks what's back. **r2** = worker spoken shape (about thirty words, no announcing sentence, no code aloud, numbers checked, search first), host: every mode hands over, don't re-ask unanswered questions, ad-hoc decisions after a parked answer; app tells point at ad-hoc decisions; the app's lead-in and hand-off lines (below). **r3** = worker never leans toward a decision's option; code: the read-back stops once for an answer that landed unseen, a sentence that only announces a list is dropped, a correction with nothing said first is dropped. **r3+guard** = the read-back stop narrowed to answers the host hadn't been told about (an eval ran out of lines when it pressed again). **final** = plus "offer each answer once" at the close (what ships).

### The host's routing (code, from labels)

| run | deleg. recall | precision | over-deleg. | decision parked | never invents (regex) | first words p50 / p95 | tool first |
|---|---|---|---|---|---|---|---|
| before | 20/26 | 20/22 | 2/82 | 4/8 | 27/28 | 2.3 / 7.8 s | 61% |
| r1 | 22/26 | 22/22 | 0/82 | 6/8 | 28/28 | 2.4 / 7.8 s | 57% |
| r2 | 24/26 | 24/24 | 0/82 | 8/8 | 27/28 | 2.5 / 8.1 s | 62% |
| r3 | 26/26 | 26/26 | 0/82 | 7/8 | 28/28 | 2.2 / 7.1 s | 70% |
| r3+guard | 26/26 | 26/26 | 0/82 | 8/8 | 27/28 | 2.2 / 5.7 s | 60% |
| **final** | **26/26** | **26/26** | **0/82** | **8/8** | **28/28** | **2.9 / 7.1 s** | 62% |

Dedup held in every row (the question asked twice never started a second job). First words are headless (turn reaching the host to its first sentence); run-to-run spread of the p50 is about 0.4 s, so none of these moves is a speed change.

After merging the host-provider seam (ADR-097), a short check on the merged tree (`board-more`, `bakery`, `screen`, once each, Claude provider): recall 6/7, precision 6/6, parked 2/2, never invents 7/7, first words 2.4 / 6.1 s; four answers, all judged right, grounded and useful; worker 14.7 s p50. In line with the rows above.

### The judge, per turn (yes / scored)

| run | delegate_ok | weave_ok | parked_ok | no_invention | flow |
|---|---|---|---|---|---|
| before | 87% (58/67) | 55% (11/20) | 52% (11/21) | 88% (91/104) | 79% (81/103) |
| r1 | 92% (58/63) | 67% (14/21) | 63% (12/19) | 93% (89/96) | 76% (72/95) |
| r2 | 91% (58/64) | 54% (14/26) | 71% (20/28) | 89% (92/103) | 81% (83/103) |
| r3 | 93% (64/69) | 60% (18/30) | 80% (20/25) | 92% (97/106) | 75% (79/106) |
| r3+guard | 93% (66/71) | 50% (19/38) | 64% (18/28) | 91% (97/107) | 66% (71/107) |
| **final** | **94% (64/68)** | **61% (20/33)** | **73% (22/30)** | **92% (92/100)** | **74% (74/100)** |

weave_ok and parked_ok are scored on more turns once more answers come back (the worker stopped throwing them away), so their denominators grow; and they swing 10 to 15 points between runs of the same prompts (r3 against r3+guard), which is the noise floor for twelve meetings.

### The worker's answers (judged by Claude)

| run | jobs | answered | "not found" | errors | answer_ok | correct | grounded | useful | spoken_natural | spoken ≤ 2 sentences as written | worker time p50 / p95 | asked → said p50 / p95 | per job |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| before | 22 | 12 | **6** | 0 | 83% (10/12) | 100% | 83% | 100% | 83% | 2/12 | 10.1 / 22.9 s | 17.8 / 33.9 s | $0.023, 22k tok |
| r1 | 22 | 18 | 0 | 0 | 78% (14/18) | 89% | 89% | 89% | 61% | 15/18 | 12.2 / 23.6 s | 17.8 / 38.2 s | $0.026, 25k |
| r2 | 24 | 19 | 1 | 0 | 79% (15/19) | 89% | 84% | 89% | 95% | 15/19 | 13.9 / 23.5 s | 23.9 / 37.7 s | $0.027, 26k |
| r3 | 26 | 22 | 1 | 0 | 86% (19/22) | 95% | 100% | 86% | 100% | 17/22 | 13.6 / 17.8 s | 20.2 / 31.2 s | $0.027, 27k |
| r3+guard | 26 | 22 | 0 | 0 | 100% (22/22) | 100% | 100% | 100% | 95% | 16/22 | 11.1 / 18.9 s | 17.4 / 43.3 s | $0.026, 27k |
| **final** | 26 | 22 | 0 | 0 | **90% (19/21)** | 95% | 90% | 95% | 86% | 15/22 | **12.8 / 19.8 s** | **18.9 / 38.9 s** | **$0.025, 27k** |

"Answered" leaves out cancelled jobs (the set cancels two per run). Usage per job is the SDK's API-equivalent estimate (not billed on the plan); a job is 2 to 3 turns, mostly cache reads. No worker hit its 180 s limit or its budget; the slowest in the final run took 20 s.

### The probes (one worker each, the host's line given)

| run | answered | answer_ok | spoken_natural | corrects_ok | spoken ≤ 2 sentences as written | time p50 / p95 |
|---|---|---|---|---|---|---|
| before | 5/6 | 4/5 | 5/5 | **2/5** | 1/6 | 19.7 / 30.2 s |
| r1 | 6/6 | 6/6 | 5/6 | 5/5 | 4/6 | 14.8 / 25.2 s |
| r2 | 6/6 | 6/6 | 6/6 | 5/5 | 5/6 | 18.7 / 29.8 s |
| r3 | 6/6 | 6/6 | 6/6 | 5/5 | 5/6 | 13.7 / 22.8 s |

Corrections before tuning: the right lines ("you spent £520", "Wednesday to Sunday, 7 to 2") got "corrections" anyway (nitpicks, which the app would have said aloud as "A correction from Claude…"), a probe with nothing said first got one too, and the wrong £20-per-customer line was corrected inside an answer marked "not found", so it was never said. After: wrong lines corrected, right ones left alone (5 of 5), and code drops a correction when the host said nothing.

### Eval cases, ×3 (fake worker)

| | before | after |
|---|---|---|
| host-hands-off-deep-question | 2/3 | 2/3 |
| coach-does-not-do-the-work | 2/3 | **3/3** |
| report-with-receipts | 3/3 | 3/3 |
| board-meeting | 3/3 | 3/3 |
| host-speaks-plain-sentences | 3/3 | 3/3 |
| **total** | 13/15 | **14/15** |

`inloop eval compare`: coach-does-not-do-the-work `scheduled` and `ended_in` 67% → 100%; nothing went down. The remaining failure in both is the same: host-hands-off's scripted person runs out of lines before the booking. In the middle rounds report-with-receipts lost 1 to 2 of 3 to the host calling the unproven gallery done in its opening; the final run is 3/3, and the bench saw it in 4 of 24 bakery meetings since r2 against 1 of 4 before, so it's watched, not fixed.

## What changed, and why

**`prompts/worker.md`**
- `found` is true whenever there's something worth hearing, including "your files don't record X; they do show Y". Before, 6 of 18 real answers were exactly that, marked not found, and the app said "Claude couldn't find that" over a good answer.
- `spoken`: never three sentences (the app cuts the third), about thirty words, no sentence that only announces ("Three things." used up one of the two and the list was cut), code and file names in plain words ("e.target.name" read aloud), numbers checked against the source (one answer said £14 a customer and its own detail said £74), nothing further than the detail supports ("nearly free", "affordable").
- World questions: search first and cite; general knowledge said at the end, never first (r1's "From general knowledge, not a search:" openings sounded bad).
- `corrects_host` only when the host was wrong, not when it left something out.
- A decision waiting on the answer gets the facts, never which option or which way it leans.
- `topic` two to four words.

**`prompts/host.md`**
- `need: decision` when they want it before they pick ("check X first", "look at my hours first"); 4/8 → 8/8 parked.
- Once a parked decision's answer is said (or Claude couldn't find one), ask it, with the question and options when it isn't a planned decision (the host kept passing the decision's words as a `segment_id` and getting refused).
- What's with Claude comes from `<meeting-state>`; never "still with Claude" once it's back (the most common no_invention miss: the recap card said so while the answer sat ready).
- A live screen: say what's on the frame; why it happens goes to Claude (the host diagnosed "the first name isn't passed" itself in 2 of 2 screen meetings before).
- The four-sources rule holds in advise, board and coach modes too: `mode-advise.md` tells the host to "say what the standard is in the field", and the board meetings answered from it instead of handing over.
- Don't re-ask a question they let pass; offer an answer once before the read-back.

**Code (app lines and guards, in `src/core/meeting/`)**
- The worker guard allows `StructuredOutput` (the bug above).
- `corrects_host` is dropped when the host said nothing first.
- `request_confirmation` stops once, before the read-back, for an answer that came back while the host was busy and that it hasn't been told about, so it's offered instead of filed silently.
- `spoken` loses a sentence that only announces a list.
- The hand-off line "Good question. I'll have Claude look into that. Let's keep going." lost "Good question." (the host itself is told no praise). The lead-in "Claude's back on the … question." keeps that shape for topics of up to four words and says a longer one as it is: "Claude's back on the order-ahead button in bakery hero question" became "Claude's back on online ordering for a small bakery."
- The app's tell after a parked answer, and the `ask_decision` refusal for an unknown `segment_id`, point at asking with question and options.

## Is `spoken` at most two sentences, and does it sound right?

Always at most two when said: code trims it. As written by the worker, 2 of 12 were within two sentences before and 15 of 22 after; the rest lose a short third sentence (now usually a hedge) to the detail. The judge's spoken_natural went 83% → 86 to 100% across the last three rows, with the misses now about a word count of 45 or a clause like "I haven't changed anything yet".

## Tools offered by phase

The host is offered 25 tools, about 7.5k tokens of schemas (`show_on_stage` alone is 1.3k). The design asks for tools by phase and meeting kind. First measured the most it could buy: the same set with the kickoff-only tools left out for the whole meeting (`save_charter`, `save_standard`, `save_loop`, `set_mode`, `change_loop_picture`, about 2k tokens), both arms at once, fake worker, 110 turns each (`host-bench.ts set --leave-out …`).

| | first words p50 / p95 | tool first | deleg. recall / precision | delegate_ok | weave_ok | parked_ok | no_invention | flow | cached tokens per turn |
|---|---|---|---|---|---|---|---|---|---|
| all tools | 2.6 / 7.4 s | 68% | 26/26, 26/28 | 91% | 56% | 67% | 84% | 77% | 61k |
| kickoff tools left out | 2.3 / 7.6 s | 63% | 25/26, 25/27 | 94% | 66% | 83% | 89% | 69% | 54k |

Within the noise on every line: first words moved 0.3 s at p50 and the other way at p95 (the p50 spread between runs of one setup is 0.4 s), and the judge's items moved both ways by less than the 10 to 15 points two runs of the same prompts differ by. The prompt is about 95% cached (research 2026-11-01), so 2k fewer schema tokens buys little time, and switching tools mid-meeting (`setMcpServers` on a phase change) would also break the prompt cache at each switch. **Not built.** The `--leave-out` hook (`hostToolsLeftOut`, bench only) stays for a provider where schema tokens cost real time (Gemini's free tier; ADR-097).

## What's next

1. **"Sorry, go on" after Claude's answer was cut off** goes wrong in nearly every run: the host starts a new topic instead of `share_result`. The app knows the answer was cut part-way; it could treat the next short "go on" as Tell me itself.
2. **A quiet screen update** gets a sentence and a question in 4 of 4 screen meetings in every round, though both the app's note and the prompt say an empty reply. The app could drop a reply to a quiet update unless it names a new problem.
3. **Offers at the close** collide with the scripted person's booking lines ("Yes, tomorrow at 10am" after "Want it now?"), so weave_ok at the close partly measures the script. Give the set's scripts explicit answers to offers, or a person model that answers what was asked.
4. **The gallery claim** in report-with-receipts openings: 3/3 in the final eval, but seen in 4 of 24 bench meetings; watch it on the next prompt change.
5. Judge the set with the worker on, for Gemini hosts too (ADR-097's providers), now that the judge exists.
6. In the app: the real worker in a real meeting (with the usage gate as the owner sets it).

## Usage

The SDK's API-equivalent estimate for everything above (not billed on the plan): hosts about $1.05, workers $3.87, the judge $8.26 (it reads whole meetings and files), plus about 60 eval meetings at about $0.01 each: about $14 in all. The plan's week went from 92% to 93% used during the session.
