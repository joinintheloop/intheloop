# Going public: the launch checklist

> **Active again, 2026-11-11:** the owner's goal is to launch open source (ADR-062, amended). This is what has to be true before the repository goes public and the site is announced. The marketing plan (channels, order, posts) is in the private companion repo, `intheloop-private/launch/plan.md`.

Checked on 2026-11-11, and again on 2026-12-03 (the "Done" list and "Before the flip"); re-check anything dated if more than a few weeks pass. The flip itself, step by step, is [`docs/FLIP.md`](FLIP.md); what was read and changed is [`docs/public-readiness-audit.md`](public-readiness-audit.md).

## Needs the owner
- [x] **The license: MIT** (2026-11-11). The owner's goal is a showcase project offered as an open source tool and a download, so the simplest, most recognised licence fits. `LICENSE`, `package.json`, the README and the site say MIT. It binds nobody while the repo is private; once code is out it can't be taken back.
- [x] **Asking Anthropic about the Claude login: not doing it** (owner, 2026-11-11: "don't ask, offer it as open source tool or download"). The app drives the person's own, unmodified Claude Code install and never touches their sign-in, which Anthropic's legal page allows for end users. The risk that stays: their Agent SDK docs say third-party products may not "offer claude.ai login or rate limits" unless approved, and the policy changed four times in 2026. If it changes again, the API-key path already works.
- [x] **The headline says AI, not Claude** (owner, 2026-11-11): "Work with AI in meetings, not chat." Claude is named in plain text where it explains which plan works. No "Claude" in the app name, the domain or any logo.
- [ ] **A domain.** `joinintheloop.com` was unregistered on 2026-11-11 (so were `.app`, `.ai`, `.co`, `.dev`). Register it at Cloudflare, add it to the `intheloop-site` Worker as a custom domain, and set up Email Routing for a contact address. Until then the site is on a `workers.dev` address that carries the account name.
- [x] **Where the repo lives: a new organisation, `joinintheloop`** (owner, 2026-11-16, ADR-115), with `joinintheloop/chrome` for the side panel and `joinintheloop/intheloop` for the app. Still to do: the owner creates the organisation (free; the name was unregistered on GitHub on 2026-11-16) and transfers this repo into it before the flip. Every site link on the app's pages and the app's starting points still say `jackinthesandbox`: change them in the flip PR, not before, so nothing points at an account that doesn't exist yet.
- [ ] **In the Loop for Chrome goes first, on its own** (ADR-115). It needs, from the owner: the organisation above, an npm account to publish `intheloop`, and a Chrome Web Store developer account ($5, once) for the first upload. Its own checklist is in `intheloop-private/launch/plan.md`.
- [ ] **Who publishes it, and by name.** The Developer ID company name is in every signed build. The privacy page says "we", and `web/built.html` says "one person": the build page should carry the owner's name and a link to him. He hasn't said which name or link to use.

## Done
Re-checked 2026-12-03.
- [x] **No secrets in history.** gitleaks 8.30.1 over a mirror of every branch and pull request ref (783 commits) and over the tree, plus a regex pass over every added line: 23 distinct matches, all test fixtures, the extension's public key or the Firebase client keys (public by design), and every one is also in the current tree. One made-up key in `scripts/ui-shots.ts` now looks plainly fake. Restrict the Firebase keys before the flip (`docs/FLIP.md`, step 7).
- [x] **No personal emails on `main`.** Every commit on `main` has a no-reply author and committer. **Not true of every ref:** one commit on the `brain/2026-W49` branch, and so on pull request #164's refs, has an address at another of the owner's domains as its author. GitHub keeps pull request refs after a branch is deleted, so this needs a GitHub Support request or a fresh-history export (`docs/FLIP.md`, step 0).
- [x] **Private notes stay private.** `docs/brain/private/` is gitignored and has never been committed. The owner's notes moved to the private repo on 2026-12-03 (ADR-120).
- [x] **Third-party licences.** `scripts/license-check.mjs` over the packaged app's dependency set (rebuilt the way `package-mac.sh` builds it): 50 packages, 0 copyleft. Over the whole development `node_modules` it finds only `@img/sharp-libvips` (LGPL-3.0), which the packaged app replaces with a stub. The packages bundled into the service and the window (esbuild's list of inputs) have no GPL or LGPL either. `THIRD_PARTY_NOTICES.md` was missing those bundled packages (the Firebase SDK is Apache-2.0) and Anthropic's `frontend-design` skill; both are listed now.
- [x] **Notarized build.** `scripts/package-mac.sh arm64 --notarize inloop`; last built Nov 10 (`dist-mac/build-86`). Not rebuilt today. Rebuild from `main` on launch day.
- [x] **No Claude Code in the DMG** (ADR-021). `package-mac.sh` copies only the SDK's JavaScript package, not its platform package that holds the binary, and `test/claude-bin.test.ts` keeps it that way.
- [x] **`SECURITY.md`.** Reporting needs private vulnerability reporting turned on at the flip (`docs/FLIP.md`, step 9). It now also names the host, the background worker, the phone's connection and In the Loop for Chrome's server.
- [x] **Nothing publishes to npm by accident.** The root `package.json` is `"private": true`, MIT, named `intheloop`. It has no `repository` yet; the flip PR adds it with the new organisation's URL. `light/package.json` is meant to be published (by the owner, ADR-115) and is the only other one.
- [x] **The site** (`web/`): home with the 52-second video, questions, setup guide, which AI plans work, privacy page, how it was built, starting points, share image. `web/deploy.sh` deploys it. It is `noindex` until launch. Found on 2026-12-03: the privacy page doesn't say that the Claude that looks things up during a meeting can search and read the web (on by default, `meeting.workers.web`).

## Before the flip
- [x] **Read the docs as a stranger** (2026-12-03): `docs/public-readiness-audit.md`. A few lines reworded; the owner's notes moved to the private repo.
- [ ] **Pick how history goes public** (owner): transfer as is, or a fresh-history export (`docs/FLIP.md`, step 0).
- [ ] **Delete merged remote branches.** 54 of 151 are merged at their tip; the steps and the list are in `docs/FLIP.md`, step 3, after archiving every branch (step 2).
- [x] **README for strangers** (2026-12-03, #179): the video's picture at the top, the download path, what it needs, what it can touch, how it's built, then how to build.
- [x] **CONTRIBUTING.md, CODE_OF_CONDUCT.md, issue forms (Bug, Idea, Share a loop) and Discussion forms** (Show your loop, Ideas, Help) (2026-12-03). Discussions themselves are turned on at the flip (`docs/FLIP.md`, step 10).
- [ ] **A release:** the notarized arm64 DMG as GitHub release `v0.1.0`. The site's Download button points at `releases/latest`.
- [x] **A way to learn about a newer build** (B10): Settings › About In the Loop › Check for a newer version, which opens the latest release's page in the browser (#158).
- [ ] **Five to ten people through a first meeting,** on their own Macs, before anything is posted.

## The flip
Step by step, with who does what and the check after each: [`docs/FLIP.md`](FLIP.md). In short: archive and delete merged branches, the organisation and the transfer, the link move (#202), restricting the Firebase keys, then visibility, security reporting, topics, Discussions, the release, the site and the starting-point repos.

## Later
- The iPhone app through TestFlight, then App Store review (needs the privacy page's URL and privacy labels).
- An Intel build, if anyone asks.
- Connect past about 30 active people needs Firebase's paid plan: that is a cost decision for the owner first.
