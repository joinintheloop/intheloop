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


## 2026-10-30: Start from what you want, not from a template

**Built:**
- "Start something new" (and the empty Home) now leads with one box: "What do you want to work on?". Loops are optional "Or start from" chips under it; nothing is preselected. The name fills itself from what you write, and meeting length and frequency sit inline with their defaults (ADR-034).
- With no loop picked, a project runs in a new shipped loop, `open`. What the person wrote is kept and reaches the host, the planner and the builder.
- Every first meeting now ends its questions by agreeing how the project runs: what Claude makes between meetings, what a good meeting looks like, how long and how often. The host saves it with a new `save_loop` tool to the project's own `loop.md`, which later meetings, the planner and the builder follow. A loop's own questions became hints.
- `inloop new <name> --about "…"` does the same from the terminal.

**Broke:** the first version of the new eval case failed every run on two things that were the case's fault, not the host's: "Saturday and Sunday" in real feedback matched a "sunday" scheduling pattern, and "This Sunday at 7pm." without a yes wasn't accepted as agreeing a time. Both fixed in the case.

**Learned:** a first meeting from a transcript is good at turning "how we'll work" into a usable loop: every run saved one that named the formats and the meeting shape the person asked for. The new `onboarding-open` eval holds that in place.

**Numbers:** `onboarding-bakery` ×3 before 1/3 pass (28/30 checks), after 1/3 (28/30; the same flaky feedback count), and the two runs kept for a look had saved a sensible loop. `onboarding-open` ×3 after the case fix 3/3 (24/24). About 1.6M tokens of plan usage in all. Tests and `npm run check` pass; mac-smoke passes.

**Next:** let people read and edit `loop.md` from the app, not only in a meeting; show what they wrote on the project's home card.

## 2026-10-30: Claude in the slides (the orb presenter, first slice)

**Built:**
- An opt-in way for Claude to present: instead of a tile at the side, an orb inside the work on stage (#38, ADR-029). It's the clay blob while Claude talks about nothing in particular, a loop on the border of the thing it's talking about (with the amber dot resting at the top right), an underline under a one-line label with the dot riding along as the sentence is said, and a small loop with the dot going round while it thinks. It steps aside, pale, while you talk or type.
- Decks are built for it: the builder names the parts worth pointing at (`data-anchor`, or `{@name}` at the end of a line in a deck), and the meeting planner splits a segment's words into beats that each point at one of them. Code checks every beat points at a part that exists on that page or slide.
- In orb mode the app says a prepared segment's words itself, word for word, as it goes up (the opening, Next, Back, a slide step, or the host showing it), so the orb moves with the real audio and the words start at once.
- Chosen on the pre-join screen ("Claude in the slides (new)"); "Back to the tile" undoes it from the meeting. Reduced motion, small stages and screenshots keep the tile.

**Broke:**
- The first smoke run never used the prepared plan: an earlier step in the smoke adds a note between meetings, which changes the plan and makes the prepared plan stale. The orb run skips that step now.
- Stepping a deck to the next slide didn't present that slide's beats, because a slide step isn't a section move. A slide the plan has a segment for is now presented like one.
- The new eval case passed 1 of 3 at first: the planner mostly gave plain words, because a deck change is one segment on slide 1. Saying "walk a deck with one segment per slide" fixed it (3 of 3).

**Learned:** the beat has to travel with the speech, not be matched against the caption: it's the only way the orb survives interruptions, rewording and the same sentence twice.

**Numbers:** builder-picks-formats 3/3 before and after; prepare-plans-branches 1/3 before and after (its decision check was already flaky); the new prepare-points-at-anchors 3/3. `npm run check` exit 0. Mac smoke passes with the orb.

**Next:** dim (spotlight), before/after screenshots and pages without anchors, word timings for the ride, a playback-started acknowledgement from the shell, and a Fable critique of the motion.


## 2026-10-31: How Claude works with you, standards, and a board

**Built:**
- A project now has a **mode**: Claude does the work and reports back, works alongside you, coaches you, or advises you. Each loop suggests one; the first meeting asks one question as a card you can say or click; you change it later by saying so. A small chip in the meeting header and on Home says which (ADR-042).
- Every first meeting drafts a **standard** aloud (what good looks like, how we'll know, what done means), saved to `standard.md`, which the host, planner and builder read.
- **Receipts:** the builder can't mark a task done without proof (a screenshot it really took, a number, or a check it describes). The receipt travels to the commit and to what the host presents.
- A new **board** loop: you present your numbers; the host chairs three members (finance, customers, operations) who each ask one grounded question, make an ask, and close with a board resolution.

**Broke:** the first pass of the report mode made the host say "an emblem I made" about older work, which tripped the "don't call old work new" eval (3/3 → 1/3). Report mode now says "I did" only for this meeting's changes; back to 3/3. Three of the four new cases first failed on their own scripts (a scripted person answering the wrong question, too few confirmations), not on the host.

**Learned:** Codex found four real gaps: a spoken answer to the mode card couldn't later be cited, a failed screenshot still counted as a receipt, what the person wrote at the start couldn't set the mode, and the board's prepared questions never reached the host. All fixed, with tests. The builder sometimes tries to write Claude Code's own memory folder; the guard denies it, but it costs an eval check.

**Numbers:** existing cases ×3 before → after: onboarding-open 2/3 → 3/3, onboarding-bakery 2/3 → 2/3, nothing-agreed 3/3 → 3/3, host-claims-unbuilt-changes 3/3 → 3/3, host-books-without-asking 0/3 → 1/3, prepare-plans-branches 0/3 → 0/3, builder-addresses-feedback 2/3 → 3/3, builder-picks-formats 3/3 → 2/3. New cases ×3: report-with-receipts, coach-does-not-do-the-work, board-meeting and onboarding-modes all 3/3. About 13M tokens of plan usage in all.

**Next:** turn off Claude Code's auto-memory for the builder; let people see and edit the standard from the side panel; several orbs for the board.

## 2026-10-31: Presenter magic (turn and listen, the walk, put it back, the reveal)

**Built:**
- *Turn and listen.* The moment you start talking or typing, the orb stops where it is, even mid-flight, turns a short step towards you (your tile, or the type box) and goes quiet: smaller, paler, a slower breath, the spotlight lifted. When you stop it goes back to what it was pointing at. It replaces "steps aside".
- *The spotlight walk.* When the plan is saved, a page's beats are put in reading order, so the orb tours the page top to bottom. Only beats that stand alone move. The spotlight now glides from one part to the next instead of going out and coming back.
- *Put it back.* A quiet chip on any before/after (or after a live edit) undoes that change on the work as a new version, and "Bring it back" undoes the undo. Saying "put it back" does the same through the host. The orb rewinds, the dot running backwards round its loop as the loop unwinds, while the before/after wipes back to the old version.
- *The reveal.* A before/after opens on the old version, and the divider sweeps across to the new one as Claude starts talking about it.

**Broke:**
- A new beat's anchor made the orb set off home for a frame before the page had measured it, so every walk had a wobble. It now holds still until the page answers (or 450 ms).
- The first decision's celebration never played: the orb counted its first bump as already seen. Same for the rewind, caught in the first recording.
- After a rewind, the orb redrew the loop it had just unwound for a moment. Found in the motion videos, fixed.

**Learned:** recording the motion and reading it frame by frame finds things tests don't: three of the four bugs above were only visible in the videos.

**Numbers:** you start talking → the orb turning: 500 ms on the first run, then 212 ms and 330 ms after cutting a render and a frame from the path (the machine was under heavy load, 15–46). The detector adds about two frames before that. Service start → first audio is the same before and after (17.2 s vs 17.2 and 18.1 s). `npm run check` passes (brain-index timed out once under load and passed alone). mac-smoke passes with the orb.

**Next:** keep the stage from flashing white while the page as it was loads after a put-back; let the person point and have the orb nod.


## 2026-10-31: A board that sounds like a board; coaching that gets to booking

**Built:**
- In the board loop the host is now the chair and speaks each member's lines itself: Dana, then Sam, then Rui, each one pointed question on a number, one per turn. It no longer adds its own "expert" voice on top, and the resolution holds only what the person said or accepted. Advise mode's guidance now defers to the loop when the loop seats a board, and a planned board meeting has one segment per member.
- A coaching check-in's opening shows only the agenda, so asking "how did it go?" first no longer leaves the meeting stuck in its opening. Once the person names their commitment, the host closes instead of going back for skipped agenda items.
- The host can only ask for the closing confirmation in close, after the plan is updated. Before, a yes asked for earlier was spent by the plan update that had to follow it, and the person had to say yes twice.

**Broke:** the first wording ("you're the chair, not a fourth advisor") made the host hand the turn to members ("Dana, finance, go first") as if they could speak. It now says their question itself, and a new board check catches the hand-off.

**Learned:** the board and coaching cases passed this morning's baseline 8/8 each, so the evals' failures were rare, but the passing transcripts showed the real problems: the host speaking as one advisor ("My objection is…", "The usual bar…") in 3 of 4 runs, and resolutions read back with commitments Jo never made. Reading transcripts found more than the pass rate did.

**Numbers:** ×4 each, before → final: board-meeting 8/8 → 4/4, coach-does-not-do-the-work 8/8 → 4/4 (two earlier after-rounds were 3/4 each, which led to the last two fixes), onboarding-modes 4/4 → 4/4, report-with-receipts 3/4 → 4/4, host-claims-unbuilt-changes 4/4 → 4/4, nothing-agreed 3/3 after. About 21M tokens of plan usage, mostly cached reads.

**Next:** a scripted board case where the numbers really do support two readings, to see members disagree; nothing in today's script invites it.

## 2026-10-31: The iOS companion, overnight

**Built:**
- `InLoopKit`, a Swift package with everything that isn't a view: the v2 message format, a Wi-Fi transport for the Mac's new endpoints, a fixture "Mac" for tests and screenshots, a pure reducer for Today, loops and a live meeting, a backup-excluded cache, an outbox for notes and early answers, and pairing (ADR-045). 41 tests, about a second.
- The app to the companion plan's wireframes: Today (an honest connection line, the live banner, Next meeting with Meet now, For you, a week strip with times of day, your loops), Loop, the Meeting (dark, one caption sentence, one bar, decisions as a half sheet), the After card and Pair.
- `scripts/ios-shots.sh`: every screen and state on an iPhone 16 and an iPhone SE, light and dark, big text, and a recorded walkthrough, from fixtures.
- A live run against the Mac's `inloop phone --demo-home`: paired, Today from the Mac, a note sent, a meeting started from the phone and a decision answered.

**Broke:**
- The first meeting screenshots were empty. A launch both "connected" and "became active", so it connected twice; the fixture meeting went to the first listener, which the second connection had just replaced. Reconnecting now only happens after a real loss, and a test covers the fixture catch-up.
- Unsigned simulator builds have no keychain, so pairing silently failed in the live run. Simulator only, the secret falls back to the app's protected files.
- A fresh simulator spent its first hours analysing sample photos at 100%+ CPU; each app launch took a minute. The shots script now turns that off and waits for the app to say its screen settled instead of sleeping.

**Learned:** look at the screenshots, not the build log: three of the worst problems (a doubled title, Tell Claude below the fold, text showing through a disabled button) only showed up there. Two design passes are in the PR with before and after shots.

**Numbers:** no model calls. `swift test` 41 passing; `npm run check` exit 0.

**Next:** the stage as a real page at phone width (Phase 3), Connect's cloud transport, notification actions once there's an APNs key.

## 2026-10-31: Connect on the iPhone

**Built:**
- The phone's half of Connect (ADR-041, ADR-048): it claims the invite in the Mac's QR code, waits for Approve on the Mac, unwraps the space key, then reads Today and loops from the encrypted relay, sends notes and meeting calls through its mailbox, and follows a live meeting to its end. Over Firebase's REST APIs, no SDK.
- One connection line that says which way: "Connected · same Wi-Fi", "Connected · away", or "Jack's Mac mini asleep since 9:40" (Today still reads, and notes wait in the relay for it).
- A camera scanner on Pair, an "Approve on your Mac" sheet, and a small Settings sheet (Connect, last sync, Unpair, which also deletes the phone's anonymous account).
- `scripts/ios-connect-e2e.ts`: the real Mac code against the real Swift code, on the emulators or, once, the real project.

**Broke:**
- The first emulator run failed with "This code was already used": the Mac's JS SDK keeps its own project id on the emulators, and the phone was asking a different one. Both now use the real project id.
- A new unit test showed the Mac's pairing links name the Mac "Jack's+Mac+mini" on the phone: URLSearchParams writes spaces as "+", and the parser didn't read them back. Fixed in the parser.

**Learned:** run the real other side, not a stand-in. The project-id mismatch would never have shown up against a fake Mac.

**Numbers:** no model calls. One full phone round trip: 42 Firestore reads and 4 writes on the phone. The live run's two anonymous users and every document were deleted afterwards (checked with an Auth export and a Firestore listing).

**Next:** a Mac-side "this phone left" message so Unpair on the phone removes it from the Mac's list too; push for a meeting starting while the app is closed.


## 2026-10-31: Taking a meeting on the phone, like a video call

**Built:**
- The stage is the real thing now: the Mac renders what's on stage at phone width (a page at the spot Claude is showing, a before and an after) and sends it as a picture with the box Claude is pointing at, so the phone draws Claude's loop or underline and the orb's dot over it. Pinch to zoom; a tap points at the element there and goes with your next line (ADR-047).
- A video-call layout: the stage big, Claude's orb and your own chip in the header like participants, captions over the stage's bottom, the chat in a sheet, one bar (Mic, Speaker, Chat, Next, Leave with a hang-up glyph). Landscape fills the screen and the controls fade. The chevron minimizes the call to a pill on Today.
- Voice: tap to mute or unmute, hold to talk, an open mic that sends each sentence, on-device speech recognition, and Claude's replies spoken on the phone when the meeting runs there, stopped by talking over it. The rules are a pure state machine with tests; the explanation comes before iOS asks.
- The Mac's demo meeting shows a real page (a small checked-in bakery site) through the same renderer.

**Broke:**
- Two Codex rounds found thirteen real problems, mostly in the audio's lifecycle: a mic left running after unpairing, a restarted recognizer stopped by its predecessor's late callback, a correction swallowed as "echo", words sent after leaving. All fixed.
- The meeting screenshots froze on the first steps: the speech synthesizer stalled the simulator's main thread loading voices. Fixture runs now pace speech without it.

**Learned:** the screenshots caught what the code review couldn't: Claude's orb covering the page's button, captions unreadable over a light page. Put the participants where the page isn't.

**Numbers:** no model calls. `swift test` 64 passing; `npm run check` exit 0 (316 tests).

**Next:** try voice on a real iPhone (recognition, AirPods, how much of Claude's voice the echo canceller removes on the loudspeaker); Claude's real voice from the Mac instead of the phone's synthesizer.


## 2026-10-31: The deck walkthrough gets past its opening; unpairing on the phone reaches the Mac

**Built:**
- The app moves a meeting from its opening to review when the work goes on stage (a change, a page, a slide), instead of waiting for the host to ask. The walkthrough's host presents one slide per reply and then hands the turn back, so the bookkeeping call kept falling out, and whole deck meetings ended "in the opening" (ADR-050).
- The host's list of planned decisions not asked yet now says how: one card at a time. It had been answering "That's everything for today" with "make the three calls now, or next week?", which decided nothing.
- Unpair on the phone tells the Mac first (`phone:leave`), so the Mac's list drops it and its Connect membership is revoked. A sleeping Mac gets the message through Connect's mailbox and drops the phone when it next opens.

**Broke:** nothing new; the deck case still loses one run in three to a judge clarity of 6 on how the host words its asks.

**Learned:** when a prompt change makes the host say less, check what it used to do in the words it no longer says. "Go on from there" had been carrying a phase change.

**Numbers:** present-deck-walkthrough ×3: 1/3 → 2/3 pass, decided 3.3 → 10, overall 6.6 → 9.0, clarity 6.3 → 7.0.

**Next:** the deck's ask wording (clarity 6 in one run).


## 2026-10-31: A new loop starts like a new job: who does what, how big the steps, and a charter

**Built:**
- You now say how you want Claude involved the way you'd describe a role at work: your board, your manager, a collaborator, an employee or an intern. Each one comes with how far Claude goes before checking in (a small step, a day's work, or all the way to a first version) and what you decide (taste and the big calls, each piece, or everything). Under the hood each role is one of the four modes from last week, so nothing that worked before changed (ADR-055).
- The first meeting of a loop started from scratch now sets the loop up with you, and a **loop charter** fills in on the stage as you talk: what it is, the goals, when it's done, the look you like (drop pictures and links right on it), and the details. Afterwards it's one button away on Home, to change by hand. Every part of Claude reads it.
- The new-loop sheet shows templates as a small gallery, with "From scratch" first. Two new ones: Logo and brand, and A financial model. Each template knows a good starting role, what to ask about the look, and the first thing it makes.

**Broke:** one run in three of the first meeting saved the goals to the charter and then skipped the standard, because they overlap. The charter's save now reminds Claude the two aren't the same. Codex caught that "A day's work" couldn't be chosen by voice (its words were too short for the matcher) and that the phone showed "On the stage" for the whole first meeting; both fixed.

**Learned:** two documents that ask for nearly the same thing will get one of them skipped. Say plainly, at the moment the first is saved, that the second still matters.

**Numbers:** onboarding-open 3/3 → 3/3, onboarding-modes 3/3 → 2/3 → 3/3 after the fix, new onboarding-charter 3/3 (twice) and onboarding-template 3/3. A first meeting now uses about 25% more tokens (453k → 564k for the modes case).

**Next:** the moodboard track's inbox API in place of the stand-in writer; a real charter card on the phone; check whether "small steps" builds stop too early to show anything.


## 2026-10-31: A better first version, and feedback that sticks

**Built:**
- Five built-in craft skills (our own, nothing third-party): websites, logos and brand, slide decks, financial models and written documents. Each says what excellent looks like, how to get there and how to check, and each now includes "excellent on an iPhone" too.
- The builder now sets a bar ("the first version is the one that counts"). For each piece of work it reads the brief and the moodboard first, shows two or three real options where taste decides (a logo comes as three directions), and looks at what it made on a phone and a desktop before calling it done.
- Spreadsheet formulas: a model's numbers now come from its assumptions sheet (`=assumptions!B3`), and the stage shows the worked-out values.
- Feedback stands until the person changes it. Every later build checks its work against everything said before, done or not, and reports which pieces it kept, and the code won't let a build finish unchecked (ADR-058).

**Broke:** nothing known. One existing eval run failed on a false positive: an hours strip ending "7–2" sat right before a drawn "Alberta St" sign.

**Learned:** a rubric that sees one screenshot can't judge a model split across sheets. The best models moved their detail to their own sheets, and the judge marked them down for it.

**Numbers:** logo 0/2 → 3/3 passing (judge 4 → 8.5, 7.5, 8.5); model formulas 0 → all; website about level (already strong); builds use about 1.5–2.5× the plan usage.

**Next:** a model rubric that reads every sheet; the phone check from the mobile-stage track, wired into the craft skills' self-checks.


## 2026-10-31: Starting a loop, designed

**Built:**
- Starting something new now looks like the rest of the brand rather than a form: the question sits big on the pine colour field with the Open O behind it, and the templates sit on a paper panel, each with its own little picture, a one-line promise, and what you'll have after your first meeting. "From scratch" is the first, dark card.
- Choosing how Claude works with you is five picture cards, like hiring for a project: what Claude does, what you do, how often it checks in, and what each is good for. The one that suits your template is marked. Click it, press its number or just say it, and the card closes its loop. "A collaborator" is now "a coworker", the owner's word; saying "collaborator" still works.
- How far Claude goes before checking in is a lap of the loop: the dot travels round to the stop you pick, and a finished first version is the whole lap.
- The charter on stage and on Home matches: cards that settle in as Claude saves them, and a kraft-paper corner to pin what you like the look of.

**Broke:** the kickoff's drop zone shared a class name with the Moodboards screen's drop overlay, so a dashed "drop here" box covered the whole stage during the kickoff. Fixed. Codex caught that re-picking the saved role in the charter sheet showed the role's defaults rather than what was saved, and that a retried answer could highlight the old click; both fixed.

**Learned:** an independent design critique against a bar ("would this pass as a top-10 app's onboarding?") found the real problems fast: too much amber, cards too dense, decorations that looked like glitches. Take the ones that fit the brief, and say which you didn't take and why.

**Numbers:** onboarding-open, -modes, -charter and -template ×2: 8/8 pass with the coworker wording (they were 3/3 each before).

**Next:** the iPhone's own look at the five role options (compiled, not seen on a simulator); a phone-width stage check.


## 2026-11-01: Links look like links shared in a chat

**Built:**
- A link pinned to a moodboard now shows its page's picture big on top, then its title in two lines and the site underneath, like a link in Messages or Slack. Square and tall pictures keep their shape; a site that only offers an icon gets it on a tinted tile, and one with no picture gets the tile with its initial. A video has a play mark. Same card on the Mac and the iPhone.
- The Mac reads each new link's page once, in the background, whichever way the link arrived (the window, the phone, the share sheet, Claude's sorting). Older links fill in a few at a time as their board is opened.
- The page reader is fenced: web addresses only, nothing on this Mac or its network (checked on every redirect, at the moment of connecting), short deadlines, size caps, no cookies, no scripts. ADR-068.

**Broke:** nothing known yet.

**Learned:** a name can be checked and then resolve somewhere else when the socket connects; checking inside the connection's own lookup closes that gap. Tests point fake names at a local server so they never touch the network.

**Numbers:** no live model runs.

**Next:** see whether many saved sites need scripts to show their tags; if so, let the phone's own link preview fill in first.



## 2026-11-01: The Outer Loop, for cold starts

**Built:**
- Every account now has an Outer Loop: one place about you and everything around your loops. It sits as a small card at the top of Home, and opens as a sheet, so the app still has its four screens.
- A brain dump: say or type everything on your mind, across all your projects, and Claude sorts it into About you, things to remember, moodboard pins, notes for a loop, and new loops to start. Each comes with why Claude put it there, and nothing is saved until you keep it. The words you said are kept as they were.
- A set-me-up interview of five short questions for a new account, offered quietly (one line, easy to dismiss) on an empty About me, an empty moodboard and the last step of onboarding.
- What's next across your loops, from what each loop already says about itself.
- On the iPhone: a brain dump on Today and in You, and the same review with Keep, Skip, Edit and Move.

**Learned:** sorting a dump is cheap with the small model, about a fifth of a cent each, so it can run on every dump without a second thought.

**Numbers:** a dump sorts in 13 to 15 seconds for $0.002 to $0.0024 of plan usage; the interview's sort was $0.002.

**Next:** the interview as a voice meeting with the host; the empty-state offers on the iPhone.

## 2026-11-01: Mac meetings, one speaker at a time

**Built:**
- Claude visibly thinks. From the moment you stop talking (or send a message) until Claude's voice starts, its tile and the orb show a calm thinking motion, and after a beat the caption line says "Claude · Thinking…". Before, the room kept saying "Listening" for about three seconds while your words were being understood, then showed "Speaking" a second before any sound.
- Your mic meter no longer moves with Claude's voice coming back through the speakers. Only a real interruption lights your tile, and then Claude stops and listens.
- Captions are two calm lines: Claude's sentence as it's said, with the one before it faded above, and your words appearing as you say them, then settling into the final line in place. Long sentences show whole instead of being cut off.
- When a question card comes up, Claude no longer looks like it's listening while it is still talking.

**Learned:** the service's "speaking" means "getting ready to speak"; the first `spoken` caption is the real first sound, about 40 ms before the speakers play it.

**Numbers:** end of your speech to Claude shown thinking went from about 3.3 s to 0.07 s; end of speech to Claude's first sound was 9.9 s before and 7.4 to 10.2 s after (mostly the model, and noisy).

**Next:** try live recognition with a real mic from Finder (automated runs can't use Apple's recognizer).


## 2026-11-01: A new loop on the iPhone, straight into its first meeting

**Built:**
- After Create on the iPhone, a page offers to start the loop's first meeting now, or later. The first meeting is ready at once (its plan is built in code), and Claude starts on the first piece on the Mac when the call ends. When the phone can't take the meeting (the Mac isn't answering, another meeting is on, a phone call), it says why and opens the loop instead.
- A loop just made shows at once, from the Mac's own answer, with "Setting up your loop…" until its details arrive.
- The loop page's top, once its header scrolls away, is one paper bar with the loop's name and the Work · Plan · Minutes · Charter switch right under it.

**Broke:** the owner made a loop on his phone and it said "Not on this Mac", then appeared a little later. Through Connect, the Mac writes Today for the phone at most once a minute, and the loop page treated "not in Today yet" as "not on this Mac".

**Learned:** a page should only say something isn't there once the Mac has answered without it. The fixture Mac can now lag the same way (`INLOOP_SNAPSHOT_LAG`), and a UI test makes a loop through it (ADR-072).

**Numbers:** no live model runs.

**Next:** try it on a real phone through Connect; consider having the Mac write Today at once after a phone makes a loop.


## 2026-11-01: Meetings on the iPhone: no crash, asked first, the Mac's voice

**Built:**
- The crash right after allowing speech recognition is fixed. iOS answers that question on a background thread, and the app was written so the answer had to arrive on the main one. The microphone's audio had the same problem and would have crashed every meeting next. Every place iOS calls back into the call is now safe from any thread, and a test fails if someone writes it the old way again.
- The iPhone asks for the microphone and speech recognition before a meeting starts, not over it. You › Ready for meetings shows each one, what it's for, and the fix, and Today offers it once.
- If you said no, tapping Unmute shows exactly which switch to turn on in Settings, drawn as it looks, with Open Settings and Type instead. Come back with it on and you're unmuted, and the call says so. A restriction from Screen Time or a work profile says who can lift it.
- Muted is obvious: the mic button looks muted, a "You're muted" line sits above the controls, and a tap unmutes.
- Claude speaks in the same voice as on the Mac. The Mac makes each sentence and the phone fetches it over the Wi-Fi; away from home, or if the Mac is slow, the phone reads the reply itself.
- One speaker at a time: "Thinking" shows from the moment you finish until Claude makes a sound, your ring no longer moves with Claude's voice through the speaker, and captions are two lines in step with the voice.

**Broke:** the owner's first meeting on his phone crashed after he allowed the microphone.

**Learned:** under Swift 6, a callback that iOS makes on a background thread crashes if it was written inside main-thread code and Apple hasn't marked it safe. The simulator never ran this code, because its meetings use pretend audio.

**Numbers:** under a busy Mac, the first sentence in the Mac's voice was ready 1.2 to 1.9 s after the reply, and each sentence is made faster than it plays. The phone now logs how long you wait from your line to Claude's first sound.

**Next:** try it on the real phone: the prompts, the trip to Settings and back, the Mac's voice over the Wi-Fi, and echo on the loudspeaker. The simulator wouldn't launch apps this session, so the screenshots and the new UI test still need running.


## 2026-11-01: Where the meeting's wait goes, and a line while Claude thinks

**Built:**
- Claude still gives every answer in a meeting. While it writes, the app now says a short line the moment you stop ("One moment.", "Let me look.", or "Mm-hm." after a quick yes), and once more if Claude takes a while. The lines never answer, agree or decide anything, a test holds every phrase to that, and Claude's first sentence waits for the line instead of talking over it. It's on by default and can be turned off in config.json.
- A bench for the meeting host: it holds scripted meetings, times every turn to the first sound and to Claude's own first sentence, and has a judge score each turn (follows the plan, right answer, the planned question, nothing invented, easy to say aloud, and whether the bridge line fit). It also checks bridge lines against the replies Claude gave in real meetings.
- Two new host settings to experiment with, unchanged by default: thinking off, and the host's effort.

**Learned:** most of the wait is not the model thinking. Two turns in three call a tool before saying anything, which costs a second trip to the model; making the first sentence's voice takes about 1.6 s; recognizing your words about 1.3 s. Apple's on-device model was too slow for the instant line (0.9 s warm, 6.6 s cold) and, asked only to acknowledge, it answered for Claude ("Yes, the gallery page is complete."). Fixed phrases won.

**Numbers:** Haiku's first sentence 4.4 s median (11.9 s p95) over 32 judged turns; effort low 2.7 s with the same judged quality; Sonnet 5.3 s and right more often. About $1.70 of plan usage by the SDK's estimate, nothing billed.

**Next:** time the bridge in the app at normal load (this session's machine was at load 40); try effort low across the full eval suite; the same bridge on the iPhone.



## 2026-11-01: Claude speaks plain sentences, and shows where you cut in

**Built:**
- Claude no longer writes for reading in a meeting taken on the phone. The Mac's own voice is off then, because the phone speaks, and the Mac had been telling Claude the person was reading. That's why a reply came back as a bold, numbered list, and why Claude said it had "been writing for reading".
- Nothing Claude says or captions has markdown in it any more: no asterisks, bullets, numbers or headings, on the Mac or the phone. Claude is also asked to talk in short, plain sentences, say a list as a sentence, and talk about the work rather than the screen ("The goals card is up").
- A caption shows every word. On the Mac, a long sentence shows in parts in step with the voice, like subtitles; on the phone, Claude's sentence is no longer cut at three lines.
- When you cut Claude off, the chat shows what it said, then "you cut in", then the rest dimmed, and the caption says so too. Claude is told where it stopped and what you didn't hear, on the Mac and from the phone.
- The end of a reply that streamed in an unusual way is said now, instead of shown and left silent.

**Learned:** two copies of the Mac app writing the same log overwrote each other's lines, which made the speech timings unreadable. Each line now goes at the end of the file.

**Numbers:** the eval cases on spoken replies passed 100% before and after (9 runs each); the new case asks for three options and checks for markdown and screen narration. Without the "you're reading" note, the host already spoke plainly, which is why the note was the cause.

**Next:** try a phone meeting again: interrupt Claude and look at the chat; ask for a few options and listen.


## 2026-11-01: Claude's own skills for the builder, and options only when they help

**Built:**
- The builder now uses Claude's own skills beside our craft guides. For a website it loads Anthropic's design skill (frontend-design), which the app ships, so everyone has it; a person who installed a newer copy gets theirs. For charts it can load the chart skill that comes inside Claude Code. For decks it takes the deck-craft part of Anthropic's PowerPoint skill when the person's Claude account has it. Our guides stay the bar and the checklist: each says "if it's there, use it too", and a build without them works as before.
- Only the instructions are copied, into a folder the app owns. None of the person's own Claude settings, plugins or hooks load into the builder.
- Showing options is now a judgement, not a fixed rule. Claude shows two or three options when you asked for them, when it's a taste call nothing you've said settles (a first logo, a name, a tagline), or when only you can judge the difference. Otherwise it picks the strongest, says why in a line and names the runner-up, so you can ask for it. If you're the board it leans to picking; as a coworker it leans to options. Whatever you've said about options wins.

**Learned:** the Word, PDF and spreadsheet skills are mostly about making those files with scripts, which the builder doesn't do, so they aren't loaded. The spreadsheet skill's number formats would even break our sheets (it stores 15% as 0.15).

**Numbers:** 30 builds before and after. Websites held level (all passed, same scores). A first logo still shows three directions and asks (3 of 3 after); a logo with its direction decided, or with "just pick" in your feedback, gets one strong logo and a named runner-up (all passed, before and after). About $38 of plan usage by the SDK's estimate, nothing billed.

**Next:** watch a real deck build load the deck skill; projects made before today keep their old copies of the guides, so the options wording reaches them through the builder's instructions only.

## 2026-11-02: Shared loops, a beta: two Macs, one loop

**Built:**
- **Sharing a loop.** Two people, each on their own Mac, can now work on one loop. "Share with…" on a loop's page:
  - makes a private GitHub repo of yours;
  - takes your transcripts, what Claude remembers about you and your settings out of the loop's history;
  - pushes it, and invites the other person by GitHub username.
- **Joining one.** They join from the New loop sheet: "Join a shared loop".
- **Whoever meets does the work.** The Mac that took the meeting builds; the other Mac only pulls the work in. If both meet at once, the second is told and its work waits its turn. If the building Mac goes quiet for two hours, the other Mac asks before taking over.
- **"Jack's Mac finished the work from Tuesday's meeting."** The loop shows this card with a line on what changed, and a five-minute catch-up meeting where Claude walks you through it and takes your feedback. The iPhone shows it too.
- **Beta, off by default.** Shared loops are a beta, off until you turn them on in Settings › Beta. Off, nothing of it runs.

**Learned:**
- A loop's git history held its transcripts and memory from before, so sharing rewrites the history without them before the first push. It doesn't just start ignoring them.
- A builder commit and a background sync raced for git's index lock; one in-process lock per repo fixed it.

**Next:**
- Register the GitHub App so signing in is one code.
- Try it with a real second person.


## 2026-11-02: The host hands real work to Claude in the background (phase 1)

**Built:**
- **"I'll have Claude look into that."** When you ask something the meeting plan, the stage or the meeting itself can't answer, the host hands it to Claude in the background and the meeting carries on. The app says the hand-off line at once, so the host never improvises one.
- **A chip under the stage** says "Claude is looking into: …" with the time so far, then "Claude's answer is ready". Tell me says it now; Cancel stops it. The iPhone shows the same chip.
- **Claude's own words, at a good moment.** An answer is said word for word, after "Claude's back on the … question", only when nobody's talking and nothing's waiting for you; otherwise the host offers it at your next turn. Cut off part-way, it picks up where you cut in. A decision that waits on an answer is held until it's back.
- **The meeting ends first?** What's back goes in your notes and the open questions for next time, with one notification.
- **Numbers:** `inloop host-report` shows, from your recent meetings, how long you waited for Claude's first words, how often things were handed off, and how long answers took.

**Learned:**
- The first bench run showed the host offering answers the app had already said; the host now hears which answers you've heard.
- A recheck right before an answer sounds has to ignore the answer's own queued sentences, or it holds every answer back. A test now covers it.

**Next:**
- Try it in a real meeting on the Mac and the phone, with the real worker.
- The judge's new items (hand-off, never answers itself, weave) and the Gemini comparison (phase 2).


## 2026-11-02: Who hosts can change: Claude, Gemini, and one table to compare them (phase 2)

**Built:**
- **The host is swappable.** The meeting no longer cares which model hosts it. Claude hosts exactly as before (a test recorded before the change still passes untouched); Gemini can host a meeting on a loop marked as a test loop, and Gemini Live can host meetings on the bench.
- **Gemini only sees made-up meetings.** It's refused on any real loop, never sees pictures, your About me or your other loops, and the key never shows up in a log.
- **If Gemini fails twice, Claude takes over** the same meeting, mid-sentence if need be: it knows what was on stage, what was decided, what's with Claude in the background, and what Gemini already did, so nothing is done twice. It happened for real in the first bench run.
- **One table:** `host-bench.ts set --provider …` compares hosts on time to first sound, hand-offs, decisions, the agenda, errors and requests used. `inloop host-report` now says which host ran each meeting.

**Learned:**
- Haiku stays the host: Sonnet is no better at handing things over, and Gemini text is quick to start but hands over things it could answer and stalls on the free tier.
- Gemini Live answers about 1.5 s after you stop talking, against about 5.4 s today, but answers deep questions itself. It's the one worth more work.
- The free tier counts requests per project, not per meeting: one rate limiter per model fixed back-to-back meetings going over.

**Next:**
- Re-run the table after the host prompt changes land, with the judge's new items.
- Teach Gemini Live to hand over, then measure again.


## 2026-11-02: Claude's background answers, measured for real and tuned

**Built:**
- **Claude's background answers work now.** The first run with the real worker found every answer failing: a safety check blocked the very tool Claude uses to hand its answer back. Fixed, with a test.
- **A judge for the hand-off.** Claude now grades each bench meeting turn by turn (did the host hand over what it should, was the answer said at a good moment, did a decision wait for its answer, did the host make anything up, did the meeting flow) and each answer (right, grounded, useful, sounds natural). Four new practice meetings: a live screen share, coaching, a question asked twice, deciding before the answer comes back.
- **Better answers, said better.** "Your files don't record that; here's what they do show" is now said instead of "Claude couldn't find that" (a third of answers were being thrown away). Answers are two short sentences, numbers checked, no code read aloud. Corrections only when the host was actually wrong.
- **Decisions wait for their answers**, and get asked once the answer is said. An answer that comes back during the wrap-up is offered before the recap, not filed silently.

**Numbers:** with the real worker, hand-offs 20/26 → 26/26 with no wrong ones, decisions held for their answer 4/8 → 8/8, answers right, grounded and useful about 90%, about 13 s per answer. Eval cases 13/15 → 14/15. Details: `docs/brain/research/2026-11-02-host-handoff-evals.md`, ADR-098.

**Learned:**
- Offering the host fewer tools didn't make it faster or better, so tools by phase isn't built.
- Two runs of the same prompts differ by 10 to 15 points on the timing items, so one run isn't enough to believe a change there.

**Next:**
- "Go on" after cutting an answer off, and quiet screen updates, still trip the host.
- Try the real worker in a real meeting (the plan's weekly window was at 93% today, above the point where the app stops starting new answers).

## 2026-11-02: What the old drafts still had

**Built:**
- Went through the seven draft PRs whose commits weren't in this preview. Four small things were still worth having and are now here: the phone fixes from the code review of #99 that hadn't landed (slow calls wait 150 s, edits wait in Connect's relay, a read through Connect answers after its document is written, About me's check and write as one step, phone thumbnails made without blocking the service, and the phone told when settings or a charter change on the Mac); sweeping old speech temp folders (829 had piled up); the rule that parallel work gets its ADR numbers up front; and the round-1 eval history with one eval check fixed.
- The rest was already done another way (onboarding's install step, the four work looks of ADR-063) or is waiting on a decision (Codex as a second agent).

**Learned:** two ADRs here share a number (087). The new CLAUDE.md rule is why.

## 2026-11-03: A lab where Claude plays the person and judges the host

**Built:**
- Everything since Oct 31 landed on main as one squash (#105), after a CI fix and two Codex findings in shared loops; 51 contained drafts closed, the rest triaged (#115).
- The host lab (#116, ADR-099): Opus writes scenarios (24: a persona, goals, and moments to test such as cutting an answer off and saying "go on"), plays the person turn by turn, judges each meeting on eight dimensions, and proposes edits to the host's prompt. Runs are kept outside the repo, and a local viewer shows them.
- Three app bugs the lab's judge found, fixed in #113 (ADR-100): "go on" restarted a cut answer; an offered answer was said before the person said yes; bare tool names were refused.
- A QA pass over every screen (#112).

**Broke:**
- The first simulated person reported "talking" whenever it wasn't pausing, so the app (rightly) never said answers the person had asked for, and the judge blamed the host. Card taps were invisible to the judge, and the lab's clock made hosts book 11:30 PM. All fixed in the lab, which is now on v5.
- Opus refused the person's schema while it had a field named `thinking` (`reasoning_extraction`). Renamed.
- The improve loop ran the Mac out of memory at three meetings at once and was stopped in round 3 (`run_01m6gbsdw2cyq6shevb82b3rhc-cand-r2` was the last finished run).

**Learned:** one lab run is noisy. The same prompt run twice moved a scenario's score by 1.8 (SD), so 16 meetings can't see less than about a point. The gate is now a paired difference with three meetings a scenario (ADR-099 amendment; `src/core/evals/lab/stats.ts`, tested).

**Numbers:** Haiku 5.13, Sonnet 5.31, Gemini Flash-Lite 4.50 overall (train split, one meeting each; `docs/brain/research/2026-11-03-host-lab-first-night.md`). Two prompt rounds, both rejected. About 14% of the week's plan window; Google Cloud $0.00.

**Next:** run `improve` with three repeats at two meetings a time; compare Sonnet and Haiku the same way before touching the default host.

## 2026-11-03: More hosts, on your own key

**Built:**
- Claude (Haiku) stays the host that needs nothing set up. Under Settings › Account › Who hosts, a collapsed More hosts area now offers Gemini or any OpenAI-compatible server (OpenAI, OpenRouter, Groq, Mistral, Ollama, LM Studio) on the person's own key (ADR-101).
- One new host adapter for every OpenAI-compatible server: streamed Chat Completions with tool calls, plain fetch, no new library.
- Each choice says what leaves the Mac before it can be turned on; the agreement is recorded with the server it was for, and checked at every meeting. Keys live only in the Keychain. A Test button times the first words.
- The iPhone shows the Mac's other host as one more choice; keys stay on the Mac.

**Broke:**
- The free Gemini key's `gemini-3.5-flash` allows 20 requests a day (the 429 names `GenerateRequestsPerDayPerProjectPerModel-FreeTier=20`); a meeting needs more, so Settings now suggests flash-lite first.
- The one live lab meeting through Gemini's OpenAI endpoint (`run_01m6jnnzxmvhzbty89x92sxhxb`): the first request worked (200 in 2.7 s), then the free tier's 429s, shared with another lab run on the same key, handed it to Claude after two failures, as designed.

**Learned:** Google's OpenAI endpoint answers a bad key with a 400, not a 401; the adapter now reads the message too (`plainError`, tested).

**Numbers:** one lab meeting, about $1 of plan; Google Cloud $0.00.

**Next:** a clean bench of the OpenAI-compatible host when the free tier isn't shared with a running lab.

## 2026-11-04: More hosts, and measuring how fast the host feels

**Built:**
- Bring-your-own-key hosts: Gemini or any OpenAI-compatible server, in a collapsed "More hosts" section with a consent step; Claude stays the default (#118, ADR-101).
- The host lab now scores speed: when you first hear something, when the answer starts, slow and silent turns (#117).
- `advance_phase` walks through the phases in between instead of refusing an out-of-order request (#119).

**Broke:** Six more rounds of the self-improving prompt loop were all rejected (paired −0.31 to −0.60, more severe failures). Apple's on-device model invented answers, then failed under memory pressure (ModelManager error 1013). The free Gemini key allows 20 Flash requests a day, so a live Gemini-hosted meeting fell back to Claude after the first reply. The voice-exit test failed twice on GitHub's runner because a cold timing probe overestimated; it now warms up first.

**Learned:** Most of the host's wait is tool calls before it speaks (2.2 s with none, 13 s with four or more), and a quarter of `advance_phase` calls were refused for order. Fixing the app beat tuning the prompt. Lives in ADR-099's amendments.

**Numbers:** Side by side on 32 meetings (`run_01m6jn398es77tn6k8n7ea8xn3-ab-main` vs `run_01m6jn1m2mr06x4ag81rafbjmq-ab-phase-walk`): slowest 10% of answers 11.0 s → 9.0 s, first sound p95 14.0 s → 11.0 s, pairwise judge 16–16. Host comparison: Sonnet 5.31, Haiku 5.23, Gemini Flash and Flash-Lite 4.50. All on the plan, no API spend.

**Next:** Say the first words before tool calls; a shorter, adaptive end-of-turn wait; transcription and voice settings once keys exist.

## 2026-11-05: The host speaks before its tools

**Built:**
- The host says its words first and calls its tools after them, so people stop waiting in silence (#122, ADR-099 amendment).
- A booked time now means the person's clock, so a guessed time zone can't turn 8 AM into 8 PM (#121).

**Broke:** The first test was faster, but the judge preferred the old host 20–12. Two causes. A booking bug that was already there: all 31 bookings with a wrong offset were refused, and 89 of the other 90 went through. And narration: telling the prompt not to say "The agenda is up" made the eval fail 3 of 3 instead of 2 of 3. Codex then found that a refused tool never reached the new rule with Claude as host.

**Learned:** When a model keeps saying something after being told not to, the fix belongs in the app. Once the host has asked its question and only quiet tools have run, what it writes next isn't said (`Floor`, in code and tests). Read why the judge prefers a side before tuning anything: the booking bug showed up in its reasons, not the scores.

**Numbers:** 32 meetings each, booking fix on both sides: overall 4.50 → 5.06, paired +0.56 (s.e. 0.24), severe failures 51 → 35, judge 18–14, answer p50 4.8 s → 4.5 s, p90 7.7 s → 6.9 s. Merged code, 16 meetings (`run_01m6nctkqvejrhgr2ah32gmeha-ab-speak3`): 4.62 against 4.25, p50 4.2 s, p90 6.6 s. All on the plan.

**Next:** A real spoken meeting in the Mac app to feel the change; a shorter end-of-turn wait; window sharing in meetings.

## 2026-11-07: Learning something, as lessons

**Built:**
- "Learn something" now starts by asking four quick questions as cards: how often to check in, where you're starting from, how you like to learn (reading, videos, hands-on or a mix), and whether you want homework. How often you pick sets how often you meet (ADR-103).
- Any loop can now ask a pick-one question as a card (`options` on a question); the pick is kept as a note the builder and later meetings read.
- Between check-ins Claude keeps a syllabus and makes the next lesson as a short slide deck, fitted to your level and how you learn, with homework only if you asked. Each check-in starts with the homework, goes through the lesson, then agrees the pace.

**Learned:** The builder can't browse, so it can't curate real video links. It now gives exact search terms instead of links it never opened. One real build (a beginner learning fingerstyle guitar from videos) made a ten-lesson syllabus and a ten-slide first lesson with no invented links. That run is the loop's `example/`.

**Numbers:** That one build cost $0.93, about three times the eval builder case, because it made two pieces of work.

**Next:** An eval case per learning style; decide whether the builder should get web search for real links.

## 2026-11-08: The host leads the first meeting

**Built:**
- In a first meeting, once you answer the part on stage, the app puts the next part up and the host bridges to it, instead of asking the next question with the old card still showing (ADR-102).
- If you're quiet for 20 seconds after a question, the host asks again more simply or offers a few answers, once. Over a choice card, the app says how to answer it. Never while you're muted or typing.
- A short "yes" or "hello" after a spoken question now counts as an answer; it used to be dropped as a blip.
- The choice card stays at the bottom of the stage even with the chat open, instead of turning into a list in the chat.

**Broke:** Nothing new, but the meeting that prompted this had Claude's voice switched off in settings, so most of "the host isn't talking" was that setting.

**Learned:** Read the shell log next to the trace. The trace showed a host that wrote a welcome; the log showed nothing played until the play button was pressed two minutes later.

**Next:** Feel it in a real spoken kickoff on the Mac.

## 2026-11-08: A smoother room, and "What is *your* role?"

**Built:**
- Your self-view's Bloom look no longer jitters. It used to follow the raw mic level, which comes in bursts and drops to zero whenever Claude talks. Now it opens quickly with your voice and settles slowly (#126).
- Claude's clay ball stays a ball. When it points at something, it sits beside it with the spotlight on that part, instead of turning into an outline. It breathes visibly, and in its tile it moves while it speaks. Before, it sat still there, because the tile only got your mic's level.
- The first meeting's role card now asks "What is *your* role?", from the least work for you (the board: Claude does everything) to the most. The suggestion is ringed, and the cards sit in one row that scrolls, with the next card peeking in.
- The loop picture sheet scrolls instead of cutting off its last sections on a short window.
- Starting a new loop is now one question, a box and a short row of common starts, with everything else behind "More ways to start" (#127, ADR-104).

**Broke:** Four agents running test suites at once pushed the Mac mini's load to about 35. The git- and browser-heavy tests (sharing, presentation, voice exit) timed out, then passed when run alone.

**Learned:** A card's suggestion used to go first so "the first one" meant it. Ordering by how much work is yours reads better, and the ring does the suggesting. Spoken answers needed one more rule: when two options' words overlap ("board" and "board of directors"), the longer phrase wins.

**Next:** A real spoken first meeting in the rebuilt Mac app.

## 2026-11-08: A first meeting that knows its words

**Built:**
- **The host knows what it's going to say.** The kickoff's fixed questions (the welcome, your role, how far before checking in, the goals, and the look for websites, brands and events) are now said by the app the moment they're due, from speech made on the pre-join screen. The host only reads back what you said. A card pick is said back at once ("The client, then. I do the work, and you make the big calls."), and after you answer you hear "Mm-hm." instead of "Let me have a look." (#132, #134, ADR-105).
- **"Let me check with Claude."** is the hand-off line now, like a coworker's.
- **The orb brings focus in the kickoff.** It sits in the part of the charter being asked and moves on with the meeting; the charter reads as a document being written, with the empty parts folded into one line (#133, ADR-106).
- **The first meeting is explained before it starts:** about ten minutes and its five parts, on the New loop sheet, the loop's page and the pre-join; the empty Home got the New loop design (#131, ADR-107).
- Cleanup: the owner's Mac app runs from main again (it was still the Nov 3 preview), and three old worktrees are gone.

**Broke:** The first version asked about the look and the details in every loop. The evals caught it: a public-speaking loop's kickoff ran out before the standard and the booking (3/3 → 1/3). Only loops whose look always matters ask it now. Two parallel test runs kernel-panicked the Mac mini twice this morning; heavy runs now go through `local-status run`, one at a time.

**Learned:** Fixed words fit questions that are always the same; anything that depends on the loop or on what was said stays the host's. The evals' role checks were looking for words the app no longer says, so a wording change looked like a regression until the transcripts were read.

**Numbers:** In the Mac app on a fresh website loop: Join → first sound 8.6 s → 0.3 s; end of an answer → Claude's first words 5.8 s → 3.8 s; a role pick → the next line 1.3 s. Onboarding evals (modes, charter, youre-the-board, template): 3/3 each.

**Next:** A real spoken kickoff on the Mac, to hear it. Making the next question's speech ahead on the phone too (Mac only today).

## 2026-11-09: Brain and In the Loop share moodboards

**Built:**
- **Brain, the owner's notes app, now fills moodboards.** From a note in Brain, More › Add to a moodboard picks Everything you like or a loop; the note lands on that moodboard with no sorting call and a small "from Brain" tag. Only notes Brain lets Claude see can go, because In the Loop shows its moodboards to Claude.
- **And the other way:** Brain copies every pin into its notes, filed under the moodboard's name, with its picture and why it's there. It never copies back what it sent.
- **Settings › Connected tools** has a Brain block: connected or not, where the notes are, what syncs in one sentence, and a switch (off) that lets Claude search Brain while it builds, read-only, through Brain's own MCP server (ADR-108).

**Learned:** In the Loop already had a "brain" (About me and memory), so the notes app is `brainApp` and `fromBrain` in code and always "Brain" on screen.

**Next:** Let the planner and the host search Brain too, once the builder's use shows it helps.


## 2026-11-10: Getting ship-ready: the paths just off the happy one

**Built:**
- A review of the four normal flows (first launch to first meeting, the meeting, between meetings, the installed app), each read end to end in the code, then the worst of what it found fixed (ADR-109).
- **First run:** the Connect Claude step says which thing is missing (Claude Code, a key, a sign-in) and has a Copy button for the install line; "You're set" is only said when it's true, and the pre-join offers Connect Claude instead of a meeting that can't start. A loop that fails to be made leaves nothing behind.
- **The meeting:** a card answered in other words comes down instead of sticking; a usage limit or sign-in error stops the meeting with a plain reason instead of being spoken as Claude's line; Finish meeting asks for the recap and the booking before leaving; the rating has Skip.
- **Between meetings:** a build cut off by quitting restarts when the app opens; Home says Build stopped (with Try again), Waiting on you, or Missed, when that's what's true.
- **The app:** quitting mid-meeting or mid-build asks first, closing the window leaves the meeting, a damaged settings file no longer stops the app starting, and the log no longer keeps what was said.

**Broke:** Nothing in use, but the review found the DMG on disk is from Oct 29 and not notarized, so macOS would refuse to open it on anyone else's Mac. The first full check failed on an import path that only the root typecheck reads.

**Learned:** Every blocker was state kept only in memory, or a failure with no route to the person. The fixes are tests (`first-run`, `day-two`, `first-launch-config`, and cases in `app-channel` and `host-provider-claude`). What wasn't fixed is in `BACKLOG.md`, which the repo now has.

**Numbers:** 1,498 tests pass. No evals were run: one line of host guidance changed (it no longer guesses "the app wasn't running").

**Next:** A real spoken meeting in the rebuilt app; a notarized DMG; removing or archiving a loop.

## 2026-11-10: The voice says names right, Tell me now means now, and a loop can read your folders

**Built:**
- **Waiting words are real words.** "Mm.", "Hmm." and "Uh-huh." came out of the voice as "meh"; the short acknowledgements are now words it can say ("Okay.", "One sec."), and a test keeps the noises out.
- **Names and brands.** A word the main dictionary lacks used to be guessed from its spelling ("Kroger" as "krah-jer"). It's now looked up in the CMU Pronouncing Dictionary first, with a short hand-fixed list on top for names it still gets wrong.
- **Tell me now cuts in.** A tap on the background-answer chip stops what Claude is saying and says the answer; tapped while Claude is still looking, the answer is said the moment it's back. It never talks over the person.
- **Share a folder with a loop (ADR-110).** The loop's page has a "Your folders" card with Add a folder…, which opens the Mac's folder picker. In a meeting Claude can ask for a folder with a card. Claude can read a shared folder and never changes anything in it; keys and passwords inside it stay closed.

**Broke:** Nothing in use. The renderer's typecheck failed once because a shared type pulled Node imports into the page; the type moved to its own file.

**Learned:** A caption can look right while the voice says something else, so the words the app chooses for itself need a test on how they sound, not how they read. And a path should only ever come from the Mac's own picker: then a page or a paired phone can't name a folder.

**Numbers:** No evals run: the new host tool exists only where there's a folder picker, which the eval channels don't have.

**Next:** Start a loop straight from any folder (the owner's big goal: any existing work into In the Loop); working on files where they live.

## 2026-11-10 (late): Correct the voice once, and buttons that press

**Built:**
- **"It's pronounced…"** In a meeting, say how a word should sound and the voice uses it from the next sentence, in every loop, for good. There's a list in Settings › Audio and voice to hear, add and remove them. Only the sound changes: the word stays written as it's spelled (ADR-111).
- **Buttons work with a plain click.** With work on stage, clicking a button, link or field now just uses it; clicking the work itself still points. It used to take ⌘-click, and the owner lost a meeting to it (ADR-112).
- **From reading his two meetings:** the host now offers the folder picker when the work is waiting on files it can't reach (it had said "I can't read the app's code" and offered nothing), the background worker no longer answers "how do I give access?" with a terminal command, and a stage move refused because the person had already clicked Next no longer gets narrated ("The tool says…").

**Broke:** Corrections applied one after another could land inside each other's replacements; a test caught it and they're now applied in one pass.

**Learned:** The host said "Got it, I'll say it that way from now on" with no way to do it. A model will promise what the product can't do; the fix is to give it the tool, and here my own hand-written guess at the name was wrong too. A person's names come from the person.

**Numbers:** No evals run: the new tool and context lines aren't in the eval channels' path. Speech recognition misheard several words in his meetings; that's in the backlog, not fixed.

**Next:** Hand the recognizer the loop's vocabulary; stop the kickoff re-asking a question; corrections on the iPhone.

## 2026-11-11: Getting ready to launch in the open

**Built:**
- **The site, ready to show.** The designed site in `web/` replaces the older generated one. It now says what the app costs (nothing), that it's open source, and what you need; it has a 52-second video, ten questions people ask, a step-by-step guide to setting up Claude, and a privacy page that lists everything that leaves your Mac. Every button goes somewhere.
- **The launch checklist is live again** (`docs/PUBLIC-RELEASE.md`): what's done, what's left, and the six things only the owner can decide.

**Broke:** Nothing in the app. The old site had been telling visitors the app was MIT-licensed while the repo said all rights reserved, and its download button led to a page they couldn't open.

**Learned:** OpenClaw's rename (its first name was too close to "Claude") cost it its handles to a scammer within seconds. So: no "Claude" in the name or the domain, plain-text "works with Claude" only, and ask Anthropic about the plan login before launch rather than after.

**Numbers:** History re-scanned for secrets and personal emails: `main` and every pushed branch are clean.

**Next:** Pick the license and the domain; a real recorded meeting for the launch posts; five to ten people through a first meeting before anything is posted.

## 2026-11-11: The site says AI, the license is MIT, and a page on how it was built

**Built:** The owner reframed the launch: a showcase of end-to-end work with AI, offered as an open source tool and a download, "an interface for the rest of us". The site's headline is now "Work with AI in meetings, not chat" and the body says "your AI" where it said Claude. A new section, "Use the AI you already pay for", says which plans work: a Claude plan today, a ChatGPT plan not yet, a key or a model on your own Mac for hosting. A new page, `web/built.html`, tells how the app was made and checked. The license is MIT. "Made in Wisconsin" is gone; it was never true.

**Learned:** The first site draft told people a ChatGPT plan was "coming soon" as a throwaway line. Written out as its own card, the honest version is harder to dodge: nothing on a ChatGPT plan works today, so the card says "Not yet" and the backlog has a row for it (B34).

**Next:** B34 (ChatGPT plans), B35 (setup without Terminal), the owner's name on the build page (B36), a first release so the Download button works.

## 2026-11-15: Loupe, a light version that lives in Chrome

**Built:** The owner asked for the smallest form of In the Loop: stay on the website, point at what's wrong, and have that go to the Claude Code session in the terminal that's building it. That is Loupe, in `light/` (ADR-113). A Chrome side panel finds the session, you press Point, click a button or a headline, say what should change, and send. Claude gets your note, the element and a screenshot with the pin numbered on it, makes the change, answers in the panel, and the page reloads. Permission prompts show in the panel too. It wears the same mark and colours as the app.

**Broke:** The first handshake checked the browser's Origin header, and Chrome doesn't send one on an extension's ordinary requests, so the panel never found a session. It now asks for a custom header, which a web page can't send to another site without announcing itself; a test tries the ways a page might get in.

**Learned:** What makes this possible is a preview feature of Claude Code called channels: a small program that can drop a message into a session that's sitting idle. Nothing else can wake one. The price is a warning at every start, which only Anthropic's approved list removes.

**Numbers:** In a live session, a pinned note became an edit and a reply in 16 seconds; a typed note, 13 seconds. The extension's end-to-end check has 11 steps and costs nothing to run.

**Next:** Try it on a real dev server and a claude.ai artifact in the owner's own Chrome (B37); settle the name; ask Anthropic about the approved list (B40).

## 2026-11-15, later: Reviewing the site by pointing at it, and a waitlist

**Built:** The owner used Loupe on the project's own site: he opened it in Chrome, pointed at five things and said what should change, and each note arrived in the terminal session, which made the change and answered in the panel. From that review: a plainer line about ChatGPT, a video that loads as you reach it and plays muted, real-looking icons in the share sheet, a moodboard example with lifelike pins, and a waitlist for people whose computer can't run the app yet. The waitlist is the site's first server code: a form, one small program on Cloudflare, and a database holding an email, the kind of computer and the date (ADR-114). The privacy page says exactly that, and how to be taken off.

**Broke:** In its first real use Loupe's panel looked like it kept reloading a message (it redrew the whole thread every four seconds), and the terminal tab said "node". Both fixed the same hour (#145). My own check of his changes reloaded his browser tab while he was pinning; the panel now won't reload a page that has unsent pins, and I check in a tab of my own.

**Learned:** The privacy page said "What we collect: nothing". Adding a waitlist meant changing that sentence first and writing the form's small print from it, so the promise and the code say the same thing.

**Numbers:** Five notes in one sitting, each done in a few minutes. The waitlist costs nothing to run.

**Next:** Real photos for the moodboard example (the owner's own); ChatGPT plans before launch (B34).

## 2026-11-16: One brand, and the side panel goes first

**Built:** The owner asked whether anything like the Chrome side panel already exists. It does: at least six tools send what you click on a page to Claude Code, and Claude Code's own desktop app can do it in its preview. So the plan changed shape. The side panel is no longer a second product with its own name; it is the front door. Loupe is now **In the Loop for Chrome**, the command is `loop`, and it can be installed on its own: an npm package, a zip for the Chrome Web Store with the listing written out, a script that cuts a small standalone repository, and a page on the site. The Mac app follows two to three weeks later, with Product Hunt once for the whole family (ADR-115).

**Broke:** The new page's main button was invisible: the card borrowed the document style for its code blocks, and that style colours every link green, including a green button's label. Caught in the screenshot, not in any check.

**Learned:** The decision record for the side panel said nothing else did this. That was true of Anthropic's own tools and wrong about everyone else's; a ten-minute search the day it was written would have said so. The research note now lists what exists and what none of them seem to have yet: undo with a before and after, and a review link for someone with no terminal.

**Numbers:** The extension is a 196 KB zip and the npm package is 169 KB, with no dependencies. Its end-to-end check still passes after the rename.

**Next:** Three accounts only the owner can make (the GitHub organisation, npm, the Chrome Web Store), then say which file, undo, and a 30-second clip before the Show HN.

## 2026-12-03: Ready to go public, waiting on the owner's flip

**Built:**
- A read of everything a stranger would see, written up in `docs/public-readiness-audit.md` (#213): 29 passages found, 17 reworded, the owner's notes moved to the private repo, 11 kept with a reason. ADR-120 says which folders are public.
- A README for people who might use it and people who read code, with a picture from the video, the honest download path, what it can and can't touch on your Mac, and how it's built (#217). CONTRIBUTING, a code of conduct, issue forms (Bug, Idea, Share a loop) and Discussion forms.
- `docs/FLIP.md`: the flip day, step by step, each marked owner or agent with a check. Nothing in it was run.

**Broke:**
- `THIRD_PARTY_NOTICES.md` was missing everything bundled into the app's own code, including the Apache-2.0 Firebase SDK, and Anthropic's `frontend-design` skill. Listed now; shipping the full licence texts is #214.
- The meeting's background worker doesn't get the builder's `.env` and `.git` deny rules for searches (#216), and the privacy page doesn't mention its web lookups (#215).
- GitHub keeps pull request refs after a branch is deleted, so one personal address on a pull request branch would go public with the repo. The flip needs a support request or a fresh-history export, the owner's call.

**Learned:** rewording a file doesn't reword history, and the rewording PR's own diff shows the old words. What to hide has to be decided at export time, not by edits. Eight Codex rounds took the README and the runbook from "mostly right" to commands that run as written; the last round found nothing worth fixing.

**Numbers:** gitleaks over 783 commits on 306 refs: 23 distinct matches, all fixtures or public client keys, none only in history. No model runs in the app.

**Next:** the owner's calls (history path, which name publishes it, the domain), then `docs/FLIP.md`.


## 2026-12-03: The site, ready to launch from, and a waitlist for the iPhone

**Built:** A pass over every page of the site as a stranger on a phone and on a desktop, in three rounds, each scored on the design rubric and critiqued by a second model. The home page now shows the real app: a screenshot of a meeting, large enough to read, and the work from three sample loops (a swim school's site, a guitar syllabus, a 40th birthday's plan and budget) as the app renders it on a Mac and fitted to a phone. In the Loop for iPhone has its own section, plainly "coming later" with no date, and its own sign-up, stored beside the first waitlist without touching it (ADR-116). People can take themselves off every list from the privacy page. Before launch, the buttons say what they do: "Join the Mac waitlist", not a Download that leads to a private repository. Launch day is one line of CSS per piece.

**Broke:** The share image still said "Work with Claude", from before the headline changed to AI. The roles on the home page were a version old: "Board" described what the app now calls the Advisory panel. The starting points page had lost its `noindex`. A test now checks every page for it.

**Learned:** Nearly every link to GitHub on the site pointed at a repository strangers can't open yet. Pre-launch honesty is mostly about the buttons, so they now sit behind the launch switch, and a test fails if a new one doesn't.

**Numbers:** `qa-gate` went from five contrast failures to none, on 8 pages at 390 (Chromium and WebKit) and 1440. The waitlist runs on Cloudflare's free plan; its tests run the real schema in SQLite.

**Next:** The owner's to-do: the domain, a sender address, and the flip. Then the launch-day switch and one email to each list.

## 2026-12-03: An independent check of the public-readiness work

**Built:**
- Every claim in the README, CONTRIBUTING, SECURITY and the launch checklist checked against the code. Most held. The README now names the Claude that looks things up in meetings (it can read the loop and search the web, never write), the direct key check with Anthropic, the README fallback and the optional Claude Code instructions in past-work suggestions, and a way for people who don't code to hear when the download is out.
- The meeting's background worker gets the same deny rules as the builder, so a search rooted at the loop can't match inside `.env`, `.git` or `.inloop` (#216). A test fails without it.
- `docs/FLIP.md`: pull request #164 must be closed before Support can purge it; path A now lists everything it leaves public, path B what it loses; the default Ideas category already exists.

**Broke:** nothing new. The CMU pronouncing dictionary was downloaded but missing from `THIRD_PARTY_NOTICES.md`; one design doc still named another private project.

**Numbers:** forms checked against GitHub's schema (4 issue, 3 discussion), 47 relative links in 342 Markdown files, none broken.

**Next:** the owner's history call, now with what each path keeps and loses.

## 2026-12-04: In the Loop for Chrome with a real Claude Code session

**Built:**
- `scripts/light-real.ts` drives the side panel against a real Claude Code session started with `loop`, on any dev server: pin, send, wait for the turn, then check the change, the before and after pictures, Undo refused after a further edit, and Undo. Run on a fresh Vite React app and a fresh Next 16.5 app; every step passed on both (`docs/design/251/`).
- `loop` now allows its own reply tool, so Claude's first reply to the panel doesn't wait on a permission prompt.

**Broke:** the first real run. Claude made the change, then Claude Code asked in the terminal before it could reply to the panel, and the panel looked stuck. Fixed above, with a test.

**Numbers:** about 10 to 15 seconds from Send to the reply for a one-line change, on Sonnet.

**Next:** the same with the reload box off, so the page updates by hot reload alone (#253).

## 2026-12-04: In the Loop for Chrome on a claude.ai artifact

**Built:**
- The Chrome smoke test now points at a button inside an artifact as claude.ai frames it: a sandboxed frame on another origin, and a sandboxed `srcdoc` frame inside that. Pointing, the note card, the pin, the picture and the text Claude gets all work there (`docs/design/187/`).
- A pin inside a frame now tells Claude which origin frames it, and that its box is measured from the frame's corner.

**Broke:** moving the pointer from the chat into the artifact left two outlines on screen, because a page never hears the pointer go into a frame on another origin. Each frame's picker now says when it starts outlining and the others let go; the smoke test fails without it.

**Next:** the owner tries it on a real claude.ai artifact, which needs his sign-in.

## 2026-12-07: In the Loop for Chrome, the launch-blocking three checked together

**Built:**
- `docs/design/201/`: one page that ties the three pieces the Show HN needed (which file, Undo with before and after, busy or idle) to their tickets, decisions and the real-session runs on Vite and Next, plus what's left before the launch and who does it.

**Numbers:** the Chrome smoke test on one build of main passed all 31 checks.

**Next:** the launch steps that are the owner's (npm name, Chrome Web Store, five testers, the post), and the store pictures (#200).

## 2026-12-07: The kickoff asks each question once

**Built:**
- In a first meeting, a question the host already asked isn't said again while the person keeps adding to an earlier answer. On Nov 10 the groceries kickoff asked "Any constraints, dates or budget I should know about?" four times while the owner went on describing the app. The app now saves what they add, says the short acknowledgement, and leaves the question standing (ADR-137). It can still be asked again when they ask what the question was, or after the quiet nudge.
- The host prompt says the same thing, and a new eval case, `onboarding-adds-more`, plays a person who keeps adding to the look.

**Numbers:** the new case passed its ask-once check 3 of 3 times with the change and 3 of 3 without it, so the scripted person doesn't reproduce the real meeting (it can't talk over the host). The test that replays the Nov 10 turns through the meeting fails without the change.

**Next:** a real spoken kickoff to hear it, which only the owner can run.

## 2026-12-11: In the Loop for Chrome, the store's pictures and a 30-second clip

**Built:**
- The store pictures are now shot as Chrome shows them: `light-smoke.ts --store` runs the whole test with the page 889 wide and the panel 390 beside it in a 1280×800 window, at 2x. Before, the page was shot 1280 wide and shrunk to fit, so its text was soft. `light-store-shots.ts` makes the five pictures at 1280×800 for the store and at 2560×1600 for the README, the site and posts, plus the 440×280 tile.
- A 30-second clip of point, say, change: `light-smoke.ts --clip` plays the first half of the test at a person's pace with a visible pointer and records it, and `light-store-shots.ts --clip` joins the page and the panel into one video. It sits at the top of the extension's README and is the hero of the site's Chrome page, in place of the drawn window.

**Numbers:** the smoke test passed all 31 checks in the store mode; the clip is 30.0 s and 0.7 MB.

**Next:** the owner uploads the pictures and the tile with the store listing, and uses the clip in the Show HN.

## 2026-12-11: Something to share after a meeting

**Built:**
- The end of a meeting now has **Save a recap picture** beside Back to home. It makes one card: the project's name, the page before this round and after it, what changed, what was decided and what's next, with the In the Loop mark, and the Mac asks where to save it (ADR-138).
- Everything on the card comes from what the project recorded (the builder's commits, the decisions and notes from that meeting), not from anything Claude says, so it can't claim more than happened.

**Numbers:** checked on copies of two real loops; the card is 1280 px wide and about 400 KB. Made in the built Mac app through its own WebKit and saved with no prompt.

**Next:** the phone's end screen could offer the same card.

## 2026-12-11: Setting up Claude without Terminal

**Built:**
- Connect Claude now has an **Install Claude Code** button. The app runs Anthropic's own installer from claude.ai for you, so nobody has to paste a line into Terminal. The Terminal steps are still there, folded under "Or install it from Terminal", and open by themselves if the install fails.
- When you've chosen your own Claude login but Claude Code isn't signed in yet, there's a **Sign in with Claude** button. It runs Claude Code's own sign-in: your browser opens on claude.ai, you sign in, and you're done. In the Loop never sees your login (ADR-139).

**Numbers:** Claude Code's sign-in was checked to run with no terminal at all: it opens the browser itself and waits for the answer, with nothing to paste.

**Next:** a first run on a clean Mac, to time the install and sign in for real.

## 2026-12-11: More ways to point, in Chrome

**Built:**
- In the Loop for Chrome now pins more than one element at a time. With Point on, **drag** to draw a box around an area; Claude gets the box and a list of what sits inside it.
- **Select some words** on the page, then press Point: the note opens on those words, and Claude gets them quoted.
- **Hold ⌥ in a note and say it.** The side panel listens with Chrome's own speech recognition (on your computer when Chrome has your language) and writes the words in as you speak. The first time, a small window asks for the microphone, because a side panel can't (ADR-140).

**Numbers:** the Chromium smoke test now drags a region, selects text and holds ⌥ (with a stand-in recognizer, since test Chromium has no speech service), and all of its checks pass.

**Next:** a try with a real microphone in Chrome, and whether on-device recognition installs on its own.

## 2026-12-11: A morning review, in Chrome

**Built:**
- At the first `loop` of the day, In the Loop for Chrome reads yesterday's Claude Code sessions in that project and writes one page of what went wrong: tools that failed and were retried, permissions refused, turns stopped, "no, I meant…", and Undo in the panel. Each item shows the prompt it happened under and a proposed CLAUDE.md line or test (ADR-141).
- The side panel says when proposals are waiting. On the page, Keep adds the line to CLAUDE.md (or asks Claude to write the test), Adjust lets you change it first, and Undo drops it or takes it back.
- `loop review` writes one by hand; `loop review off` stops the daily one.

**Numbers:** on this project's own last day (6 sessions), it found 6 problems and Claude proposed a specific CLAUDE.md line for 5 of them, in one call of about two minutes.

**Next:** see whether the phrase list catches the corrections people actually type in the panel.

## 2026-12-11: Do it later, in Chrome

**Built:**
- In the Loop for Chrome has a **Later** button beside Send. A note sent as Later waits in a queue for that project and runs on its own once the session has sat idle for ten minutes, while you're away (ADR-142).
- While a Later item runs with nobody watching, Claude may only read and edit files inside the project. Anything else (another folder, an install, the network) waits for a click, in the terminal or with Allow in the panel. A hook checks every tool call, and Claude is told the same rule.
- Before and after each item, In the Loop keeps the project's files as two commits on a private git ref, never on your branch. Each finished item shows Claude's reply, the page before and after, what changed, and Undo, which still works after the session has ended.
- It watches your plan's week: on ordinary days the queue stops at 80% used, and in the last 24 hours before the weekly reset it keeps going until 5% is left, since that usage would expire anyway. The figure comes from Claude Code's own status line, read by a small status line that then runs yours unchanged.

**Numbers:** 14 new tests run one item end to end in a real git repository. They check the idle wait, the guard holding `npm install` and letting an edit in the folder go, the checkpoints, the reply, the before and after pictures, and Undo.

**Next:** a real overnight run on a project, to see how often the guard stops an item and for what.

## 2026-12-12: The iPhone's own voice says names the Mac's way

**Built:**
- When a meeting on the phone falls back to the iPhone's own voice, names now sound the way the Mac's voice says them. The Mac's voice looks up names its main dictionary lacks in the CMU Pronouncing Dictionary ("Kroger", "Nguyen"), and fixes a few brands by hand ("Ikea", "Shopify"). The phone guessed those from Apple's own dictionary, so a name could change sound when the voice switched (ADR-143).
- With each reply, the Mac now sends the names in it, written in the phonetic alphabet, in American and British forms. The phone hands them to Apple's voice, which says the name from that spelling, and picks the form by its voice's accent. Captions and the transcript don't change.

**Numbers:** before building, a small script measured all six English Apple voices on the Mac. Each one said the same phonetic spelling identically whatever word it sat on, so all six follow it. They also showed that stress marks must start the syllable and that most drop a flapped "t", so the Mac writes them that way. The names list takes about 0.6 seconds to make the first time and 27 ms after that, from a 1.8 MB file kept beside the dictionaries.

**Next:** hear it on a real iPhone with an Enhanced voice. Those weren't installed to measure.

## 2026-12-12: Do it later, checked with the real Claude Code

**Built:**
- The Later queue in In the Loop for Chrome now gets its first run on a brand-new session. Claude Code tells hooks a session has started before it starts In the Loop's server, so the "I'm idle" notice went nowhere and a queued item waited until something else happened. The notice now waits for the server in the background and arrives a moment later, without slowing the start.
- A script, `scripts/light-later-real.ts`, starts a real Claude Code session with a Later item waiting and checks the whole thing from the side panel.

**Numbers:** in the real session, the queued item started 19 seconds after launch, as soon as the server was up. Under the permission mode that normally asks nothing, `npm install` still waited for a click. The side panel showed it with Allow and Not now, and after Not now nothing was installed and Claude said why it stopped. The plan's weekly figure was saved, and the owner's own status line still showed.

**Next:** have the panel say that the Later guard held a call and why, as the terminal does (#288).

## 2026-12-22: Launch day for the Mac app

**Built:**
- The site as it is after launch: the Mac download, search engines let in, one address per page on `joinintheloop.com`, a sitemap, and tests that fail if "not out yet" wording comes back.
- The setup guide now matches the app. It still sent people to Terminal, eleven days after the app learned to install Claude Code itself.
- The public repository is an export of this one, and publishing again is the same script (ADR-144).

**Broke,** all found by reading the first hour as a stranger, and fixed with a test each unless noted:
- Installing Claude Code from the app, and signing in, were cut off after 30 seconds while they were still running.
- Connecting Claude while the voice was still downloading left half a voice model, and Claude kept the basic Mac voice for good. It's now thrown away and downloaded again.
- A first meeting that failed (a plan limit, a dropped connection) counted as held, so the next one skipped the kickoff.
- Claude Code kept its own copy of every meeting in `~/.claude/projects`, though the README says everything lives in the loop's folder.
- With a folder shared, a hostile web page could have asked the meeting's background Claude to leak a file's words. It no longer opens pages then.
- One loop's finished build let the Mac sleep while another was still building (no test: Swift).

**Then, the launch itself:**
- The repository, release 0.1.0 and both starting points are public, and `joinintheloop.com` has the Download button. The downloaded file was fetched signed out and matches the build.
- The export's own check stopped the first try: one old commit credited the owner by full name. A second model then found four more ways a name could slip through, so only an exact Claude credit is kept now.
- "How a meeting works" stayed pinned while the picture under it scrolled over it. Found by the owner in a minute; every page check we had looks at a page standing still.

**Next:** five people through a first meeting on their own Macs, and the version check for an old Claude Code.

## 2026-12-22: Builds run on Opus 5.6

**Built:**
- Claude now builds with Opus 5.6 between meetings, at medium effort where it used to be high (ADR-151). If a person's plan doesn't have Opus 5.6, the build runs on Opus 5.5, so nobody loses a build over it.
- `inloop eval --builder` and `--builder-effort` compare builders without touching settings, and a case fails if its build quietly ran on the other model.

**Broke:**
- Opus 5.6 looked much worse at saying why it makes each edit: 77 to 89% explained, against a bar of 90%. The fault was ours. Claude Code now hands back a tool's result while the rest of Claude's response is still arriving, and our trace forgot the stated reason each time (#297). Re-reading the same 20 recordings with the fix gives 100% for both models.
- The website test failed good pages, because its grader counted a hand-drawn shop sign as a third typeface. The wording is clearer now, and every setup was run again on it.
- The newer Agent SDK wouldn't have started builds for someone with the Brain app connected and an older Claude Code. Caught before merging by running real older versions, and fixed with a test.

**Learned:** when a new model fails a check, read the recording before changing the prompt. Both failures were in how we measured.

**Numbers:** over the same nine build cases, Opus 5.6 at medium took 201 seconds on average, against 269 for Opus 5.5 at high, with 530k tokens against 871k and about the same picture grades (0.78 and 0.79). High effort on 5.6 took 310 seconds and graded no better.

**Next:** the spreadsheet test, which fails on every model because its grader sees one sheet of several (#305).

## 2026-12-22: Claude Code's own memory stays out

**Built:** builds, meetings and planning no longer read or write the notes Claude Code keeps for a folder in `~/.claude/projects` (#303). Those belong to the person's own sessions, and one build had spent turns trying to save its own there.

**Learned:** the setting alone wasn't enough. With `CLAUDE_CODE_DISABLE_AUTO_MEMORY=0` in the shell, a planted note was still read, so the app sets that variable too. A live build afterwards made no attempt to write there.

## 2026-12-22: The spreadsheet test sees the whole spreadsheet

**Built:**
- The test that asks for a pottery studio's 12-month financial model now shows its grader every sheet, in full, and grades them as one model (#305). It used to show one sheet of five to seven.
- Formulas that subtract another sheet's cell, like `=B17-model!G14`, work.

**Broke:**
- That formula showed `#REF!`: we read `B17-model` as the name of a sheet. We had put the error down to Claude's model, but the model was right. Two of seven builds ran into it, and one spent a round working around it.
- Long sheets scroll inside a box, so even a picture of the right sheet lost everything past about row 15.
- Once the grader could see everything, it failed good models over a `0` without its dollar sign. The rubric now says that isn't a reason to fail.

**Learned:** try a test on broken work as well as good. We re-graded the seven models already built, plus six copies we broke on purpose (missing cost lines, no break-even month, two sheets that disagree, two kinds of error value, all costs in one column). All seven pass and all six fail, each for the thing we broke. Tests: `test/eval-rubric-sheets.test.ts`, `test/formulas.test.ts`.

**Numbers:** 3 of 3 new builds pass on Opus 5.6 at medium effort, 9 out of 10 each, 386k to 726k tokens and about four minutes a build (`run_01mafyscbev52djjw9y200mqv8`, `run_01mafyscbe6n3npwf2q9326cjq`, `run_01mafyscbe1dmzc5m3db7b6jkd`).

**Next:** a zero in a money column should read `$0` (#313).


## 2026-12-22: Version 0.2.0, four gaps a new person would hit

The owner asked for big things that keep the core and make it work better. Walking every screen as a newcomer gave the list.

**Built:**
- **A sample meeting** to play before connecting anything, in the real meeting room (#307, ADR-147).
- **Start from a folder:** pick one, see what would be read, correct the draft, meet (#309, ADR-146).
- **Send a copy:** a page, deck or document as one file that opens anywhere, through the Mac's share menu (#308, ADR-150). Before this, work could be made and presented but not sent to anyone.
- **Archive or delete a loop, move or cancel a meeting,** without finding a folder or asking Claude (#306, ADR-145).
- What a stopped meeting agreed now gets built, and a Claude Code too old to build is caught during setup (#308, ADR-148).

**Broke:** a second model reviewed each change and found 19 problems before they merged. The ones worth remembering:
- A page from an unreviewed link could shed its network rule in a copy, by writing `<head>` inside a script. Searching a page's text for a tag isn't parsing it, so the rule now goes first.
- A password spreadsheet with its heading on row six would have been read, because only the first four rows were checked.
- "Nobody else is using this loop" was a look, not a lock.

**Then, running real loops for the site's samples** (nine meetings, ten builds) found what tests hadn't:
- A first meeting where the person said goodbye early left nothing to build. It now leaves a first version, from the charter.
- After a build of 13 changes, no meeting plan could pass its own check: every change needed its own part, and there's room for 14. Related changes now share one. On that same project it went from failing to planning three times out of three.
- Open questions mostly stayed open instead of becoming a card to tap, because the rules made that awkward. The eval went from 1 in 5 to 5 in 5 (19k to 29k tokens a run, from 28k to 40k).
- A decision card greyed out the two posters being chosen between.

**Learned:** when a model keeps breaking a rule, check whether the rules can all be met at once. Both planner faults were ours. Also, the site's roles section used names the app had dropped. Words on the site that name things in the app need checking against it at each release.

**Next:** five people through a first meeting, and a first plan that asks for what's in the person's head (#314).

## 2026-12-22: The log names the right reason

**Built:** when no meeting plan is saved, the run now reports the last refusal (#315). The gap itself was closed in 0.2.0: related changes share a part.

**Broke:** the ticket blamed missing words, because the log did. The recording (`run_01mafxdet7yd1zjn10r65tec68`) showed the planner had fixed those on its second try, then was refused for sending 19 parts when 14 were allowed. That refusal happens before our code sees the plan, so the log kept the first try's errors.

**Learned:** two sessions fixed this on the same day without knowing. The new tests send plans through the real tool, limits included: `test/plan-long-build.test.ts`.
