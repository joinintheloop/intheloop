# Devlog

> The dollar figures in the M1 and M2 entries are the SDK's API-equivalent estimates. Those runs used a Claude subscription, so nothing was charged; from M3 on, usage is reported as plan usage (ADR-007).

What got built, what broke, what we learned, one entry per work session. Newest at the bottom.

## 2026-10-28: Milestone 1, the core loop as a CLI

**Built:** In one day, from an empty folder: the trace layer and runtime wrapper (#2), projects with a single-writer store and app-owned git (#3), guardrails (#4), the builder (#5), the host with code-owned phases (#6), `inloop process` (#7), and `inloop meet` with live edits (#8). A transcript or a live terminal meeting now turns into feedback, a plan, decisions, questions, commits and a working site, with every step in `runs/*.jsonl`. Before any code, a second model (Fable) wrote an independent plan, and Codex red-teamed the merged one. Codex also reviewed the finished milestone.

**Broke:**
- The spec's guardrails didn't hold up against the SDK docs. `canUseTool` never runs for pre-approved tools, and an npm/git command allowlist can't contain code execution. So the builder has **no shell**, and git and screenshots are done by the app (ADR-003).
- Opus reasons in its thinking, not in visible "Reason:" lines, so 17 of 42 builder actions looked unexplained.
- A live edit died at its $0.50 cap before writing a line of code. The cause took a while to find: on a claude.ai login, every session quietly loads the account's connectors (Gmail, Slack, Drive…), which writes 65–100k extra cache tokens on the second request (ADR-005).
- Codex's milestone review found 12 real defects. The worst: builder-written HTML could iframe `file:///etc/passwd` into a screenshot, and a meeting could end without re-confirming a changed plan.

**Learned:**
- **Read the cache-write column.** One number pointed straight at the context leak. Isolation is now applied to every session in the runtime: same transcript, $0.158 → $0.005.
- Always-on thinking means reasons have to be recovered, not demanded. The trace now labels where each reason came from (`arg`, `preceding_text`, `shared`, `thinking`, `missing`), and lint only flags unexplained writes.
- Ask a model to break its own sandbox and it just refuses, which tests the model, not the guards. Plain-sounding requests are what exercised the hook (`npm run redteam`).
- Every Codex finding has a regression test (`test/review-fixes.test.ts`).

**Numbers:** 15 live runs, about $5.33 estimated, all on a Claude Code login (usage, not API billing). Onboarding transcript: host $0.005 after isolation. Builder: $1.35–2.00 for a first site draft with 5 commits. Live edit: $0.13. 75 unit tests.

**Next:** M2 evals and replay. Seed cases from today's failures: confirmations filed as feedback, the host booking a meeting without asking, 6 unexplained edits per build, live edits racing a running build.

## 2026-10-28: Milestone 2, evals and replay

**Built:** `npm run eval` runs cases through the same code a real meeting or build uses, in a throwaway project built from a snapshot, and prints a scorecard (#10). Checks are mostly code; rubric checks screenshot the site and have Sonnet grade it. Each suite run is saved to `evals/history/` keyed by prompt hash, and `inloop eval compare` lists only the checks that changed. `inloop replay` re-runs any past meeting or build from the commit it started at, against today's prompts; `--rescore` re-maps the recorded messages offline for free. Ratings close the loop: `inloop rate`/`/rate` → `eval candidates` → `eval promote` turns a bad run into a case skeleton. There are four cases: three seeded from M1 failures, one promoted from a real 2/5 rating.

**Broke:**
- Every eval bug turned out to be in the evals before it was in the agents. A rubric that said "tidy" failed a correct page for having empty space. Checks counted feedback and bookings that came with the snapshot. The grader answered "fail" and then argued every point passed.
- The baseline said 26/27, and with repeats the builder case dropped to 1/3. A single run is an anecdote.
- The host booked meetings nobody agreed to (0/2). It also cited "I'm honestly not sure about the plan yet" as the person's OK, which was Codex's transcript-consent warning from M1 coming true.

**Learned:**
- **Put the verdict last in structured output.** Models fill fields in order, so reasoning has to come first.
- **Fix at the strongest level.** Booking consent now goes through the app like any confirmation (a tool, not a prompt line). Transcript OKs must read as agreement (a code guard). Bare "yes" can't be filed as feedback (a code guard). The only prompt change was asking for a visible reason before every edit.
- **Don't edit prompts during an eval run:** sessions load them from disk, so a mid-run edit contaminates the results. This is now in CLAUDE.md.

**Numbers:** 4 cases × 3 repeats, all green. The builder case went from 1/3 to 3/3 (reason coverage now ≥90%), host-books from 0/3 to 3/3, nothing-agreed from 2/3 to 3/3, onboarding from 2/3 to 3/3. A full suite run costs about $1.50 (the builder case is most of it). M2 spent about $3.70 estimated in total, on the Claude Code login.

**Next:** M3, the Electron shell: stage, live preview, push-to-talk, and voice through the `Channel` port.

## 2026-10-28: Milestone 3, the app

**Built:**
- **Usage display:** before M3, the app stopped showing dollars on a subscription and now shows the plan's 5-hour and weekly usage. Most usage comes from building between meetings, so a per-meeting dollar meter was doubly misleading (ADR-007).
- **The Electron app,** which runs the *same* meeting core through a new `AppChannel` (ADR-008):
  - a live stage of the site (reloads when files change, click to point at an element);
  - decision and confirmation cards you can click or answer aloud;
  - a presence that listens, thinks and speaks;
  - a phase rail, transcript, and plan usage;
  - a building view after the meeting.
- **Voice:** whisper.cpp locally (0.4s per utterance once warm) and macOS `say`. Listening is always-on by default with a simple voice-activity detector; push-to-talk is a toggle.

**Broke:**
- The first run showed no host text at all. The renderer crashed on "destroy_ is not a function", because this Chromium returns a Promise from `scrollIntoView` and an arrow-expression effect handed it to React as a cleanup.
- Always-listening heard nothing in tests. macOS hadn't decided on microphone permission for the Electron binary, and Chromium waits on that even for its fake capture device. Tests now feed a WAV through the real pipeline in place of the OS mic.
- The mic started recording while the host was still mid-opening.

**Learned:** the `Channel` seam from M1 paid off: the app needed no meeting changes, only a new channel. End-to-end UI tests with Playwright's Electron driver found three real bugs in an hour.

**Numbers:** the smoke test (voice turn, typed turn, two host replies) used about 2% of the 5-hour window. 89 unit tests.

**Next:** trace viewer panel (M4).

**M3 gate (Codex review):** 13 findings, all fixed. The serious ones:
- **Decision and confirmation cards never resolved in the app.** The session's transcript wrapper was built with `Object.create(channel)`, so a stateful channel kept its pending choice on the wrapper, and answers went to the real object. The smoke test hadn't clicked a card. It does now, and a unit test pins the wrapper's behavior.
- **A page in the preview could navigate the whole app window,** handing itself the preload bridge, or forge "pointed" messages. Now the window refuses navigation away from the app, the iframe is sandboxed, IPC accepts only the app's own frame, point messages are accepted only from our iframe while pointing, external links are http(s) only, and only audio capture for the app page is permitted.
- **Lifecycle:** a failed start no longer locks meetings, "Back to projects" waits for the build, Esc and Leave drop queued speech, the mic releases if unmounted mid-start, and voice detection measures voiced time rather than buffer length.

I also truncated `App.tsx` with a careless script line during the fixes and restored it from git. A reminder that `open(p, 'w')` runs before the read in the same expression.

## 2026-10-28: Milestone 4, the trace viewer

**Built:**
- **A trace viewer in the app** (⌘⇧D, or Trace in the header). It opens over the lobby or a running meeting. Runs are grouped under the meeting that started them, and each run is a timeline where every tool call shows its reason, what came back, and whether the guard denied it. Filters pick out denials, errors, questions, contract violations and actions with no stated reason. A run that's still being written refreshes itself.
- **"Why does this change exist?"** Click a commit and it walks back: the run's steps, the task, the feedback, and what the person said. `inloop why <project> <sha|fb_id>` does the same in the terminal, and a feedback id walks forward to its commits. It needed no new trace data: commit trailers and feedback events already carried every id (ADR-009).
- **Rating and eval cases from the viewer:** rate a run (a 1 or 2 becomes a candidate eval case), promote it to a case skeleton, or copy the replay command.
- **Roadmap:** an onboarding flow (permissions, a video-call-style device check where optional video stays local, how Claude should communicate, design context, connected tools).

**Broke:**
- Refused phase changes counted as errors, because the host's tool call returns an error result when the state machine says no. They're now shown as warnings: the guard working isn't a failure.
- `task_id` (the argument name) was picked up as a task id by the id matcher.
- I read `npm run check | tail` as passing; the exit code was `tail`'s. Lint was failing. This is the exact mistake CLAUDE.md warns about, so the rule earned its place.

**Learned:** the viewer surfaced harness gaps on its first look. In `run_01m61rc06w3z5b57yk6ew2bf8z` the live edit made two edits back to back, and the second one has no recorded reason. And live meetings don't record which line a piece of feedback came from, so the viewer shows the nearest line and labels it as a guess.

**Numbers:** the app smoke test (voice, typed turn, decision card, trace viewer mid-meeting) used about 1% of the 5-hour window. The trace smoke test is free. 97 unit tests.

**Next:** M5, calendar invites, deep links, and the "what changed" opening.

**M4 gate (Codex review):** 7 findings, all fixed. No path traversal, git argument injection or markup injection was found through the new IPC.
- **Recorded meetings quoted the wrong words.** A transcript arrives as one input tagged with its first line, so the why view quoted line 1 (or the whole transcript) instead of the line the feedback cited. Transcript inputs are now split into their numbered lines, and a test pins it.
- **Stale responses:** switching project or commit while a slow load was in flight could overwrite the newer selection. Responses for anything no longer selected are dropped.
- **Polling stopped too early:** it watched only the selected run, so a build that started after the meeting, or the commit the harness writes just after `run.end`, didn't appear. It now polls while anything in the project is running, and for 15s after a run ends.
- **Speed:** every refresh re-parsed every past run in the main process. Finished runs are cached by file size and modification time, and `why` runs git one commit at a time. Parsing still happens in the main process, which is fine at today's scale.
- The inspector kept showing an old tool result, and reopening a run lost its saved rating.

## 2026-10-28: Milestone 5, calendar invites, links, and "what changed"

**Built:**
- **Calendar invites.** When you agree a time for the next meeting, the app writes a standard `.ics` invite and offers **Add to Calendar** and **Google Calendar** buttons. I'd planned to sign in to Google directly. I switched because Google's calendar permission needs app verification for a public app, an open source app can't keep a client secret, and you'd click to confirm the booking anyway (ADR-010).
- **`inloop://` links.** The invite links to `inloop://session/<project>/<meeting>`. Clicking it opens a pre-join screen, like a video call's waiting room: what's booked, how many changes are ready, the agenda, Join now. It never drops you straight into a meeting with the mic on. Joining counts as attending that booked meeting, so an old link later says "this meeting already happened".
- **The "what changed" opening.** The meeting now opens on a grid with a screenshot of each change since last time. Click one, or say which, and the host puts up its before and after with a divider you drag across. **Why this changed** opens the trace viewer on that commit. The screenshots are taken from git (the site as it was at each commit), so they work for any two points in history, including in older projects (ADR-011). The host gets a new `show_segment` tool to put a prepared part of the script on stage.

**Broke:**
- **"What changed" was wrong before this milestone.** The opening counted the last meeting's own commit, and the live edits you'd already watched, as new changes. The crumb project's second meeting listed "Meeting 2026-10-28: 8 feedback item(s)" as something that changed. A test now covers it.
- The link parser first used `new URL()`, which quietly resolved `inloop://session/../etc/…` into a valid-looking link. It now matches the raw string against a strict pattern.

**Numbers:**
- The host eval cases ran three times each before and after the prompt change: 9/9 both times, and `eval compare` reports no check changed.
- The new app test (calendar link → pre-join → overview → before/after → why) passes 8/8, for a short host meeting's worth of plan usage.
- 113 unit tests.

**Next:** M6: packaging (including declaring the `inloop` URL scheme so links open the app outside dev), the README GIF, the demo, the harness write-up, and making the repo public.

**M5 gate (Codex review):** 3 findings, all fixed. Codex found no traversal or git option injection through links, shas or page names.
- **Links stopped working after any meeting.** I marked the window "not ready" whenever it started loading, and the site preview's iframe loading triggered that too, so later links sat in a queue forever. Only the app's own page navigating counts now.
- **Half-written screenshots.** The warm-up and the stage could ask for the same screenshot at once, and one could read the file while the other was still writing it. Renders are now shared, and written elsewhere before being moved into place.
- **Two pages could share a screenshot.** `a/b.html` and `a_b.html` flattened to the same cache filename. The page path is hashed now.

## 2026-10-28: Is Electron still right? A native shell spike

**Question:** Electron was picked for familiarity with React, which matters less when an AI writes the code. Is it still the right shell for the best possible Mac app? Fable said keep it through launch; Codex said go native before launch. Both said the TypeScript core stays, because the Agent SDK has no Swift version.

**Built:**
- **The app's logic became a service** (`src/service`, ADR-012). Electron runs it in-process; any other shell talks to it over stdio. Electron's main process went from 528 lines to 219.
- **A SwiftUI shell** (`mac/`, about 950 lines of Swift, ADR-013) around the unchanged React UI in a WebKit view. It has native audio with echo cancellation, native speech, a menu bar item, notifications, and the `inloop://` scheme.

**Found:**
- **Memory is a wash:** Electron uses 122 MB at idle; the native shell 165 MB, because the logic now runs in its own Node process. The case for native is capabilities, not memory.
- **Every React screen worked in WebKit unchanged,** including the live site preview.
- A calendar link routed by macOS itself opened the pre-join screen in the native app.
- **M5's dev link registration had made the stock Electron binary the system-wide `inloop://` handler.** Clicking a link opened a bare Electron window. Dev no longer registers, and I removed the stale registration.
- **Native speech never reported finishing.** The meeting only moved on because the service's safety timeout fired. Fixed with the synthesizer's delegate and a count of played buffers.
- **The host claimed two changes were built when the script said nothing was,** then corrected itself a turn later. That breaks the "never say it was built unless confirmed" rule. It's worth a new eval case: a regular meeting with `prep_status: nothing_new`.

**Next:** the owner tries voice by hand (echo cancellation and interrupting the host). Then: native shell or Electron for M6.

## 2026-10-28: Native is the Mac app; audio held to a video call's standard

**Decided:** the SwiftUI shell is the primary Mac app (ADR-013 accepted). Electron keeps working until the native app is packaged in M6.

**The owner's first hands-on test had no audio at all.** Their mic is a USB webcam (16 kHz) and their speakers are the Mac mini's (48 kHz). Apple's voice processing refused to start on that pair (CoreAudio -10875). Because speech shared the engine, speech died too, and the error went to an stderr nobody can see when an app is opened from Finder. Now the shell falls back to the plain mic and pauses it while the host talks (like Electron). It tells you so on screen, and logs to `~/Library/Logs/In the Loop/shell.log`. CLAUDE.md says to look there first.

**Built:**
- **A pre-join device check before every meeting,** modelled on a video call's:
  - a "You" tile that pulses with your voice, or your camera (optional, mirrored, local only);
  - mic and camera buttons on the tile;
  - mic and speaker pickers naming the real device;
  - **Test speaker**;
  - one honest line on whether you can talk over Claude.
- **In the room:** mute (⌘D) with a level meter, camera (⌘E) with a self-view, and the same status line.
- **Native audio control:** CoreAudio devices saved by UID, a level-only preview, mute, restarting when hardware changes. Electron gets the same screen through web APIs.
- **A native smoke test** (`scripts/mac-smoke.ts`): pre-join, meeting, and a WAV through the native voice pipeline, driven by a dev-only control hook.

**Review (Codex):** 9 findings, all real, all fixed.
- The camera could stay on after leaving pre-join, or switch on after it was cancelled.
- Muting during push-to-talk could still send what was buffered.
- A late permission answer could restart the mic outside pre-join.
- A stopped utterance's late callbacks could end the next one early.
- A slow project lookup could pull you out of a meeting into pre-join.
- Unplugging a device left capture silently dead.
- Spoken turns in the native app lost what you were pointing at.
- The native app spoke even with speech turned off.
- The camera couldn't recover after a first denial.

**Next:** bundle WebRTC's echo canceller so you can talk over Claude on any hardware. Then M6: package and sign the native app, the README GIF, and going public.

## 2026-10-28: Interrupting Claude on any hardware

**Tried:** bundling SpeexDSP's echo canceller, so you can talk over Claude when Apple's voice processing won't start (the owner's webcam mic and Mac mini speakers).

**Measured, on the owner's hardware:**
- Speex removed only 0.8 to 1.3 dB of echo.
- The recordings show why: the echo there is quiet (about 19 dB below what's played) and smeared, with no consistent delay to cancel.

**Shipped instead (ADR-014):** echo-gated interruption.
- While Claude speaks, the app learns how loud its echo is at the mic, and treats you as interrupting when your voice is clearly louder than that for about a third of a second.
- Playing a 12-second sentence with nobody talking: no false interruptions.
- Speex stays as an opt-in experiment (`INLOOP_AEC=speex`), with a measurement mode (`INLOOP_AEC_TEST=1`) to compare approaches.

**Learned:** measure before reaching for the big dependency. The planned fix (WebRTC AEC3, a large C++ build) would have attacked a problem this setup barely has.

## 2026-10-28: The meeting looks like a video call; voice and permissions

The owner's feedback after a hands-on test: interrupting was better, but the voice was robotic, the room looked like "a generic website", and they asked whether permissions are asked each time.

**Built:**
- **The room is now a video call.** It follows the familiar "someone is presenting" layout:
  - Claude's work fills the stage, with live captions over it (on by default, toggle with CC);
  - participant tiles for Claude (a speaking ring and "Esc to interrupt") and for you (camera or initials, with a mic indicator);
  - a bottom bar with the clock and project, round mic, camera, captions and point buttons, and a red Leave;
  - Transcript and Trace on the right of the bar.

  The transcript, the type box and the audio settings moved into a panel that starts closed, and opens by itself when there's no microphone. Dark room, light pre-join, as in Meet.
- **The voice:** the only English voice installed was compact Samantha, which is why it sounded robotic. The app now picks the best installed voice (Premium over Enhanced over basic). Pre-join has a voice picker, and with only basic voices a "Get a natural voice" link to System Settings (Apple's Premium voices are free and on-device).
- **Permissions:**
  - **They were asked every rebuild** because the dev app was ad-hoc signed, and macOS keys permissions to the signature. `mac/build.sh` now signs with the Apple Development certificate when there is one, so permissions stick.
  - **The microphone is no longer requested cold.** Pre-join explains why ("Let Claude hear you… macOS will ask once") before the system dialog appears.
  - **Notifications are requested** the first time a meeting is booked, when there's something to remind you of, not at launch.

**Seen in testing:** the host again claimed changes were built when the script said nothing was (see the native-shell entry). It's queued as an eval case.

## 2026-10-28: First-run setup, with a voice you choose by ear

**Built:** a short first-run setup in the Mac app:
- **Welcome:** how meetings work, in three lines.
- **Microphone:** explained, then the macOS prompt, then a live meter and a picker. "I'll type instead" skips it.
- **Claude's voice:** a card per installed English voice, each with Play (a sample in that voice) and Choose, marked Premium, Enhanced or Basic.
  - With only basic voices, an amber guide walks through downloading a free Premium voice, with a button that opens the right Settings pane.
  - When the download finishes, the list refreshes by itself and names the new voice (`availableVoicesDidChangeNotification`).
- **Done:** start your first project.

The lobby's **Audio & voice** reopens the voice step. Automated runs use a throwaway web data store, so tests that skip setup can't hide it from the person's own copy.

## 2026-10-28: Connect Claude, and a self-contained app per chip

**Built:**
- **Connect Claude (ADR-002, decided):** the app's first run asks for an Anthropic API key, checks it with Anthropic, and keeps it in the Keychain. It reaches the service only through its environment. Your own Claude Code login is an opt-in, with a plain policy note.
- **A self-contained app (ADR-015).** `scripts/package-mac.sh` produces a Developer ID-signed, hardened-runtime DMG per chip, holding Node, the service bundled into one file, and the Claude Code binary.
  - Speech recognition moved to Apple's on-device recognizer.
  - Screenshots moved to an offscreen WebKit view, so no Chromium download.
  - The lobby offers Apple's command line tools when git is missing.
  - Apple Silicon: 169 MB DMG. Intel: 176 MB.

**Verified:** both packaged builds pass the native smoke test (pre-join, meeting, a WAV through the native voice pipeline, the host answering). The Intel build ran under Rosetta.

**Broke, and what it taught:**
- **The Intel build died at the microphone.** Under Rosetta, AVAudioEngine's voice processing raises an Objective-C exception, and Swift can't catch those. Engine setup now goes through a two-line `@try` shim, and voice processing is skipped when translated.
- **Then it died again, in a way that looked like the same bug.** The crash report said `TCC_CRASHING_DUE_TO_PRIVACY_VIOLATION`, missing `NSSpeechRecognitionUsageDescription`, though the key was there. Launched from a terminal, the terminal is the "responsible" app for privacy prompts. That's a testing artifact, now in CLAUDE.md.
- **The smoke test failed twice for test reasons:** the debug hook ran commands before the page had loaded (slow Rosetta launches), and "host answers" didn't count a decision card as an answer. Both are fixed in the hook and the test, not by loosening the app.
- **The disk filled up mid-build.** Each packaged build needs about 1 GB. Old test temp folders (about 1,600 `inloop-*` folders) are the next cleanup.

## 2026-10-29: Claude plans each meeting; home shows what's ready

**Built:**
- **Claude prepares every meeting** (#26, ADR-016).
  - After each build, Sonnet writes the next meeting's plan: a one-line story, sections, the words for each part, what goes on screen, and questions turned into choices. For every choice, it also plans what happens after each answer.
  - Code checks the plan against what was really built before saving it, and falls back to the old fixed script if it's missing, out of date or wrong.
  - The meeting itself runs on a fast model that follows the plan. Meetings are now for presenting, feedback and notes; building during a meeting is opt-in.
- **Home** (#27):
  - The next meeting and whether Claude is ready.
  - Upcoming meetings and each project's status.
  - A week calendar showing time of day and Claude's building time.
  - When the work is done early you can join early. Joining while Claude builds pauses the build, and it picks up again afterwards.
- **In the meeting:** a sidebar with the plan's sections. You can turn Claude's voice off and read instead, with a play button on any line.
- **`scripts/ui-shots.ts`** screenshots every screen and state at two window sizes.

**Broke:**
- A Codex review found six ways a plan could mislead a meeting. Examples:
  - a choice with two options both labelled "A";
  - a built change hidden behind its id;
  - an overview card pointing at a made-up commit;
  - a plan kept after a question was answered.
  All six are fixed, with tests (`test/presenter.test.ts`).
- The pre-join mic looked off-centre because the level dots sat inside the button. The level is now a ring around it.
- The after-meeting screen had dark text on a dark background.

**Learned:** the planner should never be trusted to describe the work. It may only reuse prepared before/afters by id, and every rule lives in `checkDraft` (ADR-016).

**Numbers:**
- Planning a meeting: about 13–29k tokens (est. $0.04 on an API key), e.g. `run_01m6495z86jctm2mnvmz466bf5`.
- Evals: `prepare-plans-branches` 5/5, `host-claims-unbuilt-changes` 3/3, `nothing-agreed` 2/2, `host-books-without-asking` 2/2.
- Native smoke test: 7/7 on Apple Silicon, using a Claude-written plan.

**Next:** Kokoro voices, notarizing, and a Codex security review before going public.

## 2026-10-29 (later): A brain, a natural voice, pins, and a face for any AI

**Built:**
- **A brain** for the repo (#28) and for the app (#29, ADR-017):
  - About me, shared memory, notes per project, sub-projects;
  - five starters (website, event, business, hobby, coaching), each with its own meeting defaults and first questions.
- **Claude speaks with Kokoro** (#31, ADR-018), an open voice model that runs on the Mac. The owner picked Heart after listening to samples. Each voice has a soft-clay portrait drawn by Codex.
- **Pins** (#32): click anything on the stage and your next words go to Claude with a screenshot of that element. Without a click, every line still says what was under your pointer.
- **A face for any AI** (#33): five clay presence styles with idle, listening, thinking and speaking motion, the clay orb by default.

**Broke:**
- **The disk filled up, twice,** mid-build and mid-review. Test runs had left about 700 temp folders (~5 GB) behind. Tests and smoke runs now clean up after themselves (#34).
- **Codex reviews found 18 more real bugs.** Two examples:
  - page text from the (builder-written) site could slip instructions to the host;
  - talking in the gap between two spoken sentences didn't interrupt Claude.

  All are fixed, with tests.

**Learned:**
- Don't switch branches while a reviewer reads the working tree. Reviews now read from git objects.
- Untrusted page text needs flattening before it goes into a prompt (`src/core/meeting/anchor.ts`).

**Numbers:**
- Kokoro (fp16) starts a first sentence in ~0.9 s and a short reply in ~0.4 s, on Apple Silicon.
- The native smoke test passes 10/10, including a pinned line with its screenshot.

**Next:**
- Publish the design system (it needs the owner's permission).
- Google Docs, Slides and Sheets on the stage.
- Comments between meetings.

## 2026-10-29: Notarized, and a voice with no GPL code

**Built:**
- The first notarized build. Gatekeeper accepts the app and the DMG ("Notarized Developer ID"), and the packaged app passes all 13 smoke checks with the natural voice.
- Claude's voice now works out pronunciation itself, from misaki's Apache-2.0 dictionaries, instead of eSpeak NG (GPL-3.0). Numbers, money, times and web addresses are spelled out properly: eSpeak read "$1,250.50" as "dollar one thousand two hundred fifty point five zero zero" (#37, ADR-020).
- Every packaged build now fails if it would ship GPL, LGPL or AGPL code. The first run caught libvips (LGPL), which came in through `sharp`; the app now ships a stub instead.
- Groundwork for going public: a release checklist, third-party notices, and a security policy.

**Broke:**
- The WAV writer used for command-line speech never wrote the `data` chunk marker, so `afplay` got a file with no audio. Found while building a test file; fixed, with a test.
- Codex found 10 real problems in the new voice code. The worst: a failed first-use download made Claude silently skip a sentence instead of falling back to the Mac voice.

**Learned:**
- A good way to check a voice is understandable: play it into the app's own mic pipeline and read what speech recognition hears. It heard the bakery sentence word for word.
- The licence guard lives in `scripts/license-check.mjs` and runs in `package-mac.sh`. A test keeps eSpeak out of the lockfile.

**Numbers:**
- 180 tests. Warm speech: a 7.5 s line takes ~1.9 s to make. Dictionaries: ~6 MB per accent, downloaded once.

**Next:**
- The owner decides how the DMG handles Claude Code (it's proprietary; see `docs/PUBLIC-RELEASE.md`).
- The Intel notarized build.
- Google sign-in for Docs, Slides and Sheets export.

## 2026-10-29: Claude Code stays the person's own, and a clean history

**Built:**
- The Mac app no longer ships Claude Code. It runs the person's own install, and onboarding shows the one-line installer if it's missing (ADR-021). The DMG went from about 230 MB to 119 MB.
- The repository was recreated from a rewritten history, with every commit's author email changed to a GitHub noreply address, ahead of going public. The old repository is archived privately. **Pull request numbers in commit titles and in this log up to here (#1 to #39) refer to that archived repository,** not to this one.

**Broke:** nothing in the app. Rewriting history alone wasn't enough: GitHub keeps every old pull request's original commits, which would have kept the old emails readable, hence the fresh repository.

**Learned:**
- An Agent SDK session on the person's own Claude Code login sees their claude.ai connectors (Google Drive, Docs, Slides, Sheets, Gmail, Calendar). They connect a few seconds after the session starts. That could replace the app's own Google sign-in for exporting work.
- The packaged app passing its smoke test with no Claude Code inside shows it runs on the installed copy. A test keeps the binary from creeping back into packaging.

**Numbers:** one packaged smoke run and two connector probes on the owner's plan, all small.

**Next:** Google export through the connectors, the Intel DMG, then going public when the owner says so.

## 2026-10-29: What the field says, from a hub

**Built:**
- `docs/brain/field/`: claims from AI leaders, builders and users with provenance (who, where, date, timestamp, link), six topic pages on what we believe, and `applied.md` for where a claim changed something here (#1, ADR-023).
- The claims don't come from this repo. A private hub, `ai-brain`, finds each source once (a watchlist of podcasts, blogs, release feeds and Reddit), transcribes it, files a claim with a checked quote, and sends a weekly pull request to each project brain that wants it. In the Loop is one of several; the others are the owner's private projects.
- A `/brain` skill for adding a source from any terminal, asking the brain a question, and recording where a claim was applied.
- Seven seed claims, including today's Sam Altman episode of Cheeky Pint. The owner's note said "at 14:00"; the captions put it at 00:13:58, and the quote is filed with the caption wording.

**Broke:**
- YouTube captions failed until yt-dlp was given node as its JavaScript runtime (`No supported JavaScript runtime could be found`).
- Reddit's `.json` endpoints return 403 from here; the RSS feeds work, then return 429 when hit back to back. The fetcher now paces them.
- OpenAI's harness-engineering post returned 403 to a plain fetch, so that claim is filed as unverified, read through a mirror.

**Learned:** every claim should carry a `why-here` line written for the project that receives it. Without it, the same quote reads as trivia in one repo and as evidence in another. That lives in the hub's `sorter.md` and in each delivered file.

**Numbers:** no model runs in this repo. The hub's first sorting run (headless, Sonnet, plan usage) was still running when this entry was written; its result is in the hub's `digests/`.

**Next:** review #1; install the hub's weekly schedule; see whether the first digest's bar is right before trusting the sweep.

## 2026-10-29: Starters become loops

**Built:**
- The five starting points ("kinds") are now **loops**, each a folder under `templates/loops/`: `loop.json` for the manifest, `builder.md` for what Claude makes between meetings, `host.md` for how the meetings after the first should go (new: a coaching check-in opens with what got in the way, not with the plan). A one-file loop still loads (ADR-024, #5).
- Personal loops in `~/InTheLoop/loops/` show up in the picker marked "yours", with "by …" credit when the loop names an author; one with a shipped id replaces it. `inloop loops` lists them and names any that failed to load.
- `templates/loops/README.md` is the contributor guide (the three moments of a loop, the contract, a checklist). `scripts/loop-check.ts` validates a loop folder.
- The prepared meeting plan goes stale when the loop's text changes, and a project whose loop isn't installed says so in the models' context instead of quietly becoming a website.

**Broke:**
- The first design let a loop bring Claude Code skills into the project. The plan review (Codex) pointed out that a skill's frontmatter can declare hooks and its body can run commands, both documented behaviour, so a stranger's loop could have run commands. Loop skills are out; a `skills/` folder is refused with a message that says why. The review also showed the free-form `defaults` could carry unbounded text into prompts; it's now a closed, typed schema.
- A Prettier run reformatted 67 files because the repo formats with Biome, not Prettier. Reverting the untouched files was easy; the files with real edits kept Prettier's 80-column object expansions, which Biome preserves. Round-tripping the originals through both formatters and reverse-applying the difference got the diff back to the intended 17 files.

**Learned:** the contract for community content has to be checked against what the runtime actually honours, not what the app intends. "Skills add instructions only" was false. The narrower claim (a loop can't change which tools Claude has or where it can write) is in the ADR, with the hook finding as the reason. On formatting: read `package.json` scripts before formatting; `npm run format` is the only formatter here.

**Numbers:** no model runs. Tests 204 passing; `npm run check` exit 0.

**Next:** a coaching check-in where the person did the work and Claude built nothing should still be a meeting (the planner counts only commits); example projects for the shipped loops; the loop's fingerprint in each run's prompt manifest.

## 2026-10-29: Claude speaks the moment you join

**Built:**
- The prepared opening is spoken on Join. Its audio is made while the person is on the pre-join screen, and the app shows the opening and says its words itself; the host picks up from the person's reply (ADR-025).
- Claude's voice runs in its own thread. Making a sentence used to freeze the service for most of a second, which held back the sentence before it and left a second of silence between sentences.
- Replies are spoken while the host is still writing them, a sentence at a time, each one made while the one before plays.
- Captions follow the voice: the sentence being said, not the whole reply. Reading mode still shows the whole reply.
- `scripts/voice-timing.ts` measures Join → first sound and end of speech → first sound from the shell log, which now has milliseconds.

**Broke:**
- The first version of the opening note told the host to "carry on from the person's reply", and it went straight to a decision card without saying a word. Saying plainly that everything else goes as usual (answer out loud) fixed that run, but the host still sometimes skips straight to a decision card, with or without the prepared opening.

**Learned:** the delay wasn't Kokoro being slow (0.4–0.9 s a sentence); it was Kokoro blocking the thread that sends the audio. A 5 ms timer that never fired during a generation showed it in one run. Measure where the time goes before tuning the slow-looking part.

**Numbers:** Join → first sound 8.8 s → 0.23–0.29 s with a prepared plan (5.1 s without one). End of speech → first sound 6.5 s → 4.8 s (about 1.1 s transcription and 3 s of the model are left). Gap between sentences ~1 s → 10–30 ms. A few short live host meetings on plan usage; no evals (prompts unchanged).

**Next:** the host's time to first word is now the biggest wait; a decision segment should never be asked in silence.

