# In the Loop

**Work with Claude in scheduled meetings instead of chat.**

Chat ends with output nobody reviews or acts on. In the Loop works the way people already work with each other. You meet. Claude shows what it built since last time, takes your feedback, makes small fixes while you watch, agrees next steps with you, and books the next meeting. Between meetings, it builds.

> **Status: early development (Milestone 6 of 6, getting ready for release).** The Mac app runs voice meetings with a natural local voice, a live stage that shows pages, slide decks, documents and spreadsheets, click-to-pin feedback, notes between meetings, a trace viewer, calendar invites and a "what changed" opening. See [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Try the app

The app runs on your own [Claude Code](https://code.claude.com), so install that first (`curl -fsSL https://claude.ai/install.sh | bash`). It uses your Anthropic API key, or your Claude Code login if you choose.

```bash
npm install
npm run inloop -- doctor --install   # auth, SDK, and headless Chromium
brew install whisper-cpp             # local speech-to-text
mkdir -p ~/InTheLoop/.inloop/models && curl -L -o ~/InTheLoop/.inloop/models/ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
npm run app:build && mac/build.sh      # the native Mac app (needs Xcode)
open "mac/build/In the Loop.app"
```

(`npm run app` runs the older Electron build.)

Pick or create a project, or start from a **loop**: plan an event, start a business, pick up a hobby, or coaching. A loop is one way of working with Claude, as a folder: the first meeting's questions, what gets built in between, and how later meetings run. Write your own in `~/InTheLoop/loops/`, or contribute one (see [`templates/loops/README.md`](templates/loops/README.md)). A loop can change what Claude makes and how meetings run, never which tools Claude has or where it can write. Before every meeting there's a device check, like a video call's: see that your mic hears you, pick your mic and speaker, test the speaker, and optionally turn on your camera (only you see it; video never leaves your Mac). In the meeting it listens the whole time, like a normal call. Mute with ⌘D, or switch to push-to-talk in the side panel. Click **Point at something** and then any part of your site to tie what you say to it. Decisions show up as cards you can click or answer aloud. When the meeting ends, the app keeps building until the next one, as long as it stays open.

Claude presents whatever suits the work: a web page, a slide deck, a document or a spreadsheet, all on the same stage. Between meetings, **See the work** opens everything Claude has made. Pin any part, down to one slide or one cell, and leave a note; Claude gets it with a screenshot and starts on it if it's free.

Claude speaks with **Kokoro**, an open voice model that runs on your Mac (Heart by default; Michael, Emma or the Mac voice are options). It downloads once, about 170 MB, and nothing you say or hear leaves your Mac for it.

Once you agree on a time for the next meeting, add it to your calendar with **Add to Calendar** or **Google Calendar**. The event's link opens the app on that meeting. The next meeting opens with what changed: a screenshot for each change, a before/after you can drag across, and a link to why each change was made.

### Uninstalling

Drag **In the Loop** from Applications to the Trash. That leaves a few things behind, which you can remove too:

- `~/Library/Application Support/In the Loop/` (the voice model, about 170 MB, in `models/`)
- `~/Library/Logs/In the Loop/` (the app's logs, including `shell.log` and the iPhone's `phone.log`)
- the API key, if you gave one: in **Keychain Access**, search for `dev.intheloop.mac` and delete that item
- the app's settings: `~/Library/Preferences/dev.intheloop.mac.plist`, plus anything macOS keeps for it under `~/Library/Caches/` and `~/Library/WebKit/` named `dev.intheloop.mac`
- the Microphone and Speech Recognition permissions: remove **In the Loop** in System Settings › Privacy & Security

`~/InTheLoop/` is yours: your projects, their history and your notes live there, so keep it. Delete it only if you want all of that gone. Claude Code is your own install and stays as it is.

## Try it (CLI)

Requires macOS, Node 22+, and Claude Code installed and logged in (or an API key; see [Auth](#auth)).

```bash
npm install
npm run inloop -- doctor --install       # checks auth + SDK, installs headless Chromium for screenshots
npm run inloop -- new bakery             # creates ~/InTheLoop/bakery, its own git repo (--loop event|business|hobby|coaching)
npm run inloop -- meet bakery            # a live meeting in the terminal (add --voice to hear it)
#   or replay a recorded meeting:
npm run inloop -- process bakery fixtures/transcripts/onboarding-bakery.md
npm run inloop -- status bakery
npm run inloop -- trace <run_id> --why   # why did the agent do that?
npm run inloop -- why bakery <sha|fb_id> # why does this change exist? commit → task → feedback → your words
```

In a meeting, type to talk. Use `/point .hero h1 | make this bigger` to point at part of the site, and `/bye` to leave. When the meeting ends, the builder starts working through the plan, **as long as the process keeps running on your Mac**.

## How it's built

Everything lives in a folder on your Mac, `~/InTheLoop/<project>/`: the plan, your feedback, what Claude learned, the notes, the transcripts and the work itself, all as plain files in a git repo you can open. Two agents work in it, both built on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview):
- **The host** runs meetings. It can only use meeting tools (capture feedback, update the plan, save a note, ask a decision, show something on stage), and each of those writes to the project's files. The app, not the model, decides when the meeting moves between phases.
- **The builder** reads the whole project and writes the work in `site/`. The app commits and takes screenshots for it.

Neither has a shell. Nothing goes to any server but Anthropic's, through your own Claude Code; speech recognition, the voice and screenshots all run on the Mac.

Every action is traced to `runs/*.jsonl` with the agent's stated reason. Commits carry trailers, so any change can be traced back to the sentence in the meeting that caused it. In the app, press ⌘⇧D for the trace viewer: every meeting, live edit and build as a timeline, and a "why" view that walks from any commit back to what you said.

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): how it works
- [`docs/decisions/`](docs/decisions/): why it works that way, including where the build diverged from the original [`SPEC.md`](SPEC.md)
- [`docs/DEVLOG.md`](docs/DEVLOG.md): what broke and what we learned

## Usage

On your Claude login, In the Loop shows how much of your plan's 5-hour and weekly limits you've used (`inloop status`), not dollar estimates, because nothing is charged per call. Most usage comes from building between meetings. With an API key it shows estimated spend instead.

## Auth

In the Loop has no login code of its own. By default it uses whatever your own Claude Code install is logged into, which is fine for **your own personal, local use**. Set `"auth": {"mode": "api-key"}` in `~/InTheLoop/config.json` to use `ANTHROPIC_API_KEY` instead. Anthropic doesn't allow third-party products to offer claude.ai login to other people without approval, so don't build a service on top of other people's subscriptions. See [ADR-002](docs/decisions/002-auth-modes.md).

## Development

```bash
npm run typecheck && npm test && npm run lint
npm run redteam      # live guardrail test against the real builder (spends tokens)
```

In the Loop is MIT licensed (see [`LICENSE`](LICENSE)); the repository goes public at launch (ADR-062, `docs/PUBLIC-RELEASE.md`). Your work stays yours: every loop, plan, charter and moodboard is a plain file in `~/InTheLoop` that you can open and take with you. What ships with the app, and under which licences, is in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). To report a security problem, see [`SECURITY.md`](SECURITY.md).
