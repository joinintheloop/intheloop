# Going public: checklist

What has to be true before the repository goes public and a DMG is offered. Checked on 2026-10-29; re-check anything marked with a date if more than a few weeks pass.

## Done
- [x] **No secrets in history.** All 99 commits on every branch were scanned for API keys, tokens and private keys (Anthropic, GitHub, AWS, Google, Slack, PEM, app-specific passwords). None found. (2026-10-29)
- [x] **Private notes stay private.** `docs/brain/private/` is gitignored and has never been committed. `scratch/`, `dist-mac/`, `.env*` are ignored too.
- [x] **No personal paths or addresses in tracked files.** Only the signing company name appears (in `owner-notes.md`), which is public in every signed build anyway.
- [x] **Licences.** The app is MIT. The voice no longer uses eSpeak (GPL) and the packaged app no longer ships libvips (LGPL) (ADR-020). Every packaged build runs `scripts/license-check.mjs`. What ships is listed in `THIRD_PARTY_NOTICES.md`.
- [x] **Notarized build.** `scripts/package-mac.sh arm64 --notarize inloop` builds, notarizes and staples the app and DMG. Gatekeeper accepts it ("Notarized Developer ID"), and the packaged app passes the 13-step smoke test with the natural voice. (2026-10-29)
- [x] **No Claude Code in the DMG.** The app runs the person's own install (ADR-021), so nothing of Anthropic's is redistributed except the Agent SDK's JavaScript library. (2026-10-29)
- [x] **No personal emails in history.** Every commit's author is a GitHub noreply address. The repository was recreated from the rewritten history, because GitHub keeps old pull requests' original commits; the old one is archived privately as `intheloop-archive`. This checkout commits as the noreply address (repo-level git config). (2026-10-29)
- [x] **`SECURITY.md`** says how to report a vulnerability privately.

## Before flipping the switch
- [ ] **README:** add the demo GIF (Milestone 6) and the DMG download link once a release exists.
- [ ] **GitHub settings, after it's public:** turn on private vulnerability reporting (Settings → Code security), add topics (`claude`, `agents`, `macos`, `voice`), and create the first release with the notarized DMGs for arm64 and Intel.
- [ ] **Intel DMG:** build and notarize `scripts/package-mac.sh x64 --notarize inloop` (slow under Rosetta; ~1 GB free needed).

## Launch plan (after the flip)
Two audiences, in order. First, Claude Code power users and builders on X and Hacker News, who come for the harness (a model plans the meeting, the trace, crutches, ADRs, Codex reviews); the repository is the distribution channel for them. Second, the people the philosophy describes, who aren't engineers; they arrive later through loops and the public site (`docs/ROADMAP.md`).
1. **Before the flip:** the items above, plus a one-page landing site, and two posts drafted: "Why a meeting instead of a chat" (`docs/brain/philosophy.md` is most of it) and "The harness" (ADR-016 and the trace).
2. **Soft launch:** flip quietly, get five to ten people through a first meeting, fix what breaks. The biggest risk is the first run: six install steps with brew, curl and Xcode will lose most people. Either `doctor --install` covers whisper and the model, or the public launch waits for the app's onboarding.
3. **Launch day:** Show HN and an X thread led by the meeting GIF, plus the Agent SDK community channels. Product Hunt a week later as a second wave.
4. **After:** one loop a week as content; the devlog is already public, so building in public costs nothing extra.
Branding: lean on "loop" as the unit (start a loop, your loops, community loops). Primary line stays "Work with Claude in scheduled meetings instead of chat"; the rhythm line is "Meet. Claude works. Meet again." Visual language is decided: a calm calendar, flat UI, soft clay characters, the clay orb; no glowing-AI look. Still to check: handle and domain availability for "intheloop" against the shorter "inloop".

## Flip
`gh repo edit jackinthesandbox/intheloop --visibility public --accept-visibility-change-consequences`, only when the owner says so.
