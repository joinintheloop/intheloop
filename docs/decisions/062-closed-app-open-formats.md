# 062: A closed app with open formats

- **Status:** accepted; amended 2026-11-01: open source is the plan, chosen at launch; amended 2026-11-02: private for now (see the end)
- **Date:** 2026-10-31

## Context
SPEC.md planned an open source (MIT) app, and LICENSE and README said MIT. The repo has stayed private, so none of it has been published. On 2026-10-31 the owner said: "I'm thinking maybe not a fully open source tool. Crowd is less tech Eng first and more wider audience of using ai." The people this is for choose on ease, polish and trust, not licenses. What's hard to copy is the harness: the meeting prompts, the evals, the presenter and the moodboard-to-build loop.

## Options
1. **Fully open (MIT).** Trust and developer reach, but it reads as a developer tool, it's the easiest to clone or host, and the only things left to charge for are cloud extras.
2. **Open core.** An open desktop app, with Connect, the iPhone app and teams closed and paid. Only fits if the business is all cloud.
3. **Source-available** (e.g. the Functional Source License, which turns into Apache after 2 years). Anyone can read and run it, but nobody can compete commercially. Keeps a trust story; clones can still learn from it.
4. **A closed app with open formats.** The app is proprietary. The person's work stays in plain files they own (loops, plans, charters, moodboards, notes, the work in `site/`), and the loop templates' format is documented. Trust comes from that, plus a published security page on the guards.

## Choice
Option 4. LICENSE is "all rights reserved", `package.json` says UNLICENSED, and the README says so plainly.

## Why
- **One way only:** we can open the code later (option 3 or 2) but never take it back, and nothing has been published yet.
- **It fits the audience:** people get the trust that matters to them (their work is plain files on their Mac and they can leave anytime) without a developer-first signal.
- **It protects the work:** the harness, prompts and evals stay ours, and the desktop app can be priced or given a trial.
- **Revisit** if trust becomes a sales objection (go to option 3), or if the business moves to a cloud-first model (option 2).

## Consequences
- **Subscription login (ADR-002).** ADR-002 leaned on the user "running their own tools", with an open source agent as precedent. A closed, possibly paid app offering `inherit-local-cli` is closer to what the Agent SDK docs say needs Anthropic's approval. Ask Anthropic before the public app defaults to it. The compliant default is an API key.
- **Pricing.** Last night's strategy assumed an open desktop app with paid extras. Pricing can now include the app itself.
- **Bundled components.** Kokoro, Whisper and others are permissively licensed, so closing the app needs no changes to them; THIRD_PARTY_NOTICES.md stays.
- **SPEC.md** is the historical v1 spec, left as written; this ADR records where the plan diverges from it.

## Amended (2026-11-01): open at launch
The owner, after weighing the closed app: "i think i will be open source, but keep option for future". Asked which version he meant, he chose **open at launch**.
- **The plan is open source.** Until the repo goes public, LICENSE stays "all rights reserved" and `package.json` stays UNLICENSED. Nothing has been published, so every option stays open, and that is the "keep option for future" part.
- **The license is picked when we publish,** not now. The candidates are MIT (the original plan in SPEC.md), source-available such as FSL (option 3) or open core (option 2). MIT can't be taken back once code is out. Because the owner is the only author, future versions can still be relicensed. Once outside contributions start, a contributor agreement keeps that true.
- **Subscription login:** if the app opens up, ADR-002's footing comes back (people running their own tools, as with OpenClaw), and the worry above gets smaller. The Agent SDK docs still say "unless previously approved", so asking Anthropic before the public app *defaults* to the person's Claude login is still right, open or closed. The API key stays the default until then.
- **Pricing:** the app itself is no longer assumed to be the thing you pay for. Paid extras (Connect, the iPhone app, teams) stay possible under any of the licenses.
- **README** says the code is all rights reserved for now and open source is planned at launch.

## Amendment, 2026-11-02: private for now
The owner asked to keep the repository private, then, asked whether that meant for now or for good, said "private for now". The repository stays private and the going-public checklist (`docs/PUBLIC-RELEASE.md`) is paused. The options above stay as written, so open source can be picked again later without redoing this ADR; nothing here changes the license file or the open formats.

## Amendment, 2026-11-11: launching open source
The owner set the goal of launching open source. The checklist is active again and rewritten for today (`docs/PUBLIC-RELEASE.md`).
- **The license is still not picked.** `LICENSE` and `package.json` stay as they are until he chooses; the site says "free and open source" and names no license.
- **The site moved into this repo** (`web/`), deployed by `web/deploy.sh`. The 2026-10-29 plan kept it in the private companion repo so drafts and large files stayed out of public history; with the app open, the site is part of what a contributor can fix, and the one large file, the promo video, is copied in at deploy time instead of committed. The private repo keeps the launch plan, the video's source and the campaign drafts; its generated site and its six-hourly deploy are retired.
- **Subscription login:** unchanged from the 2026-11-01 amendment. Researched again on 2026-11-11: Anthropic's legal page lets an end user sign in to the unmodified Claude Code with their own plan, and forbids third parties from offering Claude login or routing plan credentials. The app does the first and never the second, but "unless previously approved" still stands, so asking is on the checklist.

## Amendment, 2026-11-11 (later): MIT, a showcase project, and "AI" over "Claude"
The owner: "don't ask, offer it as open source tool or download -- to make it consumer easy", that the goal is a showcase of end-to-end work with AI rather than a business, "change it to 'AI' over Claude, but also explain how Claude / ChatGPT subscription can be used", "interface for the rest of us".
- **License: MIT.** With the goal a showcase and not a business, the reasons for source-available or open core (stopping resale, keeping paid extras) no longer apply, and MIT is the one nobody argues with on launch day. `LICENSE` and `package.json` changed while the repo is still private.
- **Anthropic is not asked first.** The app is offered as an open source tool people run with their own, unmodified Claude Code and their own plan. The policy risk in the earlier amendments stays and is accepted; the API-key path is the fallback.
- **The site leads with "AI".** Headline "Work with AI in meetings, not chat", over the line "An AI interface for the rest of us". Claude is named where it has to be: which plan works, setup, privacy. A "Use the AI you already pay for" section says a Claude plan works today, a ChatGPT plan doesn't yet (B34), and a key or a local model can host meetings.
- **Success is measured differently.** Not downloads: whether a stranger can see, in a few minutes, an end-to-end product with polish and a sound grasp of AI. `web/built.html` is the page for that.
