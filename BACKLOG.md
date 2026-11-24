# In the Loop: backlog

Future work worth building, so it isn't lost between sessions. `/buildout` reads this file when there is
spare plan usage at the end of the week and builds the `todo` rows it can finish alone. Every PR that
touches the project updates it: mark rows done with the PR number, add what you found, re-triage.
Bigger product directions live in `docs/ROADMAP.md` and the GitHub issues; this is the buildable list.

**Triage.** Impact is *users helped × how much it helps*. Broken first impressions beat new content; new
content beats polish. Size: S (under an hour), M (a session), L (several sessions; split before building).

**Status:** `todo` (buildable without Jack) · `doing` · `done (#PR)` · `blocked (Jack: why)` · `parked`

A `todo` row has to be clear enough to build unattended: what, where, and how you'd know it's done.
Anything that needs Jack's taste, login, money or a product call is `blocked (Jack: ...)` until he answers.

---

## P0: broken or embarrassing

| ID | Ticket | Size | Status |
|---|---|---|---|
| B1 | **A notarized DMG from main.** `dist-mac/arm64` is from Oct 29 and un-notarized, so Gatekeeper refuses it on another Mac. Run `scripts/package-mac.sh arm64 --notarize inloop`, check `spctl -a -vv` says Notarized Developer ID, then run mac-smoke against it (`INLOOP_APP=…`). Needs about 1 GB free. | S | done (#137 follow-up: `dist-mac/build-86`, notarized Nov 10) |
| B2 | **Remove or archive a loop, and move or cancel a booking, outside a meeting.** There is no `project:delete`/`archive` or `meeting:cancel` in `service.ts`; an abandoned loop stays in the sidebar for good. Add "Remove from Home" (archive, files kept) on the loop's page and "Pick a new time" on a missed booking. Done when both work from Home and have tests. Decided 2026-11-22: Archive and Delete in the loop page menu; Delete removes the loop record only, never files in the user's folders. Cancel or move a booking from the loop page. Re-sized 2026-11-24: L, split before building. (a) Archive and Delete: the loop page has no menu yet, and eight places list loops on their own (`projectNames`, the brain's loop index, moodboards, past work, sharing, trace, host report, phone log) and must skip an archived one; a sub-loop's `parent` dangles if its parent is deleted. (b) Cancel and move a booking: no path exists outside a meeting (only `schedule_meeting` writes `cancelled`), and the invite needs a `METHOD:CANCEL` .ics so calendars drop it. Shared folders are only recorded paths, so deleting a loop's folder never touches them. | L | todo |
| B3 | **A new Anthropic key with no credit passes the key check.** `Account.swift` validates against `/v1/models`. Confirm what it returns at zero balance; if 200, say "add credit" at the key field when the first real call fails with a billing error (the error line exists: `errors.ts` `billing`). | S | done (#159) |
| B4 | **"Use my Claude Code login" when Claude Code isn't signed in.** `loginLikely` is only "~/.claude exists". Find a check that doesn't read credentials (e.g. `claude auth status` if the CLI has one) and use it in `Account.status()`. | S | done (#151) |
| B5 | **One loop with an unreadable `sessions.json` blanks Home for every loop.** `service.ts` `listProjects` uses `Promise.all(summary)`. Catch per loop and show that one as "Couldn't read this loop". Test with a corrupt file. | S | done (#148) |

## P1: build-out (more of what works)

| ID | Ticket | Size | Status |
|---|---|---|---|
| B6 | **Say when a build is waiting on the plan's usage limit, and retry at the reset.** Builds don't read `lastPlanUsage`; a limit stop now says so (`stoppedText`) but Try again just fails until the reset. Schedule one retry at the reset time and say the time on Home. | M | done (#160) |
| B7 | **The microphone step when access was already refused.** `Onboarding.tsx` `MicStep` still says "macOS will ask once"; show "Microphone access is off" with Open System Settings and re-check on focus, as the pre-join does. | S | done (#155) |
| B8 | **A dropped connection mid-meeting only shows "Thinking…".** When `host.stall` fires (`providers/claude.ts`), send a note with `show: true`: "Still waiting on Claude. Your connection may be slow." | S | done (#154) |
| B9 | **Open at login**, as a switch in Settings › About (`SMAppService.mainApp`), so builds carry on after a restart of the Mac without opening the app. Decided 2026-11-22: Off by default, a switch in Settings > About. S, can run tonight. | S | done (#157) |
| B10 | **A way to get a newer build.** No updater exists. Smallest: "Check for a newer version" in About opening the download page; Sparkle later. Decided 2026-11-22: Builds live on GitHub releases; About gets "Check for a newer version" opening releases/latest. Sparkle later. | M | done (#158; the page works once B28 makes the repo public and publishes v0.1.0) |
| B18 | **Start a loop from any folder** (the owner's big goal, 2026-11-10: "take any existing work and put it into In the Loop"). New loop gets "Start from a folder": pick it, Claude reads it (the past-work reader, capped and redacted), drafts the charter and first follow-up, and the folder is shared with the loop (ADR-110). Today past work only lists Claude Code folders. | L | todo |
| B19 | **Keep working on work where it lives.** Shared folders are read only; "edit my existing site in place" needs write access with an undo (a git repo: commit there; otherwise copies). Needs a decision on which. Decided 2026-11-22: Copy in by default; edit in place only for git repos, with a commit per change as the undo. Build after launch. | L | todo |
| B20 | **Bring in more than folders:** a Google Doc, a claude.ai project export, a GitHub repo URL, as starting work for a loop. | L | todo |
| B21 | **A shared folder that moved** shows "Can't be found right now" and has to be added again; offer "Find it…" on that row. Also: share a folder from the first-run past-work step (it lists the folder but doesn't share it). | S | todo |
| B22 | **Names said wrong:** a place in Settings to fix how a word is said ("say it like…"), feeding `SAID_RIGHT`; today it's a code change. The iPhone's voice doesn't use the CMU names layer. | M | todo |
| B23 | **Speech recognition mishears the loop's own words** (Nov 10 meetings: "ingredients" heard as "Radians", "launch this publicly" as "watch this publicly", "I want" as "I won"). Hand the recognizer the loop's vocabulary (charter, plan and stage words as contextual strings) and names from `pronunciations.json`. | M | todo |
| B24 | **The kickoff asks the same question again and again** when the person is still adding to the one before ("Any constraints, dates or budget?" four times on Nov 10). Ask once, then fold later additions in without re-asking. Needs the kickoff evals. | M | todo |
| B25 | **The iPhone's voice ignores pronunciation corrections** (ADR-111) and the names dictionary: the phone speaks Claude's lines itself. Send the "as said" text beside the shown text, or sync the list. | M | todo |
| B26 | **The builder asks for a folder when it's blocked on files outside the loop** (queue a question pointing at Your folders), instead of building around it. A builder prompt change: run the builder evals before and after. | S | todo |
| B27 | **A reply whose stage move was refused** (the person had already clicked Next) should end silently; the wording now tells the host so, but the app could drop the rest of that reply itself. | S | todo |
| B11 | **Small-step loops read "1 of 5 done" and stop.** `service.ts` sets `total: open.length`; a small step does one task by design. Show the step's own total. | S | done (#153) |
| B12 | **The "build stopped" notification opens the pre-join**, which has no Try again. Link it to the loop's page (`notices.ts`, `projectLink`). | S | done (#152) |
| B13 | **A meeting left `in_progress` by a hard quit is never repaired.** At service start, mark leftover `in_progress` meetings held (with their transcript if it was written). | S | done (#150) |

## P2: polish and platform

| ID | Ticket | Size | Status |
|---|---|---|---|
| B14 | **An Open Terminal button** beside the install line in Connect Claude (needs an `app:open-terminal` call in `App.swift`). | S | done (#161) |
| B15 | **Uninstall note** for testers: what's left behind (`~/Library/Application Support/In the Loop/models`, the log, the Keychain item) and that `~/InTheLoop` is theirs to keep. In the DMG or README. | S | done (#156) |
| B16 | **The week's "now" label is cut off** at the bottom edge of Home's calendar late in the day (`home-ready` in ui-shots at 5 PM). | S | todo |
| B17 | **Speech with no on-device recognizer:** block joining by voice at the pre-join when the speech check says unavailable, instead of a note after the first sentence. | M | todo |
| B28 | **Launch: a public release and the Download button.** Notarized arm64 DMG as GitHub release `v0.1.0`; the site's button points at `releases/latest` (`docs/PUBLIC-RELEASE.md`). Unblocks B10. | S | blocked (Jack: Board calls + GitHub + Apple sittings, 15 min: say the license, MIT or AGPL-3.0; create the free org joinintheloop at github.com/organizations/plan; check developer.apple.com > Certificates has a Developer ID Application cert, else create one) |
| B29 | **Launch: README, CONTRIBUTING and issue templates for strangers,** with the video up top; decide what in DEVLOG, owner-notes and BACKLOG moves private. | M | todo |
| B30 | **A sample meeting on first run,** before any setup: a recorded loop the person can click through in under five minutes, so the app shows what it is before asking for Claude Code. Every launch studied (Gamma, Show HN's rules) says the first minutes decide it. | L | todo |
| B31 | **Something to share after a meeting:** a recap card (what changed, before and after, what was decided) saved as a picture, with the mark. NotebookLM spread on an output people wanted to post. | M | todo |
| B32 | **A real recorded meeting, 60 to 90 seconds,** for Show HN, Product Hunt and the README: the owner's voice, Claude showing work, a decision. The current video is animated from real screens, not a recording. | M | todo (needs Jack's voice) |
| B33 | **Site: real screenshots or example work per loop** on the home page (the nine loops aren't shown since the gallery was retired), and a dark theme. | M | todo |
| B34 | **A ChatGPT plan as well as a Claude plan:** Codex on the person's own ChatGPT subscription as a second builder and host (ROADMAP, Other model providers). The site says "coming next"; until it ships, only Claude builds. The owner, 2026-11-15: "i want to support chatgpt out of the box"; do this before launch. | M | todo |
| B35 | **Setup without Terminal:** the app installs and signs in to Claude Code itself (a button, the browser sign-in, done), so "consumer easy" doesn't stop at pasting two commands. | M | todo |
| B36 | **Credit: the owner's name and a link on `web/built.html` and the README,** plus a short write-up or talk-through video of how it was built. Needs him to say which name and link. | M | todo |
| B37 | **For Chrome: try it on a claude.ai artifact and on a real dev server (Vite, Next) in the owner's Chrome.** The smoke test covers a plain page in Chromium; artifact pages render inside a sandboxed frame, where the picker and the screenshot haven't been tried. Fix what breaks. | S | todo (needs Jack's Chrome) |
| B38 | **For Chrome: say which file.** In dev builds, read the component's source file and line (React and Vue dev data, `data-source` attributes) from a main-world script and add it to the pin, so Claude doesn't search for the element. | S | todo |
| B39 | **In the Loop for Chrome: a real install.** Done here: the npm package (`light/package.json`, `intheloop`, command `loop`), the store zip (`light/tools/pack.mjs`), the listing text (`light/STORE.md`), the standalone repository (`light/tools/export.mjs`). Left, all on the owner's accounts: create the `joinintheloop` GitHub organisation and push `joinintheloop/chrome`; `npm publish` from `light/`; register as a Chrome Web Store developer ($5, once), upload the zip, then put the item's ID in `STORE_EXTENSION_ID` (`light/server/channel.mjs`) and publish the package again. | M | blocked (Jack: GitHub + store accounts sitting, 20 min: sign up at npmjs.com and claim the intheloop name; Chrome Web Store dev account, $5, same one as brain B22; the third account in ADR-115) |
| B40 | **In the Loop for Chrome: the startup warning.** Each start shows Claude Code's development-channel warning, under a flag with "dangerously" in its name. It is the first thing a stranger sees and the biggest trust cost of the launch. Ask Anthropic what it takes to be an approved channel (or a plugin on their marketplace); until then the README and the site say to expect it. Decided 2026-11-22: Launch with the warning and a one-line README note on why it shows; agent drafts a note to Anthropic for Jack to send if he wants. | S | todo |
| B41 | **For Chrome: busy or idle.** The panel shows "Claude is on it" from its own last send only. Read the session's real state (hooks: prompt submitted, stopped) so it also shows work started in the terminal. | S | todo |
| B42 | **For Chrome: more ways to point.** Drag a region, select text, and hold a key to say the note aloud (the app's voice pipeline is Mac-only; Chrome's own speech recognition first). | M | todo |
| B43 | **In the Loop for Chrome, in the app:** pins from the app's stage between meetings, in the same format, landing in the loop's inbox for the next build. | M | parked (after the side panel has been used for a week) |
| B44 | **For Chrome: what each turn used.** Under each reply in the panel, the turn's tokens and how much of the 5-hour and weekly plan is left (from the session's transcript in `~/.claude/projects/` and the status line's data); plan usage, never dollars, on a subscription. | S | todo |
| B45 | **For Chrome: the morning review.** Off hours, read the day's sessions (what was asked, tool errors, retries, corrections like "no, I meant", permission stops) and write one page: where things went wrong, what the prompt was, and a proposed CLAUDE.md line or test for each. Keep / Adjust / Undo on each, like the running review. | M | todo |
| B46 | **For Chrome: "do it later" and the last-day queue.** A pin or note can be sent as Later; queued items run unattended when the session is idle, and on the last day before the weekly reset the queue runs up to a set floor of plan usage (the `/buildout` idea, for anyone). Each finished item gets a before and after. Decided 2026-11-22: Unattended queue runs only edits inside the project folder with a checkpoint commit; anything outside, installs, or network calls wait for a click. Build later (M). | M | todo |
| B47 | **For Chrome: undo and before/after.** A checkpoint commit per feedback, a before and after picture under Claude's reply, and an Undo button that puts that one change back. | M | todo |
| B48 | **For Chrome: what the page already knows.** Attach console errors and failed requests since the last reload to a pin, and a phone-width screenshot beside the desktop one. | S | todo |
| B49 | **For Chrome: a review link for someone else.** A client or teammate opens a link, points and notes with no terminal, and their pins arrive in the builder's session marked as theirs. Needs a relay, so it gets a cost estimate and an ADR first. Parked 2026-11-22: after launch; needs a relay and a cost estimate. | L | parked |
| B50 | **The name.** Settled 2026-11-16: the brand is In the Loop, the side panel is In the Loop for Chrome, the command is `loop`, the package is `intheloop` (ADR-115). | S | done (ADR-115) |
| B51 | **For Chrome: the store's pictures and a 30-second clip.** The store wants 1280×800 screenshots; `light-smoke` shoots the panel alone at 380×760. Add a mode that shoots the whole window (the demo page with the panel beside it) at 1280×800 and 2x, the five in `light/STORE.md`, and the 440×280 tile. Then a 30-second screen recording of point, say, change for the README, the site's hero and the Show HN. | S | todo (the clip needs Jack's Chrome) |
| B52 | **For Chrome: the launch-blocking three.** Pointing alone is common now (`docs/brain/research/2026-11-16-point-and-tell-tools.md`), so before the Show HN build B38 (say which file), B47 (undo and before/after) and B41 (busy or idle), and try it on a real dev server (B37). B49 (a review link for someone with no terminal) is the one nobody else has; it follows the launch. | M | todo |
| B53 | **The app's site links move to `joinintheloop`** in the flip PR (`web/*.html`, the README, the app's starting points), once the organisation exists and the repo is transferred. | S | blocked (Jack: the organisation) |

---

## Done

- The public site, in `web/`: open source and download card, 52-second video, questions, setup guide, privacy page; launch checklist active again (ADR-062 amended).
- Pronunciation corrections (ADR-111), plain clicks on stage (ADR-112), the host offers the folder picker when access is the blocker.
- Shared folders (ADR-110), names from the CMU dictionary, real waiting words (#138), Tell me now cuts in.
- #137 Ship-readiness pass: first run can't dead-end, meeting failures say so, interrupted builds resume, the installed app's quit/close/settings/log behaviour (ADR-109).
