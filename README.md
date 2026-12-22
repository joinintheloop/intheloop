# In the Loop

**Work with AI in meetings, not chat.**

In the Loop is a Mac app for work that takes more than one sitting: a website, a business plan, an event, a logo. You and your AI meet on a schedule, it shows you what it made since last time and you decide what's next, and between meetings it does the work.

[![A frame from the 52-second video: a meeting in In the Loop, with the bakery website on screen. Click to watch.](docs/media/video-poster.jpg)](https://joinintheloop.com/#watch)

[Watch the 52-second video](https://joinintheloop.com/#watch)

## Get it

**[Download for Mac](https://github.com/joinintheloop/intheloop/releases/latest/download/InTheLoop-arm64.dmg)**, open the file and drag In the Loop to Applications. It is signed and notarized by Apple. Every version is on the [Releases page](https://github.com/joinintheloop/intheloop/releases/latest), or you can [build it from source](#build-from-source). It is free and MIT licensed.

You need:
- **A Mac with Apple silicon** on macOS 14 or later.
- **An AI plan:** a Claude Pro or Max plan, or an Anthropic API key, through [Claude Code](https://code.claude.com), which the app installs for you if it isn't there. The app runs your own Claude Code; it never sees your password. The site's [setup guide](https://joinintheloop.com/setup) walks through it step by step. A ChatGPT plan doesn't work yet.
- **A microphone,** or you can type instead.

There is also [In the Loop for Chrome](light/), a side panel for people who already build with Claude Code, and an iPhone app that comes later.

## What a meeting is like

Start a loop with one sentence ("a website for my bakery", "plan Mia's 40th"), or from a starting point such as Plan an event, Business plan, Learn something or Coaching. The first meeting asks a few questions, writes down the goal with you, and agrees when to meet next, which you can add to your calendar.

Between meetings your AI builds what you agreed: pages, a slide deck, a document, a spreadsheet. When you meet again it opens with what changed, puts the work on screen and walks you through it. You talk, click any part of it to point at it, and decide. Choices come up as cards you can click or answer out loud. It keeps working after the meeting for as long as the app is open.

Your AI speaks with [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), an open voice model that runs on your Mac (about 170 MB, downloaded once). Your voice is turned into text on your Mac by Apple's speech recognition.

## What it can and can't touch on your Mac

Everything lives in `~/InTheLoop/`, one folder per loop, as plain files in a git repository you can open, copy or delete.

- **Claude writes only inside the loop's `site/` folder.** It reads the rest of the loop folder, but not `.git` or `.env` files. It has no shell, so it can't run commands; the app makes every git commit itself. These rules are enforced in code before every tool call, not by asking the model ([ADR-003](docs/decisions/003-guardrails.md), [`src/core/guards/`](src/core/guards/)).
- **The meeting host has no file tools,** only meeting tools: save feedback, update the plan, ask a question, put something on screen, book the next meeting.
- **When the host hands a question to Claude during a meeting,** that Claude can read the loop folder (with the same limits) and folders you share, and search the web. It can't write anything or run commands.
- **Folders you share with a loop are read only,** picked in the Mac's own folder picker. Common key and password files in them (`.env`, SSH and cloud keys, `.pem` and similar) are never read; take any other secrets out before you share a folder ([ADR-110](docs/decisions/110-share-a-folder-of-existing-work.md)).
- **If you ask it to suggest loops from your past work,** it lists the folders Claude Code has worked in on this Mac. For the ones you tick, it reads their `CLAUDE.md` (or README), Claude Code's notes and the title and last request of recent sessions, capped, plus your own Claude Code instructions if you tick those too, and sends that to Claude to suggest loops. It hides text that looks like a key or password first, but that check can miss some. It never reads whole conversations ([ADR-064](docs/decisions/064-onboarding-from-past-work.md)).
- **If you start a loop from a folder,** it first counts what's in there by name. When you press Read it, it sends the start of up to 24 files and the names of others to Claude for a first draft, which you can change or drop. It skips files named like passwords or keys and hides text that looks like one, but that check can miss some. The folder is then shared with that loop, read only ([ADR-146](docs/decisions/146-start-from-a-folder.md)).

What leaves your Mac:
- **To Anthropic, through your own Claude Code:** the words of a meeting as text, the loop's files, what you point at, and folders you share. If you give the app an API key, it checks the key with Anthropic directly. When the host hands a question to Claude during a meeting, that Claude can search the web and open pages, so its search words and the addresses it opens reach those sites. With a folder shared, it only searches.
- **One-time downloads:** Claude Code from claude.ai (if you press Install), the voice model from Hugging Face and pronunciation lists from GitHub.
- **When you start from someone's GitHub repository:** the app asks GitHub about it and downloads it. Nothing of yours is sent.
- **When you save a link to a moodboard:** the app fetches that page, and its picture, once, to show a preview, so that site sees the request.
- **Only if you turn it on:** another model as meeting host (Gemini or any OpenAI-compatible server you name, on your own key). Your iPhone away from home (through Firebase, encrypted on your devices). Shared loops (a private GitHub repository you own). Letting Claude search your notes in the Brain notes app while it builds (off by default).

The app has no account, no server of its own, and no analytics. Its logs stay in `~/Library/Logs/In the Loop/`. The site's [privacy page](https://joinintheloop.com/privacy) has more detail.

## How it's built

For engineers, the parts worth reading:

- **Two agents on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview).** A fast host runs the meeting and a stronger builder does the work between meetings. Code, not the model, decides when a meeting moves on and what counts as agreement ([`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)).
- **Guardrails that don't trust the model.** Every tool call goes through one guard that checks paths and tools: the Agent SDK's `PreToolUse` hook for Claude, and the app's own dispatcher for other meeting hosts ([ADR-003](docs/decisions/003-guardrails.md), [ADR-097](docs/decisions/097-host-providers-and-gemini-on-test-loops-only.md)). `npm run redteam` tries to break out against the real builder.
- **Evals.** 33 cases in [`evals/cases/`](evals/cases/) run through the same code a real meeting uses, scored by code checks and a model judge, with every suite run kept in [`evals/history/`](evals/history/) ([ADR-006](docs/decisions/006-eval-design.md)). A host lab has Claude play the person and judge the meeting ([ADR-099](docs/decisions/099-the-host-lab.md)).
- **Decision records.** More than 100 of them in [`docs/decisions/`](docs/decisions/), each with the options and why one was picked, including where the build left the original [`SPEC.md`](SPEC.md).
- **Traces.** Every action is written to `runs/*.jsonl` with the agent's stated reason, and commits carry trailers, so `inloop why` (or ⌘⇧D in the app) walks from any change back to the sentence in the meeting that caused it ([ADR-004](docs/decisions/004-trace-format.md), [ADR-009](docs/decisions/009-trace-viewer.md)).
- **What broke and what we learned,** session by session: [`docs/DEVLOG.md`](docs/DEVLOG.md).

## Build from source

You need Node 22 or later, Xcode (for the Mac app), and [Claude Code](https://code.claude.com) installed and signed in. Check what you're installing: the official instructions are on Anthropic's site.

```bash
npm ci
npm run inloop -- doctor            # checks Claude Code, the SDK and your sign-in
npm run app:build && mac/build.sh   # builds the Mac app
open "mac/build/In the Loop.app"
```

The app uses whatever your Claude Code is signed in to, for your own personal use. To use an API key instead, set `"auth": {"mode": "api-key"}` in `~/InTheLoop/config.json` and `ANTHROPIC_API_KEY` in your environment ([ADR-002](docs/decisions/002-auth-modes.md)). Anthropic doesn't allow apps to offer Claude sign-in to other people, so don't build a service on other people's plans.

### From the terminal

```bash
npm run inloop -- doctor --install    # also installs the Chromium the CLI uses for screenshots
npm run inloop -- new bakery          # makes ~/InTheLoop/bakery
npm run inloop -- meet bakery         # a meeting in the terminal; type to talk, /bye to leave
npm run inloop -- process bakery fixtures/transcripts/onboarding-bakery.md   # or replay one
npm run inloop -- trace <run_id> --why
npm run inloop -- why bakery <sha|fb_id>
```

When a meeting ends, the builder works through the plan for as long as the process keeps running.

### Checks

```bash
npm run check     # typecheck, lint and tests; must pass before a pull request
npm run eval      # the eval suite (uses your plan or key)
npm run redteam   # the guardrail check against the real builder (uses your plan or key)
```

## Uninstalling

Drag **In the Loop** from Applications to the Trash. That leaves a few things you can remove too:

- `~/Library/Application Support/In the Loop/` (the voice model, about 170 MB, in `models/`)
- `~/Library/Logs/In the Loop/` (the app's logs)
- keys, if you gave any: in **Keychain Access**, search for `dev.intheloop.mac` (an Anthropic key) and `inloop-` (keys for other meeting hosts) and delete them
- settings: `~/Library/Preferences/dev.intheloop.mac.plist`, and anything named `dev.intheloop.mac` under `~/Library/Caches/` and `~/Library/WebKit/`
- the Microphone and Speech Recognition permissions: remove **In the Loop** in System Settings › Privacy & Security

`~/InTheLoop/` is your work: your loops, their history and your notes. Keep it unless you want all of that gone. Claude Code is your own install and stays as it is.

## Contributing, security, license

- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to send a fix, an idea or a loop.
- [`SECURITY.md`](SECURITY.md): report security problems privately.
- MIT licensed ([`LICENSE`](LICENSE)). What ships with the app, and under which licences: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
