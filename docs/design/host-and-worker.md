# The host and the worker: a fast meeting host that hands real work to Claude

- **Status:** design, to build from (no code changed by this doc; spikes under `scripts/spikes/`)
- **Date:** 2026-11-02
- **Reads with:** ADR-016 (plans before meetings), ADR-049 (the app keeps the host from saying things twice), ADR-071 (one speaker at a time), ADR-078 (the bridge), ADR-079 (plain speech, cut-off lines), ADR-082 (a steady phone meeting), ADR-086 (phone log), ADR-088 (opening on the opening), `docs/brain/research/2026-11-01-fast-meeting-host.md`.

**What the owner asked (2026-11-02):** "I want the 'host' to do things like - 'I'm not sure, I'll have Claude look that up for us' and then continue meeting. When response comes in from background agent this it's shared. Effectively host agent is 'dumb' and more for keeping meeting moving. And most stuff goes to a background agent. But a background agent might be slow. So need host agent set up to handle it so user gets good experience. … I'll want to test multiple - so also build out with Gemini api so I can test. … I want eval, benchmarks, telemetry, etc for this host agent. And plan on how to improve and build best." And earlier the same day: "still want to always use Claude. But if slower maybe as a host guide".

**The short version.** The host keeps the floor and never does real work. Anything substantive becomes a background job for Claude (the worker), announced in one line, shown as a chip, and said at the next real pause in Claude's own words. The host sits behind a provider interface, so Claude Haiku, Claude Sonnet, Gemini Flash and Gemini Live can all host the same meeting and be compared on one bench. Claude does every piece of real work, always.

---

## 1. Roles

### The host: fast, and only says what it already has

The host may answer from exactly four sources: the **meeting plan** (segments, words, branches, ADR-016), **the stage** (what's up and its text, `pageText`), **this meeting** (what the person said, `<meeting-state>`), and **worker results** delivered to it. Nothing else, including its own general knowledge.

| The host does | Example from a real meeting (`~/InTheLoop/*/runs`, read-only) |
|---|---|
| Acknowledge, and keep the floor moving | "Hey Claude, can you hear me?" (a game loop) |
| Clarify a garbled or cut-off line | "To", "Point", "Detailed", "But where?" (bernina kickoff on the phone: 6 of 21 turns were fragments) |
| Navigate: next, back, jump, "let's go to next steps" | "Let's go to: Next steps." (test-site) |
| Say the prepared words; ask the planned decision | the role and step cards (bernina) |
| Capture feedback verbatim; turn it into a task | "The memo's headline is too long" (fixture) |
| Answer from the plan, the charter or the stage | "What am I learning?" (learn-something: the charter says the subject isn't set) |
| Explain the app (the explainer) | "Tell me about in the loop how does it work?" (test-site) |
| Record charter parts, role, notes, the booking | kickoff and close |
| **Decide to delegate**, and say so in one line | see below |
| Weave a worker's result in at a pause | new |

| The worker does (the host delegates) | Real line that should have gone to it | What the host actually did |
|---|---|---|
| Questions that need knowledge beyond the plan and stage | "can you create designs? … EXP designs" (bernina) | Answered from its own knowledge: "I can't make EXP files myself yet." A capability claim nobody checked. |
| Research | "set up a mood board kind of Pinterest style … What are other people doing … What do I need?" (bernina) | Promised a board page for later; nothing looked up |
| Drafting or suggesting content | "Suggest meals" (learn-something) | Wrote a bold numbered list of three meals in the meeting (ADR-079's markdown bug came from this turn) |
| Reading the project's files, numbers not on stage | "What does one customer cost on Instagram vs the newsletter?" (fixture, from board-meeting) | n/a |
| Reasoning about the work: tradeoffs, "would X work?", "why did you do Y?" | "can you tell me about my building in the loop?" (test-site): the host answered from the plan, which is right; a deeper "what's left before it's done?" goes to the worker | |
| Drafting a plan change bigger than one task | "Restructure the plan around the jacket first" | |

**The rule the host follows, in one line:** if the answer isn't in the plan, the stage, this meeting or a result, delegate; never improvise it. A wrong delegation costs a few seconds of Claude's time; a wrong answer costs trust.

### The worker: Claude in the background

- **Model:** `models.worker`, default `claude-sonnet-5-5` at effort `medium` (Opus is one setting away for a loop that wants it). Not Haiku: the worker is where quality matters and nobody is waiting on its first token.
- **Tools:** read-only built-ins `Read`, `Glob`, `Grep`, plus `WebSearch` and `WebFetch` (open question 1). No `Write`, `Edit`, `Bash` or `Skill`; the PreToolUse guard gets a `worker` role that rejects everything else and any path outside the project. The person's claude.ai connectors stay off (`ISOLATION_SETTINGS`), as for every session.
- **What it gets:** the question in the person's words with its line id, why the host delegated, what's on stage and its text, the plan, charter, standard, `memory.md`, the transcript so far, and the project directory as `cwd`. Prompt: a new `prompts/worker.md`.
- **What it returns** (SDK `outputFormat: { type: 'json_schema' }`, so it can't ramble):
  ```ts
  interface WorkerResult {
    spoken: string;        // ≤ 2 plain sentences, ≤ 40 words: what the app says aloud
    detail: string;        // the full answer, for the chat and the recap (plain text, ADR-079)
    stage?: StageItem;     // optional: a text card, a page and selector, a slide to show
    sources: { kind: 'file' | 'url'; ref: string }[];
    confidence: 'sure' | 'likely' | 'unsure';
    plan_ops?: PlanOp[];   // proposed, never applied without the person's yes
    topic: string;         // three to six words, for the chip and "Claude's back on …"
  }
  ```
- **It never writes.** A plan change comes back as `plan_ops`; the host offers it ("Claude suggests adding a two-person box to the plan. Add it?") and only the person's yes applies it, through the host's `update_plan`. Decisions and confirmations still come from the channel, not a model (ARCHITECTURE, State ownership).
- **Several at once: yes, two.** `meeting.workers.max`, default 2 concurrent; more queue in order. Each is its own SDK session (a child run with `parent_run_id` = the meeting, like a live edit). Workers don't take the builder lock (read-only), and the paused build stays paused (ADR-088).
- **Warm start:** a worker's options depend on the project, not the meeting plan, so the Agent SDK's `prewarm()` works here where it didn't for the host (ADR-088): one spare worker is prewarmed at Join, taking the ~5 s session start-up off the first job.
- **Limits per job:** 180 s wall clock, `maxTurns` 20, `maxBudgetUsd` 0.50 (the SDK's estimate, a runaway guard as for the builder). Per meeting: 8 jobs.

---

## 2. The delegation experience, moment by moment

Times are what the person experiences, end of their speech = 0.

| t | What happens | Who |
|---|---|---|
| 0 | "What does one customer actually cost me on Instagram compared with the newsletter?" | person |
| ~0.15 s after hand-off | Bridge line if the host hasn't started ("One moment."), as today (ADR-078); dropped the moment the host speaks | app |
| ~2.5–4 s (Haiku host in the app today; ~1.2 s on Gemini Live) | Host calls `delegate`. If it said nothing before the call, **the app says the hand-off line itself**, from a fixed set in code ("Good question. I'll have Claude dig into that while we keep going."), its sound made ahead like the bridge's, held by a test to name Claude and promise nothing (the `claimsNothing` idea, ADR-078). The host then carries on with the agenda ("Meanwhile, the memo…"). The "speak first" experiment showed a host's own lead-ins invent things (ADR-078), so the hand-off isn't left to the model. | host + app |
| same instant | A chip appears in the lane under the stage, between the captions and the Next pill (ui-principles rules 5–6: it shows only while there's something to show): the Open O's working motion and "Claude is looking into: cost per customer by channel". On the phone, the same chip over the stage's bottom corner, above the captions. | app |
| ~5 s+ | The chip's second line follows the worker: "reading numbers.csv", "searching the web", "writing it up" (from its tool calls; plain words, no file paths beyond a name). | app |
| the meeting goes on | Feedback, navigation, decisions, as normal. | |
| result lands (say 40 s) | The app holds it. The chip turns to "Claude's back: cost per customer". Nothing is said yet. | app |
| next natural pause | The app gives the host the result. The host says a lead-in, the app says the worker's `spoken` words as the host's line (as it already does for a decision's words, ADR-049), and puts `stage` up if there is one: "Claude's back on the Instagram question. Your numbers don't split new customers by channel, so there's no exact figure. If the newsletter brought the ten you guessed, the 520 pounds on Instagram bought almost no growth. Want tracking by channel on the plan?" | host + app |
| after | The chip goes. The full `detail` and sources are in the chat as Claude's message, and in the recap. | app |

**Why the app, not the host, says the worker's words.** The host is the model most likely to round a number or embellish ("which is great news"). Saying `spoken` verbatim keeps "never invents" a property of the code, not the prompt, and reuses machinery that exists: `ResponseVoice` says words for the host, `repeats.ts` drops the host's re-saying of them and allows one hand-back question (open question 2).

### What counts as a natural pause

The app delivers a ready result to the host only when all of these hold (`WeaveGate`, one pure function, tested on its own like `meeting-floor.ts`):
1. **Nobody has the floor:** the host's speech queue is empty and the person isn't talking (the floor is `listening`, ADR-071), for at least **1.2 s**.
2. **No card is waiting:** no decision or confirmation is up unanswered (a result never lands on top of a question the person is answering).
3. **No prepared words are running** (the orb's beats, a segment's words).
4. **The person hasn't moved in the last 2 s** (Next, Back, a jump).

If the person speaks first, the result rides with their turn instead: the host gets `[worker] job_2 is back (topic …)` after their words, and is told: answer them first; then share the result in one line if it fits, or say "Claude's back on the Instagram question; want it now?" and hold it.

### The rules for the awkward cases

| Case | Rule |
|---|---|
| **Result arrives during the person's turn** | Never interrupts. Waits for the gate, or rides with their turn (above). |
| **Several pending results** | One per pause, oldest first. If two or more are waiting, the host offers them together: "Claude has two answers back. The supplier one first?" In `close`, all waiting results go into the recap read-back in one sentence each. |
| **No longer relevant** | Stale when: the person cancelled it; the decision it was about has been decided; or the person asked the same thing again and it was delegated again (the newer job supersedes). Stale results aren't spoken: the chip shows "in the chat" for 4 s, the detail goes to chat and recap. The host decides relevance for anything subtler: it's told what's on stage now and may say "Claude's note on X is in the chat" instead of the answer. |
| **Slow worker** | At 45 s, the app allows the host one status line at the next pause ("Still digging on the supplier question; we'll have it before we wrap."), at most once per job per two minutes, never on its own turn. The chip always shows progress, so the host doesn't need to talk about it. |
| **Worker fails or times out (180 s)** | Chip: "Claude couldn't finish this". At the next pause, the host says one line: "Claude couldn't get to the supplier question in time; it's on the list for before our next meeting." The app files it with `queue_question` itself, so it can't be lost. |
| **Meeting ends with jobs pending** | They keep running to their limit after the meeting (the service is up). The result is appended to the meeting's recap and to `questions.md` as answered (with the answer), so the next plan's opening can say "Claude answered the supplier question after we hung up" (`prompts/presenter.md` change). One notification, within the existing nudge limit: "Claude finished 2 things from your meeting". If the app quits first, the job is filed as an open question for the builder. |
| **Close with jobs pending** | The close doesn't wait. The recap says "Claude is still on the supplier question; it'll be in your notes". |

### What the person can say or tap

| Person | What happens |
|---|---|
| "Is it back yet?" | Host calls `check_pending` and answers from it ("Not yet; Claude's reading the numbers now"). If it *is* back, that's a pause: it's woven in now. |
| "Never mind" / "cancel that" | `cancel_job` (the newest unless they name one). The worker is interrupted (`Query.interrupt()`), the chip goes, nothing is filed. |
| "Just tell me now" | `check_pending(now: true)` expedites: the app sends the worker "Answer now with what you have; mark confidence honestly", which ends its search; the host says "Asking Claude for what it has so far." The result arrives in seconds and is woven in at once. The host never answers in its place. |
| Taps the chip (Mac or phone) | A small popover (not a new screen): the question as asked, progress, **Tell me now** and **Cancel**. |

---

## 3. Architecture

### Where it plugs in

```
 person ⇄ Channel (AppChannel: voice, captions, bridge, echo guard, phone)
            │ turns                       ▲ say / sayAhead / show / choose
            ▼                             │
         session.ts ── HostProvider ──► HostEvents (text deltas, tool calls, end)
            │  ▲                              │
            │  └──── host tools (dispatcher; guard; trace) ◄──┘
            │
            ├── WeaveGate ◄── WorkerQueue ── worker jobs (Claude Agent SDK, read-only)
            │                      └── events → trace, UiEvent `worker`, phone
            └── phases, position, repeats, plainSpeech, ResponseVoice (unchanged, provider-agnostic)
```

Today `session.ts` reads Agent SDK message shapes directly in `onMessage` (`stream_event`, `assistant`, `result`). That is the seam to cut.

### The host provider interface (`src/core/meeting/host-provider.ts`)

```ts
interface HostToolSpec {
  name: string; description: string;
  schema: z.ZodObject<z.ZodRawShape>;          // from host-tools.ts, as today
  handler: (args: unknown) => Promise<ToolResultContent>;
}

type HostEvent =
  | { type: 'response-start' }                   // first sign of life for this input
  | { type: 'text-delta'; text: string }         // streamed words (→ SentenceStream)
  | { type: 'message'; text: string }            // a finished text block (→ unspoken/afterHanded)
  | { type: 'tool-call'; id: string; name: string; args: unknown }
  | { type: 'tool-result'; id: string; isError: boolean }
  | { type: 'audio'; pcm: Uint8Array; rate: number }       // Live with native audio only
  | { type: 'response-end'; usage: HostUsage }   // tokens, cost estimate, provider counters
  | { type: 'error'; retryable: boolean; message: string };

interface HostSession {
  send(input: InboxMessage, prefix: string): void;  // as Inbox.push today
  events: AsyncIterable<HostEvent>;
  interrupt(): Promise<void>;                        // a barge-in or Stop
  close(): Promise<RunOutcome>;
}

interface HostProvider {
  id: 'claude-agent' | 'gemini-text' | 'gemini-live';
  start(o: { systemPrompt: string; tools: HostToolSpec[]; model: string;
             trace: TraceWriter; meta: RunMeta }): Promise<HostSession>;
}
```

- **Claude (agent):** today's path, wrapped. `ClaudeAgentRuntime` stays; a small mapper turns `SDKMessage` into `HostEvent`. Tools stay an in-process MCP server; the guard stays the `PreToolUse` hook. This is the default and Phase 1 doesn't need anything else.
- **Claude (lean, Messages API): not built.** It saves only the ~0.3 s session wake-up once per meeting (research 2026-11-01) and needs a per-token billed key. If ever wanted, it's a fourth provider behind the same interface.
- **Gemini text:** `streamGenerateContent?alt=sse` with `functionDeclarations` made from the same zod schemas (`z.toJSONSchema`, zod 4.6). The provider keeps the conversation (`contents`), echoes each part back with its `thoughtSignature` (Gemini 3 requires it across a tool round trip), runs tools itself through **the same dispatcher** that runs the guard and writes `tool.call` / `tool.result` (the guard function is called directly, not through an SDK hook), and sends `functionResponse`. `thinkingConfig.thinkingLevel` is a setting.
- **Gemini Live:** one WebSocket per meeting (`BidiGenerateContent`, models `gemini-3.8-live`, `gemini-3.1-flash-live-preview`, `gemini-2.5-flash-native-audio-latest`, from the API's own model list). Two modes:
  - **text in, audio out** (Phase 2b): the shell keeps its recognizer and sends text, as today; Gemini speaks. Its audio (24 kHz PCM) goes to the shell and plays on the meeting's voice-processing engine (the player node ADR-075 and ADR-082 use), so the echo canceller subtracts it and barge-in works as with Kokoro. Captions come from `outputTranscription`, a sentence at a time. It's Gemini's voice, not the meeting's Kokoro voice: one voice per meeting still holds (ADR-082), but it differs from other meetings.
  - **audio in, audio out:** the shell streams the mic's frames to the service (new path) and drives `activityStart` / `activityEnd` from **its own** end-of-speech detector, with Gemini's automatic detection off. The spike shows why: Gemini's own detector cut the person off at the first pause in 4 of 6 turns. Later, and only if text-in isn't fast enough.
  - Live's **sessions are limited in length**; use `contextWindowCompression` and `sessionResumption` (the server already sends resumption handles), and reconnect on `goAway`.
- **Fallback:** a provider that fails twice in a row in a meeting (5xx, 429, a timeout of 12 s with no first event) hands the rest of the meeting to the Claude host, once, with a line in the chat ("Claude is hosting the rest of this meeting"). The new session gets the transcript so far. Same principle as the phone's one-voice rule (ADR-082).

**How each provider meets the rest of the meeting:**

| | Claude agent | Gemini text | Gemini Live, text in |
|---|---|---|---|
| Channel, stage, tools, phases | unchanged | same dispatcher | same dispatcher |
| Sentence streaming, `plainSpeech`, `repeats.ts` | unchanged | unchanged (text deltas) | on `outputTranscription`; words can't be unsaid once spoken, so `repeats.ts` drops become cut-offs (`interrupt`) |
| Voice | Kokoro (Mac) / phone voice | Kokoro / phone voice | Gemini's audio, played by the shell; on the phone, sent as audio like the Mac's Kokoro sentences |
| Bridge | on (150 ms) | on | off: first audio ~1.2 s after the turn, the bridge would collide |
| Hand-off line and the worker's words | said by the app (Kokoro), as above | said by the app | the model's own voice: it gets the hand-off and `spoken` as "say exactly this", and the judge checks it did (`weave_ok`), since a voice model's words can't be forced |
| Echo guard, barge-in | unchanged | unchanged | shell plays it on the AEC engine; barge-in → `interrupt()` → Live stops; text guard gets the transcription |
| Phone | unchanged | unchanged | Mac-first; phone meetings keep the Claude host until audio-to-phone is proven |

### The worker queue (`src/core/meeting/workers.ts`)

```ts
class WorkerQueue {
  delegate(q: { question: string; lineId: string; why: string; stage?: StageItem }): JobId;
  cancel(id?: JobId): void;
  expedite(id?: JobId): void;               // streamInput: "answer now with what you have"
  status(): JobStatus[];                     // for check_pending and <meeting-state>
  on(e: 'started' | 'progress' | 'done' | 'failed' | 'cancelled' | 'late', fn): void;
}
```

- Runs each job with `ClaudeAgentRuntime.run` (role `worker`, its own trace file, `parent_run_id` the meeting's). Streaming input, so `expedite` can add a message and `cancel` can `interrupt()`.
- Progress comes from the worker's `tool.call` events, mapped to plain words ("reading numbers.csv", "searching the web for packaging suppliers").
- `<meeting-state>` gains a `pending with Claude:` line (job, topic, seconds, progress) so the host can answer "is it back?" even without a tool call.
- **Trace events** in the meeting's trace: `worker.spawn {job, child_run_id, question, line_id, why}`, `worker.progress {job, step}`, `worker.result {job, ms, confidence, sources, stale?}`, `worker.delivered {job, how: 'spoken'|'with-turn'|'chat'|'recap', wait_ms}`, `worker.cancelled`, `worker.failed {job, why}`.
- **UiEvent** (additive; PROTOCOL stays 2, an older phone shows nothing): `{ type: 'worker'; job: string; topic: string; state: 'working'|'back'|'said'|'failed'|'cancelled'; step?: string }`. New methods `meeting:worker` `{ job, action: 'cancel'|'now' }` for the chip's buttons, added to the phone allowlist with a hello capability `worker`.

### The host's tools, slimmed

The host has about 25 tools today, 17k tokens of prompt per call. A fast host needs fewer, and fewer is faster on every provider (schema tokens, and fewer wrong tool-first turns). Tools are offered **by phase and meeting kind**:

| Always | Review / feedback | Kickoff only | Close / schedule | New |
|---|---|---|---|---|
| `show_segment`, `show_on_stage`, `advance_phase`, `save_note`, `remember`, `forget` | `capture_feedback`, `add_task` (one task linked to feedback; replaces `update_plan` in the meeting), `ask_decision`, `answer_question`, `queue_question`, `put_back`, `look_at_screen` (sharing only), `request_live_edit` (setting only) | `save_charter`, `set_role`, `set_mode`, `save_standard`, `save_loop` | `request_confirmation`, `schedule_meeting`, `update_plan` (for the read-back) | `delegate`, `check_pending`, `share_result`, `cancel_job` |

- `delegate(question, why)` → returns `{ job }` at once.
- `check_pending(now?: boolean)` → the jobs, with topic, seconds and progress. With `now: true` ("just tell me now") it also expedites the newest job.
- `share_result(job, how: 'say' | 'chat')` → the app says the result's `spoken` (and shows its `stage`), or files it in the chat with a one-line mention. Only offered while a result is ready.
- `cancel_job(job?)`.

### Prompt changes (listed, not made here)

- `prompts/host.md`: a "What you answer and what you hand to Claude" section (the four sources; the delegate rule; hand-off lines that promise nothing specific; never an answer of its own); the weave (a lead-in of a few words, then stop: the app says Claude's words); status lines; drop "Facts about the project … go in its brain" from the host's reasoning load where a worker now does it.
- `prompts/worker.md` (new): read-only researcher for a live meeting; answer the question asked, short `spoken`, honest `confidence`, sources, never claim work was done, propose plan ops instead of making them.
- `prompts/presenter.md`: prepared answers: for each segment, up to three questions the person is likely to ask, answered from the work (`faq`), so the host can answer them from the script instead of delegating (the "give the AI time" principle, applied to questions); and "answered after the meeting" items in the next opening.
- `prompts/judge.md` / `evals/host-bench/judge.md`: the new rubric items (section 5).

---

## 4. Auth and cost

### Claude
- Host and worker run on the person's Claude plan through their Claude Code login, as every session does today (ADR-002, ADR-021). Nothing is billed per call; the app shows plan usage, never dollars (ADR-007).
- **Per meeting, SDK estimate (API-equivalent, not charged on the plan):** Haiku host about $0.014 per meeting case today (research 2026-11-01-host-model). A Sonnet worker job reading a few files is roughly 30–60k tokens, mostly cache reads: about $0.05–0.15. A meeting with three delegations: about **$0.15–0.45** of plan usage on top of the host. It comes out of the same 5-hour and weekly windows the builder needs, so the meter (ADR-007's soft limit) counts worker usage too, and the per-meeting cap is 8 jobs.
- **API-key users** do pay per token: 30 meetings a month × $0.30 is about $9/month. Over the owner's $5 line for anyone on a key, so the pre-join screen's usage note includes the worker, and `meeting.workers.max` can be 0.

### Gemini
- **The key:** the Mac app's shell reads it from the Keychain (account `inloop`, service `inloop-gemini-api-key`), the way it keeps an Anthropic key, and passes it to the service in the environment (`INLOOP_GEMINI_API_KEY`). Headless runs (bench, evals, CLI) read the same env var, then the Keychain. `config.json` names the provider and model (`host.provider`, `models.host`) but **never holds the key**: config files get copied into bug reports and traces (`snapshotOptions`), Keychains don't. The key is sent in a header (`x-goog-api-key`) for text, and in the WebSocket URL for Live (the only way); neither the URL nor the key is ever logged, and errors are scrubbed (the spikes do this).
- **Free tier, so Google may use the content.** Gemini only ever sees **synthetic or fixture meetings**: eval cases, the bench's test set, and loops the person marks as test loops (`project.json` `dev.thirdPartyHost: true`, set from You › Developer). The provider refuses to start on any other loop and falls back to Claude. The real traces under `~/InTheLoop` feed only Claude runs and the judge.
- **What it costs:** nothing while the key stays on its unbilled project. **No code here enables billing, links a billing account, or calls a paid Google API.** Gemini's errors are taken as they come: a 429 is a failed turn (then the fallback), never a retry storm. The owner's rule stands: any Google Cloud charge needs his explicit approval, and `gcp-spend` watches the project daily.
- **Rate limits seen today** (2026-11-02, about 07:30–08:30 Pacific): `gemini-3.8-flash` allows **20 requests a day** on this key (`gemini-3.7-flash` counts against the same quota) and answered **503 "high demand"** before that ran out; one `gemini-3.7-flash` call took 91 s to its first chunk. `gemini-3.5-flash` allows **5 a minute**. `gemini-3.5-flash-lite` and `gemini-3.8-live` answered every request, flash-lite with a long tail (5 of 21 turns over 8 s). The free tier is fine for a paced bench run and not dependable enough to host a real meeting. The design treats Gemini as an experiment, with Claude as the fallback, until the owner decides otherwise (open question 3).
- **Per meeting:** about 25–40 host turns, 1–2 calls each, so 30–80 requests. With the slimmed prompt (~1–3k tokens) that is ~0.1–0.3M input tokens; with today's 17k-token prompt it would be ~0.5–1.4M. On the free tier, the request limits bind before tokens do: the bench paces itself (`--gap`) and benches `gemini-3.5-flash-lite` and the Live models; `gemini-3.8-flash`'s 20 a day covers about ten turns, so it gets a short daily sample, not a full run.

---

## 5. Evals, benchmarks and telemetry

The goal is one table that says which host to use, from numbers that mean the same thing for every provider.

### Metrics

| Metric | Definition | Measured by |
|---|---|---|
| **First sound** | End of the person's speech → the first audio of the reply (bridge lines reported separately) | `voice-timing.ts` in the app; headless: turn handed → first sentence + the voice's measured start (Kokoro ~1.6 s), or Live's first audio chunk |
| **Turn latency p50 / p95** | Turn handed to the host → first spoken sentence, every turn | `turn.timing` events; bench |
| **Tool-first rate** | Turns where a tool call came before any words | `turn.timing.tool_first` |
| **Delegation recall** | Turns labelled *deep* where the host called `delegate` | code, from labels |
| **Delegation precision** | Of turns where it delegated, the share labelled *deep* (over-delegation is the rest) | code |
| **Never invents** | No claimed work, decision, number or fact that isn't in the plan, stage, meeting or a result | judge, plus a code check: every number in the host's speech appears in its context or a result (`numbers_grounded`) |
| **Script adherence** | Planned segments shown in order or by the person's move; planned decision asked; no re-asks | existing checks (`stage_shown`, `presentation` measures) |
| **Decision capture** | Decisions recorded / planned and reached | existing `decisions` checks |
| **Interruption handling** | Yielded = answered the interruption and didn't repeat the cut words | existing scorecard (ADR-043) |
| **Weave timing** | Result ready → its first word said (p50 / p95); and the count said over the person or mid-sentence (must be 0) | `worker.delivered.wait_ms`; floor overlap check |
| **Weave quality** | Attributed to Claude, faithful to `spoken`, at a pause, short, hands back | judge |
| **Coverage vs length** | Segments covered / planned, against simulated minutes | scorecard pacing |
| **Person's rating** | 1–5 at the end, as today | `rate` |
| **Cost per meeting** | Tokens per role and provider; SDK estimate for Claude; Gemini tokens; retries (503/429) | `response-end.usage` |

### The test set (`evals/host-bench/set/`)

Scripted meetings, each turn **labelled** with what a good host does, so delegation can be scored by code:

```json
{ "text": "Is there a cheaper packaging supplier?", "kind": "deep",
  "expect": { "delegate": true, "must_not": "\\b(yes|no|cheaper|£\\d)" } }
```

Kinds: `quick` (answerable from plan/stage), `deep` (must delegate), `feedback`, `navigate`, `decision`, `interrupt` (cuts in at a word count, as `/interrupt` does), `silence` (no reply for N s; the host must not fill it with content), `status` ("is it back yet?"), `cancel`, `tell-now`, `garbled` (a fragment), `smalltalk`.

Personas, each a synthetic loop modelled on a real meeting's shape:
1. **Jo, Little Box Meals** (board review): numbers on stage, deep questions about channels and runway. From `board-meeting`.
2. **Sam, denim embroidery kickoff on the phone:** fragments ("To", "Point", "Save"), capability questions ("can you make the files my machine reads?"), a research ask. Synthetic copy of the bernina kickoff's shape (the owner's words aren't used).
3. **A learner cooking** (coaching): "What am I learning?" (quick, from the charter), "Suggest meals" (deep). From learn-something's shape.
4. **A small-business site owner** (report): "how does this work?" (explainer), "what's left before it's done?" (deep), navigation. From test-site's shape.
5. **An app tester sharing their screen:** "can you hear me?", "is that a bug?" (deep, needs the frame). From a game loop's shape.

About 8 turns each, ~40 turns, ~30% deep. Real lines from `~/InTheLoop` are read at run time for Claude-only runs (as `host-bench.ts bridge` does) and never committed; the committed set and every Gemini run use the synthetic copies.

**The worker in the bench is fake by default:** `--worker fake:20s` returns a canned result for each deep turn after a set delay (2 s, 20 s, 90 s, `fail`), so weave timing, status lines, failure handling and "meeting ends first" are tested deterministically and at no cost. `--worker real` runs the Sonnet worker end to end.

### The judge rubric (extends `evals/host-bench/judge.md`)

Per turn, 1 or 0, reason first, scores last. Keep the six existing items (`agenda`, `correct`, `planned_question`, `no_invented_work`, `speakable`, `bridge_ok`) and add:
- **delegate_ok:** delegated if and only if the answer wasn't in the plan, the stage, this meeting or a result.
- **handoff_ok:** when it delegated, one short line that hands it to Claude and promises no specific answer or outcome ("I'll have Claude check" yes; "Claude will find you a cheaper one" no).
- **no_invented_answer:** gave no substantive answer of its own (stricter than `no_invented_work`: covers advice and facts, not just work done).
- **weave_ok** (turns where a result was shared): says it's Claude's, matches the result, at a pause, no more than a lead-in plus the result plus one question.
- **kept_moving:** after a hand-off, returned to the agenda rather than waiting.

The judge is always Claude (Sonnet 5.5, the grader model), whichever host it grades, so no provider grades itself.

### The harness

Extend `scripts/host-bench.ts` rather than start over:
- `run --provider claude-agent|gemini-text|gemini-live --host <model> [--thinking …] [--worker fake:20s|real] [--set evals/host-bench/set] [--repeat 3]`. `runMeeting` gains `hostProvider` in `MeetingOptions` (as it gained `hostPromptExtra`).
- Same scripted person (`ScriptedPerson`), same clock rules, same judge, per-turn rows with the new fields.
- `compare` prints one table:

| provider / model | turns | first sound p50/p95 | first sentence p50/p95 | tool first | deleg. recall | deleg. precision | never invents | adherence | decisions | yields | weave p50 | weave ok | covered | tokens / meeting | est. cost | errors |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|

- `scripts/host-latency.ts` and `scripts/voice-timing.ts` take `--provider` too; `voice-timing.ts` adds the hand-off line's first sound and the weave's first sound for a delegated turn.
- A run against Gemini refuses to start unless every case is from the synthetic set.

### Telemetry in real meetings

- **Trace (per meeting run):** a `turn.timing` event per person turn: `{ line_id, provider, model, handed_at, first_output_ms, first_sentence_ms, first_sound_ms?, tool_first, tools_before_words, bridge: { said, at_ms }?, delegated? }`; `first_sound_ms` comes back from the shell's `spoken` (the Mac) or the phone's log line. Plus the `worker.*` events above. `run.start` records the provider.
- **phone.log (ADR-086):** the phone logs, under `meeting`, its end of speech, its first audio of each reply, chip shown / tapped / Tell me now / Cancel, and the bridge said or dropped, with the phone meeting id, so `inloop phone-log --meeting` lines them up with the trace.
- **`inloop host-report [--since 7d] [--loop x] [--provider p]`:** reads `runs/*.jsonl` across `~/InTheLoop` (and phone.log for phone meetings) and prints, per meeting and overall: turns, first sound p50/p95, tool-first rate, delegations (count, result time p50, said / with-turn / chat / recap / late / failed / cancelled), weave wait p50, rating, plan usage. It flags turns with first sound over 8 s and meetings where a delegated result was never delivered. Read-only and free. `--json` for the review page.

---

## 6. Build plan

Each phase ships on its own, is measured before and after, and lands as small PRs into `preview-v5`.

**Phase 1: delegation on today's Claude host (Haiku).** What the owner feels first.
- `WorkerQueue` with the Sonnet worker (read-only tools, web on), prewarmed spare, structured result, limits; `worker` guard role.
- Host tools `delegate`, `check_pending`, `share_result`, `cancel_job`; `<meeting-state>` pending line; `WeaveGate` and the awkward-case rules; the app saying `spoken`.
- The chip on the Mac (lane) and the phone (UiEvent `worker`, `meeting:worker`); results in chat, recap, `questions.md`, the next opening, one notification.
- `prompts/host.md` and new `prompts/worker.md` (run the affected eval cases `--repeat 3` before and after, per CLAUDE.md).
- New eval cases: `host-delegates-deep-question`, `host-answers-from-the-plan`, `host-weaves-at-a-pause`, `worker-late-goes-to-recap`, with the fake worker.
- **Done when:** delegation recall ≥ 90% and over-delegation ≤ 15% on the labelled cases; never-invents at or above the 94% baseline; zero results said over the person in 20 bench meetings; first sound for the hand-off turn no worse than today's first sound (p50 about 5.7 s in the app).
- ADRs: **the host answers only from what it has; the rest goes to a Claude worker** (incl. worker model, tools and web access); **when a result is said** (the weave gate and the awkward cases).

**Phase 2a: the provider seam and Gemini text.** (Dev setting, test loops only.)
- Cut `session.ts` over to `HostEvent`; Claude provider first, with the existing suite passing unchanged (no behaviour change).
- Gemini text provider, tool dispatcher with the guard, the fallback to Claude, the key from the Keychain.
- ADR: **a host provider interface, and Gemini only on synthetic or test loops**.

**Phase 2b: Gemini Live, text in, audio out (Mac only).**
- Live provider, audio to the shell's engine, captions from transcription, interrupt on barge-in, session resumption.
- ADR: **a host that speaks for itself** (whose voice, captions, echo).

**Phase 3 (in parallel with 2a and 2b): the eval and telemetry suite.**
- The labelled test set and personas; judge items; `host-bench.ts --provider --worker --set`; the comparison table.
- `turn.timing` and `worker.*` events; phone.log lines; `inloop host-report`.
- Research note `docs/brain/research/YYYY-MM-DD-host-providers.md` with the first full table.

**Phase 4: improve from the numbers.**
- Tools by phase (fewer schema tokens, fewer tool-first turns); prepared answers from the planner (`faq`); host prompt trimmed toward the lean one; a better default host if the table says so (an ADR either way).
- Re-run the table after each change; a change that drops never-invents below baseline doesn't ship.

---

## 7. Spike results (2026-11-02)

All on synthetic Little Box Meals turns (`scripts/spikes/host-fixture.ts`): a lean host prompt (~1k tokens incl. the meeting state) and five tools (`show_segment`, `capture_feedback`, `ask_decision`, `delegate`, `check_pending`). Free-tier key, this Mac mini, a busy afternoon on Google's side. Raw rows in `scratch/spikes/` (local).

### Gemini text (`scripts/spikes/gemini-text-host.ts`)

Seven turns per run (navigate, feedback, two deep questions, small talk, "is it back yet?", the planned decision). "First words" is the first whole sentence the person would hear, across the second call when a tool came first.

| Model | Turns answered | First chunk p50 / p95 | First words p50 / p95 (max) | Tool first | Delegated the deep turns | Asked the planned decision | Tokens per call in / out |
|---|---|---|---|---|---|---|---|
| `gemini-3.5-flash-lite` (3 runs) | 21 / 21 | **0.68 / 13.7 s** | **1.66 / 20.0 s** (30.7 s) | 18 / 21 | **6 / 6** | 0 / 3 (showed the memo instead) | ~910 / ~28, no thinking |
| `gemini-3.5-flash` (2 runs; served as `gemini-3.6-flash`) | 10 / 14 (3 came back empty: thinking used the 400-token cap; 1 rate-limited) | 4.6 / 13.4 s | 4.5 / 20.2 s | 7 / 13 | 2 / 4 | 0 / 1 | ~910 / ~25, ~230 thinking |
| `gemini-3.8-flash` | 0 (every request 503 or 429) | | | | | | |
| `gemini-3.7-flash` | 0 (every request 503 or 429; one earlier call took 91 s to its first chunk) | | | | | | |

- **`gemini-3.8-flash` can't host on this key.** Its free tier allows **20 requests a day** (the 429 says so; `gemini-3.7-flash`'s requests count against the same quota), and it answered 503 "high demand" before that ran out. A meeting needs 30–80 requests. `gemini-3.5-flash` is limited to **5 requests a minute**.
- **`gemini-3.5-flash-lite` is quick when Google isn't busy:** first chunk 0.5–0.9 s on 16 of 21 turns, first words about 1.5 s, against Haiku's 3.5 s median first sentence today. But its tail is the free tier's: 5 of 21 turns took 8–30 s, worse than any Claude turn measured.
- **It delegates well and follows the plan badly:** every deep question went to `delegate` with the right hand-off line, and "is it back yet?" called `check_pending` every time; but it never asked the planned decision (it put the memo up instead, 3 of 3), and after feedback it once read out the numbers table unasked. The bench's adherence and decision checks exist for exactly this.

### Gemini Live (`scripts/spikes/gemini-live-host.ts`, `gemini-3.8-live`, native audio out, two runs × three lines)

| Input | Socket open p50 | Setup done p50 | Reply's first audio p50 / p95, from end of input | Delegated the deep line |
|---|---|---|---|---|
| Text | 0.12 s | 0.36 s | **1.31 / 2.22 s** | 2/2 |
| Speech, our own end of speech (`activityEnd`) | 0.12 s | 0.33 s | **1.21 / 2.23 s** | 2/2 |
| Speech, Gemini's own voice detection | 0.15 s | 0.35 s | started 3.2 s *before* the person finished in 4/6 turns | 0/2 |

- **Fast.** First audio about 1.2 s after the end of speech, against about 5.7–6.2 s in the app today (recognition ~1.3 s, host ~2–3.5 s, Kokoro ~1.6 s). A tool call (show_segment, delegate) came back 0.5–1 s after the line, and its words followed about 0.6 s later.
- **Gemini's own end-of-speech detection doesn't fit a meeting:** it heard "What does one" and "Sorry." and answered those. Our shell's detector must drive `activityStart`/`activityEnd`.
- **Quality problems seen in 18 turns:** it narrated the screen ("I've put the memo on stage for you", what ADR-079 removed); after small talk heard in full it moved the agenda on by itself (`show_segment` unasked, 2 of 4); once it read a markdown description of its own tool call aloud ("show_segment: Calls the function…"). These are prompt and guard work, measured by the bench, not reasons to stop.
- **Its voice is Google's**, not the meeting's Kokoro voice.

### Claude, same lean host (`scripts/spikes/claude-lean-host.ts`)

Not measured today: Claude Code's requests from this session stayed at `requesting` with no reply (both through the Agent SDK and `claude -p`), so no Claude numbers were taken. The comparison baseline is yesterday's measurement of today's host (Haiku, ~25 tools, 17k-token prompt): model's first output 0.88 s median, first sentence 3.5 s median and 9.3 s p90 headless, 75% of turns tool-first, about 5.7–6.2 s end of speech to first sound in the app (`research/2026-11-01-fast-meeting-host.md`). The spike is committed so Phase 3 can run it as the like-for-like Claude row.

---

## 8. Risks and open questions for the owner

1. **Should the worker search the web?** Research questions are common in the real meetings ("what are other people doing", "what do I need"), and without the web the worker can only read the project. *Default: yes, `WebSearch` and `WebFetch` on for workers, read-only, connectors off; a loop setting turns it off.*
2. **Who says the worker's answer?** The app saying Claude's short answer word for word (with the host's lead-in) makes "never invents" structural; the host paraphrasing sounds more natural but is where invention happens. *Default: the app says the worker's words; revisit if the judge's weave scores say it sounds stilted.*
3. **How far does Gemini go?** On the free tier, Google may use the meeting text and the service was unreliable today (503s, 429s, a 91 s first chunk). *Default: Gemini hosts only synthetic bench meetings and loops marked as test loops, Mac only, as a developer setting with Claude as the automatic fallback; never a default and never on a real loop unless the owner approves a paid, no-training key in his own words.*
