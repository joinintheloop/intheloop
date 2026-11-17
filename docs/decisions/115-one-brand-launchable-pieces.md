# 115: One brand, pieces that launch on their own; Loupe becomes In the Loop for Chrome

- **Status:** accepted
- **Date:** 2026-11-16
- **Works with:** ADR-113 (the Chrome side panel), ADR-062 (open source), ADR-060 (the identity)

## Context
The owner, 2026-11-16: "help me restructure in the loop in launchable bites. I want to launch the sidebar feedback tool as usable in independent way and then other pieces under 1 branding … open source but also accessible to people who just want to download software … yes i like on ramp … i change loupe to 'loop'".

Until now there was one launch: the Mac app, with the repository flipped public the same day. That launch waits on a long list (`docs/PUBLIC-RELEASE.md`). The side panel in `light/` works today and asks far less of a person: Chrome and a terminal they already use.

A market check the same day (`docs/brain/research/2026-11-16-point-and-tell-tools.md`) changed two things ADR-113 assumed. At least six tools already send what you click on a page to a Claude Code session, and Claude Code's desktop app has its own select-and-annotate in its preview. So the side panel is not a product to win a category with. It is the on-ramp: the two-minute way to feel "see the work, react to it" before the meeting app, which nothing else does.

## Options
**The name of the side panel**
1. **In the Loop for Chrome** (chosen), with `loop` as the command. One brand, each piece named by where it runs.
2. **Loop.** Shortest. But Claude Code has a built-in `/loop` command that does something else, Microsoft Loop exists, and the word can't be searched for or owned.
3. **Loupe.** A second name that sounds the same as the first when said aloud, and taken on npm.

**Where its code is public**
1. **Its own small repository** (chosen), cut from `light/`.
2. **The whole repository, flipped first.** One place, but the side panel waits on every app chore.

**Who owns the repositories**
1. **A new organisation, `joinintheloop`** (chosen), matching the domain. `intheloop`, `in-the-loop` and `intheloopai` are taken on GitHub.
2. **The owner's personal account.** No new account, but the handle isn't the brand and moving later breaks links.

**Product Hunt**
1. **Once, for the family** (chosen), when the Mac app is public.
2. For the side panel now. 3. Not at all.

## Choice
- **The brand is In the Loop.** The pieces are **In the Loop for Chrome** (the side panel, `light/`), **In the Loop for Mac** (meetings) and **In the Loop for iPhone**. No piece has a name of its own. "Loupe" is gone from the code, the panel and the docs.
- **The command is `loop`**, the npm package is `intheloop` (`loop` and `loupe` are both taken there), and its state lives in `~/.intheloop`. `light/package.json` makes `light/` installable as it stands.
- **The side panel ships from its own public repository,** `joinintheloop/chrome`. This repo stays the source: `node light/tools/export.mjs <dir>` cuts the standalone copy (command, server, extension, README, licence, the server's test). Nothing is pushed by a script.
- **The Chrome Web Store zip** comes from `node light/tools/pack.mjs` (the manifest without its `key`); the listing's text and the reason for each permission are in `light/STORE.md`. The server trusts a second extension ID, `STORE_EXTENSION_ID`, empty until the store assigns one.
- **The site** gets `web/chrome.html`, linked from the home page as the way in for people who build with Claude Code, and a section of the privacy page.
- **Launch order:** the side panel first, where Claude Code users are (Show HN, r/ClaudeAI, X); the Mac app two to three weeks later with Product Hunt for the whole family. The plan is in the private repo, `launch/plan.md`.

## Why
- A piece that needs two minutes to try is the honest front door for a product whose main piece needs a Mac, a plan and a microphone.
- "For Chrome, for Mac, for iPhone" is how people already read a family of software, and it keeps one name to hold on every site.
- A small repository can be read in ten minutes, which is what its audience does before installing an extension with access to every page.
- The category is crowded, so the side panel is not where the one Product Hunt day should go.

## What this costs
- Two public repositories to keep in step by hand (an export, not a subtree) until that hurts.
- The owner's own `loop` command pointed at `light/bin/loupe`; it now points at `light/bin/loop`, and sessions started before the change need restarting once.
- Site links to `joinintheloop/chrome` are dead until the organisation and the repository exist. The site is still `noindex`.

Revisit if the store review refuses `<all_urls>` (fall back to `activeTab` and per-site permission), if channels leave preview, or if keeping two repositories in step by hand goes wrong once.
