# Going public: the launch checklist

> **Active again, 2026-11-11:** the owner's goal is to launch open source (ADR-062, amended). This is what has to be true before the repository goes public and the site is announced. The marketing plan (channels, order, posts) is in the private companion repo, `intheloop-private/launch/plan.md`.

Checked on 2026-11-11; re-check anything dated if more than a few weeks pass.

## Needs the owner
- [ ] **The license.** MIT, source-available (FSL) or open core (ADR-062). `LICENSE` is still "all rights reserved" and `package.json` UNLICENSED; change both, the README's last paragraph and the site's "Free and open source" card in one PR once it's picked. MIT can't be taken back once code is out.
- [ ] **Ask Anthropic about the Claude login.** The app drives the person's own, unmodified Claude Code install and never touches their sign-in, which their legal page allows for end users. But the Agent SDK docs say third-party products may not "offer claude.ai login or rate limits" unless approved, and the policy changed four times in 2026. Email them before the public app defaults to the plan login (ADR-062); until an answer, the site says a Claude plan *or an API key*.
- [ ] **The headline names Claude.** "Work with Claude in meetings, not chat." Anthropic's trademark guidelines allow plain-text statements that a product works with Claude, not uses that imply endorsement. No "Claude" in the app name, the domain or any logo. The fallback headline is "Work with AI the way you work with people."
- [ ] **A domain.** `joinintheloop.com` was unregistered on 2026-11-11 (so were `.app`, `.ai`, `.co`, `.dev`). Register it at Cloudflare, add it to the `intheloop-site` Worker as a custom domain, and set up Email Routing for a contact address. Until then the site is on a `workers.dev` address that carries the account name.
- [ ] **Where the repo lives.** `jackinthesandbox/intheloop`, or a new organisation. Every site link and the app's starting points use the first. Decide before the flip; moving after breaks links in other people's posts.
- [ ] **Who publishes it.** The Developer ID company name is in every signed build. The privacy page says "we"; it should name the person or company.

## Done
- [x] **No secrets in history.** Re-scanned on 2026-11-11 (all of `main`, every key shape): only test fixtures and the Firebase client keys, which are public by design. Restrict those keys to the app's bundle ids in the Google Cloud console before the flip.
- [x] **No personal emails on `main` or any pushed branch** (2026-11-11). Local-only branches in some checkouts do carry them: never push those.
- [x] **Private notes stay private.** `docs/brain/private/` is gitignored and has never been committed.
- [x] **Third-party licences.** No GPL or LGPL in the packaged app (ADR-020); every packaged build runs `scripts/license-check.mjs`; `THIRD_PARTY_NOTICES.md` lists what ships.
- [x] **Notarized build.** `scripts/package-mac.sh arm64 --notarize inloop`; last built Nov 10 (`dist-mac/build-86`). Rebuild from `main` on launch day.
- [x] **No Claude Code in the DMG** (ADR-021).
- [x] **`SECURITY.md`.**
- [x] **The site** (`web/`): home with the 52-second video, questions, setup guide, privacy page, starting points, share image. `web/deploy.sh` deploys it. It is `noindex` until launch.

## Before the flip
- [ ] **Read the docs as a stranger.** `docs/DEVLOG.md`, `docs/brain/owner-notes.md` and `BACKLOG.md` quote the owner and his meetings. Decide what moves to the private repo.
- [ ] **Delete merged remote branches** (about 138) so the public repo shows only `main`.
- [ ] **README for strangers:** the video or a GIF at the top, the download link, what it needs, then how to build.
- [ ] **CONTRIBUTING.md and issue templates,** and GitHub Discussions on (Show your loop, Ideas, Help).
- [ ] **A release:** the notarized arm64 DMG as GitHub release `v0.1.0`. The site's Download button points at `releases/latest`.
- [ ] **A way to learn about a newer build** (BACKLOG B10): "Check for a newer version" in About, reading the latest release.
- [ ] **Five to ten people through a first meeting,** on their own Macs, before anything is posted.

## The flip
1. `gh repo edit jackinthesandbox/intheloop --visibility public --accept-visibility-change-consequences`, only when the owner says so.
2. Turn on private vulnerability reporting, add topics (`claude`, `agents`, `macos`, `voice`).
3. On the site: remove the `noindex` meta from each page in `web/`, set `robots.txt` to allow, run `web/deploy.sh`.
4. The starting-point repos (`inloop-grocery-list`, `inloop-event-finder`) go public the same day.

## Later
- The iPhone app through TestFlight, then App Store review (needs the privacy page's URL and privacy labels).
- An Intel build, if anyone asks.
- Connect past about 30 active people needs Firebase's paid plan: that is a cost decision for the owner first.
