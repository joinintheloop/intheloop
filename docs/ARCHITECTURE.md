# Architecture

How In the Loop works today. Updated in the same PR as any change it describes. The original intent is in `SPEC.md`; every divergence is explained in `docs/decisions/`.

**Status:** Milestone 5: calendar invites, `inloop://` links, and a "what changed" opening with before/after screenshots.

## The loop

```
          ┌─────────────── meeting (host) ───────────────┐
 person ⇄ │ Channel ⇄ Inbox → host session → host tools  │ → ProjectStore (plan, feedback,
          │ terminal │ transcript │ (voice M3, email…)   │   decisions, questions, memory)
          └───────────────────────┬───────────────────────┘          │
                       live edit  │ (queued)                          │
                                  ▼                                   ▼
                 builder session → builder tools → site/ + app-owned git commit
                                  │                       (Run/Task/Feedback trailers)
         every message → runs/<run_id>.jsonl (normalized trace events + raw SDK messages)
```

1. **Prepare.** `prepareMeeting` builds a presenter script in code from the builder commits since the last meeting ended, open questions and the plan: an overview of the changes, then a before/after per change (ADR-011). After each build, `writeMeetingPlan` has a model (Sonnet) turn that into the next meeting's plan: a story, sections, the words for each part, decisions with a planned branch per answer. Code checks the plan before it's saved to `.inloop/prepared.json`, and the meeting uses it while the project is unchanged; otherwise it uses the code-built script (ADR-016). If nothing was built, the script says so and the host offers to reschedule.
2. **Meet.** One streaming Agent SDK session per meeting, on a fast model. A meeting presents the work, gets feedback and takes notes; nothing is built during it (live edits are opt-in). The host only has custom tools. The app owns the phases and prefixes each turn with a `<meeting-state>` block.
3. **Close.** The host books the next meeting (with the person's yes), which writes a calendar invite (ADR-010). The app writes the transcript, asks for a rating (low ratings become eval candidates), records the meeting and commits.
4. **Build.** The builder works plan.md task by task, verifies each change with screenshots, and commits each task through the app. Anything it can't decide becomes a question for the next agenda. Then the next meeting is planned (step 1).

## Code map

| Path | What it does |
|---|---|
| `src/core/runtime/claude.ts` | The only `query()` call site. Maps SDK messages to trace events, infers reasons, and applies session isolation (ADR-005). |
| `src/core/trace/` | Event schema (zod), JSONL writer and reader, lint invariants, prompt manifest (ADR-004). `explore.ts` builds the trace viewer's runs, timelines and why chains (ADR-009). |
| `src/core/guards/` | `PreToolUse` guard, path containment, Stop hook, deny rules (ADR-003). |
| `src/core/project/` | `ProjectStore` (the only writer of managed files), plan/item parsing, app-owned git, scaffolding. |
| `src/core/builder/` | Builder role options, its 5 tools, headless screenshots (from a loopback server that serves only `site/`; every other request is blocked, including `file://`), the per-project queue and lock. |
| `src/core/meeting/` | Phase reducer, host tools, `Channel` port, inbox, prep (`prepare.ts` code-built script, `presenter.ts` model-written plan, ADR-016), the session orchestrator, and `changes.ts` (what changed since the last meeting, with before/after screenshots rendered from git, ADR-011). |
| `src/core/connectors/` | The person's own Claude connectors, called with no model turn, and the copy to Google Docs, Sheets and Slides (ADR-022). |
| `src/core/calendar/` | `.ics` invites and prefilled Google Calendar links for booked meetings (ADR-010). |
| `src/core/links.ts` | Strict parsing of `inloop://session/<project>/<meeting>` links. |
| `src/service/` | `InLoopService`: everything the app does (projects, meetings and the build after them, voice in, trace and calendar lookups), shell-neutral, with all input validation. `AppChannel` (the meeting's channel for any window). `stdio.ts` serves it as newline-delimited JSON-RPC to non-Electron shells (ADR-012). |
| `src/cli/` | Commander CLI and the terminal channel. Presentation only. |
| `prompts/` | `host.md`, `host-transcript.md`, `builder.md`. Content-hashed into every run. |
| `templates/project/` | What a new project starts with: builder `CLAUDE.md`, product skills, site stub. |

`src/core` imports nothing from the CLI or Electron. The M3 Electron main process, the M2 eval runner, and future email or phone channels reuse it as is.

## The Mac app (ADR-013)
```
mac/Sources/InLoop/App.swift      SwiftUI app: window, menu bar item, notifications, inloop:// links, calls from the window
mac/Sources/InLoop/WebShell.swift WKWebView serving out/renderer over inloop-app://, the window.inloop bridge
mac/Sources/InLoop/Chrome.swift   the web view's window behaviour: drag regions, title-bar double-click, context menus
mac/Sources/InLoop/Service.swift  runs src/service/stdio.ts and speaks its JSON-RPC
mac/Sources/InLoop/Voice.swift    AVAudioEngine mic (voice processing when the devices allow it), voice detector, speech
mac/Sources/InLoop/Devices.swift  CoreAudio device list and selection
mac/Sources/InLoop/Account.swift  the API key in the Keychain, or the person's own Claude Code login (ADR-002)
mac/Sources/InLoop/Transcriber.swift  on-device speech recognition
mac/Sources/InLoop/Screenshotter.swift  offscreen WebKit screenshots for the builder and the opening
```
- The window is the same React app as the Electron build. Everything around it is native.
- **Audio:** the shell captures the mic and plays the host's speech through one engine, so Apple's echo canceller can subtract it. Where the devices don't support that (a USB webcam mic with separate speakers), it keeps listening and treats a voice clearly louder than the host's echo as an interruption (ADR-014). It says which on screen. `INLOOP_AEC_TEST=1` measures echo on the current hardware; `INLOOP_AEC=speex` turns on the experimental software canceller (vendored SpeexDSP in `mac/Sources/SpeexDSP`).
- **Pre-join for every meeting:** the device check (camera preview, mic level, pickers, Test speaker, an honest line about interrupting). In the room: mute (⌘D) and camera (⌘E).
- Closing the window keeps the app, and the build, running in the menu bar.
- **A Mac window, not a web page (ADR-035):**
  - The window drags from the strip along the top and from headers marked `data-drag-region`, minus anything clickable. The page reports those regions (`window-chrome.ts`, model in `src/app/shared/window-regions.ts`) and `Chrome.swift` hit-tests each mouse-down before WebKit sees it. Double-clicking them follows System Settings. Electron reads the same attribute through `-webkit-app-region` (`window.css`).
  - Menus: App (About, Hide, Hide Others, Quit), File (Close Window ⌘W), Edit (Undo through Select All, plus the system's own text items), View (Enter Full Screen; ⌃⌘F works too), Window, Help. No Settings item: settings are separate sheets on home.
  - Size and position are remembered; the Dock icon reopens a closed window around the same web view.
  - No pinch-zoom, no whole-window bounce, no Reload or Inspect Element in context menus (`INLOOP_INSPECT=1` keeps them), and chrome text isn't selectable; what was said, the trace and fields are.
  - Full screen has no traffic lights, so the meeting's and the trace viewer's headers drop the room kept for them (`data-fullscreen` on the root).
- **When something underneath fails (ADR-036):**
  - The service stopping fails every call waiting on it at once (`Service.swift`), and the shell restarts it by itself, once, after 2 seconds, while the window shows a small "Reconnecting…" pill. If it stops again within a minute of a restart, the window shows one full-window state, "Lost the connection to In the Loop's background service.", with Restart and Details (`Recovery.tsx`, in its own React root so it can make the app inert), and the menu bar item says the same and offers Restart. A meeting can't survive its service, so the mic stops with it.
  - Once a new service is ready, the window reloads to home and says what happened in one quiet line. WebKit's page process crashing reloads it the same way (a meeting in progress ends as if you'd left); the app's page failing to load is retried, and after a few failures in a minute a plain native page says so with Try again.
  - Unsent text survives those reloads: every 2 seconds the window hands the shell what's typed in its named text fields (`drafts.ts`), and after a recovery reload each draft goes back into its field when that field next appears empty.
  - Every bridge call has a time limit that fits it (`bridge-guard.ts`): 30 seconds by default, minutes for a Google export, a first voice download or starting a meeting, none for what waits on the person (a meeting turn, a permission prompt). The shell's own calls (`app.*`, `account.*`, `media.*`) keep working while the service is gone.
- **Notifications** are decided by the service (`src/service/notices.ts`) and posted by the shell. A reminder five minutes before each booking, one per project and booking (`meeting:<project>:<booking>`), always comes; the shell keeps the pending set equal to the service's plan (`notices:plan`), so a meeting held early, rebooked or cancelled loses or moves its reminder, and starting a meeting clears its project's notices. A build notice (`build:<project>`) is the nudge: at most one a day per project (ui-principles rule 8, kept in `~/InTheLoop/.notices.json`), none on a day the project's meeting is booked (that reminder says whether Claude is ready), none for a build with nothing new, and "Claude is ready" only when a build finished with changes. A click opens that meeting's or that project's pre-join (`inloop://project/<name>`). With the window in front there's no sound, and in a meeting not even a banner. Automated runs (`INLOOP_DEBUG_DIR`) write them to `notifications.json` there instead, unless `INLOOP_DEBUG_NOTIFY=1`.
- **Self-contained (ADR-015):** the packaged app carries Node and the service bundled into one file, in `Contents/Resources`.
  - Claude Code is not bundled (ADR-021). Every run uses the person's own install, found by `src/core/runtime/claude-bin.ts`; onboarding shows the installer if it's missing.
  - Speech is recognized on the Mac (`Transcriber.swift`, Apple's on-device recognizer), with whisper.cpp in the service as the fallback.
  - Screenshots come from an offscreen WebKit view (`Screenshotter.swift`, loopback only), not Chromium.
  - git comes from Apple's command line tools, which the lobby offers to install.
  - `scripts/package-mac.sh` builds, signs (Developer ID, hardened runtime) and wraps one DMG per chip.
- **Dev:** `npm run app:build && mac/build.sh`, then open `mac/build/In the Loop.app`. Logs go to `~/Library/Logs/In the Loop/shell.log`. `INLOOP_DEBUG_DIR` turns on a control hook that the smoke test uses.

### Home, and meeting early (ADR-016)
- **Home** (`src/app/renderer/src/Home.tsx`): the next meeting, upcoming bookings and each project's status (`ProjectSummary.status`: new, building, planning, in-meeting, ready, waiting, idle), plus a week calendar that shows meetings by time of day and the stretches Claude spent building (`projects:calendar`, built from bookings, held meetings and builder runs). The calendar (`WeekCalendar.tsx`, arithmetic in `calendar-layout.ts`) shows the whole day and scrolls inside its card, opening on now and the next meeting; meetings that overlap on screen sit side by side in columns, as in Google Calendar, and when that would make a card narrower than 70px the group becomes one card ("3 meetings · 9:04 PM") that lists them on hover, focus or click.
- **Waiting looks the same everywhere** (`Loading.tsx`): a skeleton shaped like the content for lists and panels, a small spinner with words for actions, nothing for the first 250 ms so fast loads don't flash, the space held so nothing jumps, and a timeout (20s; 30s for Connected tools) that turns into a plain error with Try again.
- **Ready early:** a project is ready once there's new work to show. After a build, the service writes the meeting plan, then emits `build done`, and the native app notifies the person (within the nudge limit; see Notifications above). They can join before the booked time.
- **The build runs in the background** after a meeting, so the person can go home. Joining any meeting while it runs pauses it: the service aborts the builder, drops half-done `site/` changes (`discardChanges`), and the next build picks the task up again.
- **Pins and context.** In point mode, a click on the stage pins that element. The page keeps it highlighted, and the next spoken or typed line carries an anchor: page, selector, text and scroll position (`src/core/meeting/anchor.ts`). The meeting screenshots the pinned element to `feedback/shots/`, tells the host "pinned …", and `capture_feedback` stores the element, page and screenshot with the feedback, which the builder can open. Without a pin, every line still carries what the person was looking at (the element under the pointer, how far down the page), so "this" is never ambiguous.
- **In the meeting**, a sidebar lists the plan's sections. The current segment is highlighted (`stage` events carry `segment`), and clicking one asks the host to go there. Claude's voice can be turned off to read instead (`meeting:speaking`, saved as `voice.speak`); the caption grows to the whole reply and any line can be played (`meeting:play`). With the voice on, the caption is the sentence being said.
- `scripts/ui-shots.ts` screenshots every screen and state with a fake bridge, at two window sizes, and flags sideways scrolling.

## The Electron app (ADR-008; kept until the native app is packaged)
```
src/app/main/       Electron shell: window, permissions, links, IPC → InLoopService (in-process)
src/app/preload/    contextBridge API (window.inloop); the renderer has no Node access
src/app/renderer/   React: lobby, meeting room (stage, presence, phases, transcript, cards, usage), building view
src/app/shared/     the typed IPC contract
src/core/preview/   LivePreview: contained site server + live reload + click-to-point client
src/core/voice/     SpeechToText (whisper.cpp) and TextToSpeech (macOS say, Kokoro + g2p) interfaces
```
- **`AppChannel`** is just another `Channel`, so the meeting code is identical to the CLI and evals.
- Listening is **always-on by default**, using an energy-based voice-activity detector at 16 kHz, with push-to-talk (hold space) as a setting. The mic pauses while the host thinks or speaks.
- **Pointing:** click "Point at something", then click the page. The selector is attached to your next turn as `capture_feedback.target`.
- **After a meeting,** the app runs the builder and shows progress, then renders the before/after screenshots the next meeting will open with. Building only happens while the app is open.
- **Calendar and links (ADR-010):** once the next meeting is booked, the room and the building screen offer **Add to Calendar** (opens the `.ics` in Calendar.app) and **Google Calendar** (a prefilled event). The invite's `inloop://session/…` link opens a pre-join screen; the app is single-instance, so a link clicked while it's running goes to the open window (`open-url` on macOS, argv elsewhere). Joining fulfils the booking.
- **What changed (ADR-011):** the opening shows each change as a screenshot to click or name; a change opens as a before/after with a draggable divider and a **Why this changed** link into the trace viewer. Screenshots reach the window as data URLs (the CSP allows `data:` images and nothing else new).
- **Security:** context isolation, no Node in the renderer, a CSP that allows frames only from the loopback preview, and the microphone as the only permission granted.

## The brain, sub-projects and loops (ADR-017, ADR-024)
- **`~/InTheLoop/brain/`** (the person): `about-me.md` (edited under *About me* on home) and `memory.md` (learned in one project, applies everywhere: `remember` with `scope: "everywhere"`).
- **`<project>/brain/notes.md`:** facts and references kept by the host's `save_note`.
- **`<project>/project.json`:** `{ loop, parent? }`. Older projects wrote `kind`; missing means a website with no parent.
- **Loops** (`src/core/project/loops.ts`): one way of working, as a folder. `templates/loops/<id>/` ships five (website, event, business, hobby, coaching); `~/InTheLoop/loops/` holds the person's own, which win on the same id. Each has `loop.json` (label, blurb, optional author and tags, meeting defaults, the first meeting's opening and questions), `builder.md` (what Claude makes between meetings; to the builder and the planner), optional `host.md` (how later meetings run; to the host and the planner) and optional `example/`. Text is capped (4,000 and 2,000 characters) and `defaults` is a closed, typed schema. A loop brings no skills: a Claude Code skill can declare hooks and run commands. The prepared meeting plan's key includes the loop's fingerprint, and a project whose loop isn't installed says so in the models' context. Preferences resolve as: shipped default < loop < learned memory < explicit setting.
- **The contract:** a loop changes what Claude makes and how meetings run, never which tools Claude has or where it can write. The guards never read a loop; loop text reaches the models labelled as guidance. `scripts/loop-check.ts` validates a loop; `templates/loops/README.md` is the contributor guide; `inloop loops` lists them.
- **Who reads the brain:** `brainDigest` gives the host, the meeting planner and the builder the person's brain, the parent's goal and notes, and the project's notes, capped at 6,000 characters.

## Claude's voice (ADR-018)
- **Kokoro-82M** runs in a worker thread of the service (`src/core/voice/kokoro-worker.ts`; the packaged app bundles it next to the service as `kokoro-worker.mjs`, and the Electron build, which has no worker file, runs it in-process). One generation holds its thread for the whole sentence, so on the service's thread it delayed the audio before it and everything else (ADR-025). A worker that fails to load, or isn't ready in time (45 s, or 5 min while the model downloads), is terminated and the Mac voice speaks; the next warm-up tries again.
- **Sentence by sentence, made ahead (ADR-025):** `AppChannel` speaks a reply one sentence at a time and asks for each sentence's speech (`TextToSpeech.prepare`) the moment it's queued; `kokoro.ts` makes them one at a time in order, so each is ready while the one before plays. Stopping drops what was made ahead (`discard`) and the rest of the host's response, including text after a tool call, until the host starts its next response (`hostResponse`).
- **Speaking while the host writes:** for a channel with `sayAhead`, the host session runs with `includePartialMessages`; `SentenceStream` (`src/core/meeting/speech-stream.ts`) hands each finished sentence to the channel while the model is still writing, and the finished message (`say` with `rest`) speaks only the text after what was handed over. If the finished text doesn't continue exactly from it, nothing more is spoken (`unspoken`): never the same words twice.
- **The prepared opening (ADR-025):** on the pre-join screen (`join:info`, `link:resolve`) the service makes the speech for the prepared plan's opening words. With `sayPreparedOpening`, `runMeeting` shows the opening segment and says those words as the meeting starts, and the host's first turn is the person's reply, with a note saying the opening was said. Join → first sound is about 0.3 s instead of 5–9 s.
- **No decision in silence:** in a live meeting, when the host puts a decision on stage (`ask_decision`, or `show_segment` on a decision segment) without having said anything in that response, the app says the decision's words as the host's line (`ResponseVoice` in `speech-stream.ts`; transcript, trace and caption have it), once per response. A response the person stopped stays silent.
- **Captions follow the voice:** the channel emits `spoken` when a sentence's sound starts, and the caption shows that sentence (or what the person just said). With the voice off, it shows the whole reply, as before. The transcript always has the full text.
- **Measuring it:** `npx tsx scripts/voice-timing.ts <project> <wav> [--fresh-plan]` drives the Mac app and reports Join → first audio, end of speech → first audio, and when each caption changed against the shell log (which has milliseconds).
- **The native shell plays it** through its audio engine (the shell message `play`), so interrupting works as before (ADR-014).
- **Voices:** Heart (the default), Michael, Emma, or the Mac voice (`voice.claude`).
- **Before the model is ready:** it downloads once to `~/Library/Application Support/In the Loop/models`, and the Mac voice speaks until it has loaded.
- **Pronunciation (ADR-020):** `src/core/voice/g2p.ts` turns text into Kokoro's phonemes with misaki's dictionaries (Apache-2.0, downloaded once, hash-pinned), misaki's ending rules, spelled-out numbers and simple rules for unknown words. No eSpeak, so nothing GPL ships; `scripts/license-check.mjs` fails a packaged build that picks up GPL, LGPL or AGPL code.

## Every kind of work on one stage (ADR-019)
- **Formats:** the builder writes pages (`.html`), slide decks (`*.slides.md`), documents (`*.md`) and spreadsheets (`*.csv`) in `site/`.
- **Rendering:** the site server renders decks, documents and sheets to pages (`src/core/work/render.ts`) with stable ids for pins (`#slide-3`, `#cell-B4`, `#para-7`). The stage, screenshots and before/after need nothing special.
- **The Work shelf:** `listWork` (`src/core/work/list.ts`) feeds the Work menu in the meeting's stage bar (back and forward, phone or desktop width, slide controls) and the Work view between meetings.
- **Notes:** `work:note` saves a note as feedback with a screenshot, adds a plan task linked to it, and starts a build when Claude is free.

## Outside tools: the person's Claude connectors (ADR-022)
- The app has no integrations of its own. `src/core/connectors/session.ts` opens the person's Claude Code with no tools and no prompt, lists their connectors (`connectors:list`, shown on Home as **Connected tools**) and calls connector tools over the SDK's `mcp_call` control request, with no model turn.
- **Copy to Google** (`src/core/connectors/google.ts`, `work:export`): a document goes as HTML to a Google Doc, a sheet as CSV to a Google Sheet, a deck to Google Slides through one batch of Slides requests. Only work on the shelf can be copied. Each copy is new; `.inloop/exports.json` keeps them and the Work view links the latest.
- The host and builder still run with connectors turned off (ADR-005).

## Roles

| | Host | Builder |
|---|---|---|
| Model (default) | `claude-haiku-5-5` | `claude-opus-5-5`, effort high (live edits: medium) |
| System prompt | custom: `prompts/host.md` (+ `host-transcript.md`) | `claude_code` preset + `prompts/builder.md` |
| Settings sources | none | `project` (loads the project's CLAUDE.md), `skills` allowlist |
| Built-in tools | none (`tools: []`) | `Read Write Edit Glob Grep Skill`. **No shell.** |
| Custom tools | 10–11: stage, feedback, plan, questions, decisions (with planned branches), confirmation, memory, schedule, phases; live edit only when `meeting.liveEdits` is on | 5: `screenshot_site`, `read_feedback`, `mark_task`, `queue_question`, `commit_task` |
| Caps | soft meter: on a subscription, the plan's 5-hour window (warn at 80%, wrap up at 97%); on an API key, est. meeting spend | `maxTurns` / `maxBudgetUsd` per run (the SDK's estimate, as a runaway guard), re-checked after the run |

A third role, **prep**, writes the meeting plan after each build: `claude-sonnet-5-5`, `prompts/presenter.md`, no built-in tools and one custom tool (`submit_meeting_plan`), up to 6 turns (ADR-016).

## Guardrails (ADR-003)
Layered, and every layer is one the SDK always runs:
1. `tools` decides which built-ins exist.
2. A catch-all `PreToolUse` hook:
   - rejects tools not on the role's list;
   - allows writes only inside `site/` (resolving symlinks through the nearest existing ancestor);
   - blocks `.git/`, `.env*` and app state;
   - rejects escaping glob patterns.
3. Absolute-form deny rules.
4. `permissionMode: 'dontAsk'`.
5. App-owned git, with hooks disabled, config ignored and the env scrubbed.
6. A Stop hook plus a contract re-check in code.

`canUseTool` isn't used: it never runs for pre-approved tools, and never at all in `dontAsk` mode.

## State ownership
- **ProjectStore** is the only writer of `plan.md`, `feedback.md`, `questions.md`, `decisions.md`, `sessions.json`, `memory.md` and `preferences.json`. Agents change them through typed tool operations. Writes are atomic and synchronous, and plan changes can carry an expected revision.
- **One builder per project:** an in-process queue plus a pid lock file across processes. Live edits and the between-meetings build never overlap.
- **Decisions and confirmations come from the channel,** not the model: a terminal answer or a click (M3). Confirmations are tied to the plan's content hash, so any later plan change invalidates them, even after entering `schedule`.
- **Transcripts are the exception.** When processing a recorded meeting, the host *reads* the transcript and cites the line where the person chose or agreed. The app checks that the line exists and was said by the person, and stores the quote with the record (`quote=` in decisions.md, `quote` in the trace). The interpretation itself is still the model's, so it's auditable rather than captured. M2 evals check it.
- **Cross-process safety:** managed-file mutations take a lock directory (`.inloop/store.lock`), so a meeting in one terminal and `inloop build` in another can't overwrite each other.

## The meeting state machine
`opening → review ⇄ feedback → close ⇄ feedback → schedule → ended`

| Entering | Requires |
|---|---|
| review / feedback | the agenda has been shown |
| close | the plan was updated, and no live edits are in flight |
| schedule | a confirmation for the *current* plan revision |
| ended | the next meeting is booked, or explicitly declined |

The host requests transitions with `advance_phase`; a rejection lists what's missing. The app can force `close` when the cost meter runs out. Nothing ends on a timer.

## Interaction model (building blocks for later phases)
- **`Channel`** (`meeting/channels.ts`): `nextTurn`, `say`, `show`, `choose`, `confirm`, `rate`, `note`. Implementations: `RecordedTranscript` and `TerminalChannel`. Voice comes in M3; email and Slack check-ins later.
- **`StageItem`**: site (with a selector), before_after (two commits), changes (the opening overview), slide, decision (A/B/C), question, text, agenda. The stage is data. Slides are optional. The host shows a prepared segment with `show_segment(id)`, or builds an item with `show_on_stage`.
- **Feedback targets:** `capture_feedback.target` comes from `/point <selector> | text` in the CLI, and from clicking the stage in M3.
- **Preferences:** explicit setting > learned memory (`remember`) > shipped default (`templates/defaults/preferences.json`).
- **Runs locally:** the builder only works while the app is running on the Mac. `prep_status` lets the host offer a reschedule when nothing got built, and the pre-join screen says so before you join.
- **Bookings** live in `sessions.json` as `status: scheduled` with an `invite` path and a `sequence`. A meeting started now fulfils the latest booking that's due (up to 2 hours early) or the one its link named; the meeting record keeps `scheduled_id`. Past bookings nobody joined become `missed`.

## Usage display (ADR-007)
On the person's Claude login, nothing is charged per call, so the app shows **plan usage** (the 5-hour and weekly windows, from the SDK's `rate_limit_event`) plus tokens, and never dollars. Plan usage is account-wide, so it includes the builder's work between meetings. Dollars appear only with an API key or gateway.

## Tracing (ADR-004)
`<project>/runs/<run_id>.jsonl`, one event per line, using the envelope `{v, seq, ts, run_id, role, parent_run_id?, meeting_id?, session_id?, type, data}`.
- **IDs join everything:** transcript line `L12` → `fb_…` → `task_…` → `run_…` → commit trailers.
- **Reasons:** custom tools require one as an argument. For built-in tools the reason is borrowed from the preceding text, shared across a parallel batch, or falls back to the model's summarized thinking; the trace labels which (`reason_source`).
- **`inloop trace <run> [--why|--lint]`**, where lint enforces the harness's own invariants.

## The trace viewer (ADR-009)
⌘⇧D (or **Trace** in the header) opens it over the lobby or the meeting room; a meeting keeps running underneath.
- **Runs** are grouped under the run that started them: a meeting, then its live edits and the build after it (`parent_run_id`).
- **Timeline:** one row per meaningful event. Each tool call is merged with its result and any guard denial, with the reason in the speech serif and the source of the reason labelled. Filters show only denials, errors, questions, contract violations or actions without a reason. A run still being written refreshes every 2s.
- **Interrupted runs:** a run with no `run.end` is still going only while the evidence says so. `run.start` records the writing process's `pid`; if that process is gone, or the trace has been silent for 6 hours (30 minutes for older traces with no pid), the run shows as interrupted, its length is taken from its last event, and the viewer stops polling it (`withLiveness` in `explore.ts`).
- **Why:** click a commit (or `inloop why <project> <sha|fb_id>`) to walk back from the commit to the run's steps, the task, the feedback and what the person said. From a feedback id it walks forward to every commit that addressed it. Built from commit trailers and feedback events; when a feedback event lacks a line id, the nearest preceding line is shown and labelled as such.
- **Eval tie-in:** rate a run (a 1 or 2 makes it a candidate), promote it to an eval case (dev builds), or copy the replay command. Replays spend plan usage, so they aren't one click.
- Everything is read on demand from `runs/*.jsonl`; there is no index.

## Evals and replay (ADR-006)
```
evals/cases/<name>/case.json     kind, checks, and a transcript.md or a scripted live person
evals/cases/<name>/project/      snapshot laid over a fresh project before the run
evals/history/<time>-<hash>.json one file per suite run, keyed by prompt hash
```
- `npm run eval [cases] [--repeat N] [--label x]` runs each case through `runMeeting` / `runBuilder` in a temp project and prints a scorecard.
- **Checks:** 18 types, mostly code: feedback, decisions, questions, invented facts in `site/`, tasks done, commit trailers, denials, contract violations, reason coverage, cost. `rubric` checks screenshot the site and have the grader model (default Sonnet 5.5) return `{rationale, score, pass}` as structured output.
- `inloop eval compare a b` lists only the checks whose pass rate changed.
- `inloop replay <run>` clones the project at the run's `project_head` and re-runs the same inputs (transcript, the person's recorded turns, choices and confirmations, or builder inputs) against the current prompts and tools, showing both runs side by side. `--rescore` re-maps the recorded SDK messages offline, for free.
- **The rating loop:** `inloop rate <run> 1-5 "note"` (or `/rate` during `meet`). A rating of 2 or less becomes a candidate; `inloop eval promote <run> <name>` turns it into a case skeleton with the transcript and a starting snapshot.

## Known limits (M1)
- The site must be static: there's no shell, so there's no build step (Bash returns only with a verified sandbox).
- Idle detection in streaming sessions: the host counts as idle after a result if nothing is queued in the inbox and nothing arrives within 400 ms. Before closing, the session drains: live edits land and the host answers them.
- Every new SDK session costs about 5s of startup. That matters for voice latency in M3.
