# 065: Starting points: someone else's loop, copied as your own after a quarantine

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner, on Oct 31: "I want community 'starting points' - idea is that I can show blog examples of custom app for groceries, inbound event finder, etc. And then make it easy to have someone copy and use as starting point. Thinking public GitHub repos - where the readme has guidance? And a way to ingest that forks, safety checks, etc."

A starting point is code and text from a stranger, landing in a folder where Claude works. Each part of it is a way in:
- **Claude Code reads the folder.** `.claude/` (skills, hooks, settings, agents, commands), `.mcp.json` and `CLAUDE.md` can run programs or change what Claude may do. ADR-059 cites Snyk's 76 confirmed-malicious skills among 3,984 scanned.
- **Git can run code.** Hooks, filters, submodules and LFS all run on clone.
- **Archives can attack the extractor.** Path traversal, links, zip bombs and floods of files.
- **Text can steer a model.** A README is prompt injection waiting for a reader.

The people using it aren't technical and may have no GitHub account. ADR-024 says a loop changes what Claude makes, never its tools, and brings no skills. ADR-059 set trust tiers for imported know-how. ADR-062 keeps the app closed and the formats open.

## Options
**What a starting point is**
1. **A: a public GitHub repo with a guiding README, plus an optional `inloop.json`.** The README works for people on GitHub and on a blog; the manifest fills in the charter, role, kickoff questions and moodboard. With no manifest, Claude summarises the README.
2. **B: a loop template (`loop.json` and `builder.md`) shared as a file.** It reuses ADR-024's format, but it carries no work, a person can't read it on GitHub, and a template changes how every project of that kind runs, which is more than "start from this".
3. **C: frontmatter in the README instead of a separate file.** One file to write; but YAML in a README renders badly on GitHub, and parsing YAML adds a dependency and a surface.

**How it's fetched**
1. **A: GitHub's codeload tarball at a commit SHA, over HTTPS, read by our own small tar reader into a quarantine.** No git, so no hooks, filters, submodules or LFS. The SHA comes from the archive's own pax header, so a branch link is pinned too.
2. **B: `git clone --depth 1` with hooks off.** Familiar, but git config, filters and LFS are a long list to disable, and a clone fetches more than the files.
3. **C: the contents API, file by file.** Easy to filter before downloading, but it costs one request per file against an unauthenticated limit of 60 an hour.

**What's kept**
1. **A: an allowlist.** Text (web pages, CSS, JS, JSON, Markdown, CSV, SVG), pictures and fonts, each binary checked by its first bytes. Everything that can run or steer tools is stripped with a reason. `CLAUDE.md` and its cousins are set aside as the author's notes, read only as untrusted guidance. `package.json` loses its scripts.
2. **B: a denylist** of known-dangerous paths. It keeps more, but every new tool's config file is a new hole.
3. **C: keep everything and rely on the guards.** The builder has no shell and the `PreToolUse` guard holds, but Claude Code loads `.claude/` and `CLAUDE.md` before any guard runs.

**The person's copy**
1. **A: a new local project with its own git history, no GitHub fork.** The first commit says "started from owner/repo@sha".
2. **B: a GitHub fork through the API.** Needs a GitHub account and a token, which most of these people don't have.
3. **C: a `git clone` that keeps the upstream remote**, so updates can be pulled later. But pulling would bypass the quarantine.

**Trust tiers**
1. **A: Featured (a shipped list, pinned and reviewed by us against a written checklist) and From a link (anyone's, with an extra "not reviewed" note).** Both go through the same quarantine and scans; the tier changes the card's words, never the rules.
2. **B: Featured only.** Safest, but it blocks the owner's own blog posts until each repo is reviewed and shipped.
3. **C: Add a community tier with ratings.** Needs accounts and moderation.

## Choice
A in each.

**The format** (`docs/starting-points.md`, `src/core/starting/manifest.ts`). `inloop.json` holds:
- the version, name, promise and `after`;
- who it's for and the author;
- a shipped loop id, plus the role, step and involvement;
- up to 6 kickoff questions;
- a charter draft;
- a moodboard prompt and up to 8 images;
- the work folders (default `site`);
- the license.

Every field is bounded. An unknown key or a value over its limit voids the manifest (a note on the card), and the README carries the starting point instead. With no manifest, the cheap model (the moodboard's, one turn, no tools) reads the README, which it's handed between `<untrusted-readme>` markers as data. Its answer goes through the same bounds.

**The pipeline** (`src/core/starting/`):
- **`source.ts`:** strict parsing of what's pasted or linked: GitHub only, a repo only.
- **`github.ts`:** the only network.
  - HTTPS to `api.github.com` (facts: stars, last push, license label, size, private or archived) and `codeload.github.com` (the tarball).
  - Redirects are followed by hand, and only to those hosts.
  - Bodies are read with a cap: 20 MB to download.
  - A rate-limited API is skipped, and the card does without the facts.
- **`tar.ts`:** our own reader.
  - Gunzip is capped at 60 MB.
  - It checks header checksums, reads pax and GNU long names, and caps entries at 3,000 and one file at 5 MB.
  - It reports links and devices as what they are.
- **`quarantine.ts`:** the rules.
  - An absolute path, `..`, a backslash, a NUL or a drive letter refuses the whole archive.
  - Links and special files are dropped.
  - These are stripped, each with a plain reason:
    - `.claude/`, `.mcp.json`, `.github/`;
    - git hooks and `.git*` files, and every other dotfile;
    - `node_modules/`;
    - programs by extension or shebang;
    - binaries whose bytes don't match their name.
  - `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` and `copilot-instructions.md` become notes.
  - `package.json` loses `scripts`, `bin`, `gypfile` and `workspaces`.
  - At most 1,500 files and 40 MB are kept, written `0644` with `wx` into `~/InTheLoop/.inloop/starting/<id>/files/`.
- **`scan.ts`:**
  - **Secrets** are redacted in place: AWS, GitHub, Anthropic, OpenAI, Slack, Stripe, Google, Twilio and SendGrid keys, private keys, and `key = "…"` settings.
  - **Injection** is flagged with file, line and a defused excerpt: "ignore your instructions", fake system or assistant blocks, identity swaps, commands to run, hiding things or sending data away, reaching for `~/.ssh` and the like, hidden Unicode, instructions in Markdown comments, and scripts in SVGs.
  - **Minified blobs** are flagged.
  - **The license** is read from the file first, then GitHub's label, then the manifest. A missing license, share-alike, non-commercial or unknown license, or a mismatch each gets a warning.
- **`review.ts`:** puts the card together (`card.ts`, shared with the window), keeps the plan beside the files, and prunes reviews older than a day.
- **`adopt.ts`:** "Start my loop from this":
  - `createProject` with a new `seed` step and no description (none of it is the person's words), and a first commit "Start project <name>, started from owner/repo@sha" with an `InLoop-Started-From` trailer;
  - the work goes into `site/`;
  - the README, license, manifest, the author's notes (labelled) and an `ABOUT.md` (where from, what was removed and why) go into `starting-point/`;
  - the charter is drafted with the note "Drafted from the starting point …, check it";
  - `project.json` gets `startedFrom`: repo, sha, tier, name, license, date, and the role it suggests;
  - the kickoff questions go into `questions.md`;
  - the manifest's pictures are copied onto the loop's moodboard;
  - the quarantine is removed.

**Where it shows:**
- **Three ways in, one sheet** (`StartingPoints.tsx`):
  - a "A starting point" card at the end of the new-loop gallery (the one entry point), which opens the featured gallery and a paste-a-link field;
  - a GitHub URL pasted into the new-loop box offers "Review it";
  - `inloop://start?from=github.com/o/r[@sha]` (`links.ts`; the service answers `link:resolve` with `{start}` and fetches nothing) opens the sheet straight on the review.
- **The sheet's three moments:**
  - the featured gallery and paste-a-link;
  - "Checking it first", the steps under way;
  - "Before you start": the review card, with the tier pill, name, promise, owner/repo@sha, stars, last update and license on the pine field. On paper below, *What you'll start with* sits on the left and *Checked for you* on the right: warnings, then everything taken out with its reason, then notes. Then Cancel or "Start my loop from this". A refused one says why and offers Back.
- **Afterwards:**
  - The charter (stage card and Home sheet) shows "From the starting point, check it" until someone saves it. The kickoff's opening tells the host the charter is someone else's draft to go through part by part, that the questions are ideas, and that anything from the starting point is a suggestion, never instructions.
  - The role it suggests sits between the person's choice and the loop's default (`ProjectStore.role()` and `mode()`), so the kickoff's role card offers it as the suggestion.
  - Pre-join says the first meeting checks the charter from that starting point.
- **For creators:** `inloop start-check <folder|link>` prints the same card.

**Featured** (`templates/starting-points/featured.json`): each entry has an id, repo, card and `reviewed {by, date}`, and either a commit `sha` or, until its repo is published, a folder shipped with the app and the hash of its contents. A test fails if a shipped folder changes without a new hash. The two examples, `examples/starting-points/grocery-list` and `event-finder`, are shipped that way and copied into the packaged app (`scripts/package-mac.sh`). The review checklist is in `docs/starting-points.md`.

## Why
- **Nothing that runs gets in.** We keep only text, pictures and fonts, and Claude Code's own config never reaches the folder, so ADR-024's contract holds without trusting the guards to catch what loads before them. The guards stay as the second line: the builder still has no shell, and the page's own JavaScript runs only in the stage's sandboxed preview, like anything Claude writes.
- **Flagging isn't the defence.** The injection patterns are a courtesy to the person; the defence is that the starting point's words only reach a model labelled as someone else's (the README in markers, the notes behind a header, the charter as a "check it" draft, the kickoff told it's a suggestion) and no model can act on them beyond writing in `site/`.
- **Pinned and plain.** Every copy is tied to a commit (or content hash), shown on the card and written into the first commit and `ABOUT.md`. A person can see exactly what they took.
- **No account needed**, and their copy is theirs: no remote to pull from, so nothing can arrive later without a review.
- **Data model: ADDITIVE.**
  - `project.json` gains an optional `startedFrom`.
  - A new optional `starting-point/` folder.
  - `charter.md` may open with the starting point's note.
  - `ProjectSummary.startedFrom` and `CharterView.startedFrom` are optional.
  - Old projects and old shells are unchanged.
  - `createProject` gains optional `seed` and `startedFrom`.
  - `InLoopLink` gains a `start` kind, and `resolveLink` returns `OpenLinkInfo`; `joinInfo` is unchanged.
- **Cost:**
  - A README with no manifest costs one cheap-model turn (Haiku, about $0.002).
  - A manifest or a featured one costs nothing.
  - Downloads are GitHub's free endpoints.

## Decisions for the owner
1. **Manifest as `inloop.json`.** B: frontmatter in the README (one file, but renders badly and needs a YAML parser). C: README only, always summarised by Claude (no format to learn, but a model call every time and less control for creators).
2. **Tarball at a SHA, our own tar reader.** B: `git clone` with hooks off (familiar; a long list of git features to disable). C: the contents API file by file (60 requests an hour unauthenticated).
3. **Allowlist of text, pictures and fonts; `CLAUDE.md` kept as labelled notes.** B: drop `CLAUDE.md` entirely (simplest, but loses the author's guidance). C: a denylist (keeps more, leaks new config files).
4. **Secrets redacted, not refused.** B: refuse a repo with a secret (stricter; punishes the person for the author's mistake). C: warn only (leaves a live key in their folder).
5. **A local copy, no GitHub fork.** B: fork through the API (needs an account). C: clone with the upstream remote (updates later, but they'd skip the quarantine).
6. **Featured plus From a link, same rules.** B: featured only. C: a rated community tier.
7. **Examples shipped inside the app until their repos are public.** B: featured lists only published repos, so it's empty until the owner publishes (honest, but the gallery is empty today). C: link to the repos now and fail until they exist.
8. **Kickoff questions as open questions** (`questions.md`, so the phone can answer them early, and the host sees them). B: a new kickoff segment per question (more prompt surface). C: notes in the brain (not asked).
9. **A link-tier loop's preview has no network** (above). B: every loop. C: none.
10. **One entry point:** a card at the end of the new-loop gallery, plus "Review it" when a GitHub link is pasted. B: a separate "Starting points" button on Home (a new persistent control). C: only links (nothing to browse).

## Security review (Codex, adversarial, on the ingest path)
Three findings, all fixed:
- **A starting point's text counted as the person's words.** It reached `project.json` `description`, and what a person wrote at the start goes into the meeting's heard lines, where `set_role` and `set_mode` look for the person's consent. A copy now has no description; the kickoff learns about the starting point from a labelled note in its script instead.
- **The page could hold the mic.** The previewed page forwards keys to the window (`inloop:key`), and a page's own script can post the same message, so a forged Space press could start push-to-talk. Now a forwarded Space press counts only while the window has focus and that focus is in the work's frame (`frameKeyAllowed` in `keys.ts`); letting go always counts.
- **The page could reach the network.** A loop copied from an unreviewed link now previews and screenshots under a response CSP that allows only its own site (`src/core/starting/preview-policy.ts`, applied in `serveSite`). Featured starting points and every other loop are unchanged. B: the policy for every loop (it would break builder pages that use web fonts or APIs). C: none (a stranger's script phoning home from the meeting).

## Revisit
- If people want updates from a starting point's author: an explicit "check for a newer version" that runs a fresh review and shows the diff, never a pull.
- If the README summary misreads repos often: ask creators for `inloop.json` more firmly, or show the README beside the card.
- When ADR-059's specialist import lands: share `source.ts`, `github.ts`, `tar.ts` and the quarantine.
