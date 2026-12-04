# Public readiness audit

What was checked before this repository goes public, what changed, and what is left for the owner. Done on 2026-12-03 against `main` at `68c1416`. The passages are named by file and line only; the quotes are in the private companion repo (`launch/public-readiness-detail.md`), so this page doesn't repeat what it removes.

## How it was checked
- **Read as a stranger:** `README.md`, `SPEC.md`, `CLAUDE.md`, `docs/` (the devlog, every ADR, the brain, the phone and design plans, the preview report), `BACKLOG.md`, and `evals/`, `fixtures/`, `examples/`, `scripts/`, `.claude/`, `templates/` and code comments by search.
- **Searched** the tree and the whole history for personal details, other private projects, machine paths, emails and key shapes.
- **Scanned for secrets** with gitleaks 8.30.1 over the tree and over a mirror clone of GitHub (all 151 branches and 155 pull request refs, 783 commits), plus a regex pass over every line ever added.
- **Read GitHub's own text** through the API: all 211 issues and pull requests, 106 comments and 102 reviews. These become public with the repo too.

## What goes public and what doesn't
Decided per folder (ADR-120).

| Folder | Public? | Why |
|---|---|---|
| `src/`, `mac/`, `ios/`, `light/`, `web/`, `firebase/` | Public | The app, the iPhone app, In the Loop for Chrome, the site and the Connect rules |
| `prompts/`, `templates/` | Public | What the agents are told, the loops, the built-in craft guides |
| `evals/` (cases, history, host-bench, host-lab scenarios) | Public | Every case and recorded run is synthetic (a bakery, a farm stand, made-up people) |
| `test/`, `fixtures/`, `examples/`, `scripts/` | Public | Tests, a recorded transcript, two starting points, the dev scripts |
| `brand/` | Public | The identity's sources and exports |
| `docs/decisions/`, `docs/ARCHITECTURE.md`, `docs/DEVLOG.md`, `docs/ROADMAP.md`, `SPEC.md`, `docs/ORIGIN.md` | Public | Why it works the way it does; a few lines reworded (below) |
| `docs/brain/` (philosophy, UI principles, research, field claims) | Public | The thinking behind it; the field claims quote others in short, attributed excerpts |
| `docs/brain/owner-notes.md` | **Moved private** | A personal log of the owner's quoted direction. A pointer stays; the ADRs carry the decisions |
| `docs/phone/`, `docs/design/`, `docs/PREVIEW-*.md` | Public | Plans and a merge report; engineering history |
| launch plan, video sources, host-lab runs, private brain | Private already | In `intheloop-private` |

## Passages found in the tree: 29

**Changed (17, plus one in the review after it):**

| File:line (before) | Kind | Action |
|---|---|---|
| `SPEC.md:12` | personal (why the project exists, for the owner) | Reworded |
| `docs/DEVLOG.md:346` | other private projects named | Reworded |
| `docs/DEVLOG.md:975`, `:996` | a private person's name | Reworded |
| `docs/DEVLOG.md:1018` | personal framing | Reworded |
| `docs/decisions/023-*.md:7`, `:15` | other private projects named | Reworded |
| `docs/decisions/062-*.md:39`, `:42` | quotes in capitals that read badly out of context | Paraphrased |
| `docs/decisions/062-*.md:47-49` | personal framing | Reworded |
| `docs/decisions/108-*.md:27` | a private repository named | Reworded |
| `docs/decisions/111-*.md:8, 10, 20, 22` | a private person's name | Reworded |
| `docs/PUBLIC-RELEASE.md:8`, `:14` | personal framing | Reworded (line 14 in a follow-up, found by the final re-scan) |
| `docs/brain/field/README.md:3` | link to a private repository (dead for strangers) | Link removed |
| `scripts/host-bench.ts:443` | owner named in a comment | Reworded |
| `test/phone-hub.test.ts:269-270` | the owner's account name in a path | Changed to `/Users/sam` |
| `scripts/ui-shots.ts:4774` | a made-up key shaped like a real one (scanners flag it) | Now plainly fake |
| `docs/design/host-and-worker.md:21`, `:286` | another private project named (found by the independent review) | Reworded |

**Moved (1 file):** `docs/brain/owner-notes.md`, which held at least seven flagged passages (a home city, the company behind the signing certificate, a private business idea, the personal framing, two quotes in capitals, a private person's name). Copied to `intheloop-private` first (its PR #12), then replaced here by a pointer.

**Kept, with the reason (11):**

| Where | Why it stays |
|---|---|
| `CLAUDE.md:3`, and three links in `README.md` | The site's address, whose account part is the owner's full name. It is the only address until the domain exists (owner's call, below); the flip PR moves every link to the domain |
| `CLAUDE.md:25`, `BACKLOG.md:13`, `test/copy-check.test.ts` | Name the owner's private tooling; the copy test skips without it |
| `docs/phone/RELEASE.md:20, 29, 56, 193`, `docs/phone/fable-plan.md:157` | The company name on the signing certificate, which every signed build shows anyway (owner's call, below) |
| `LICENSE`, `light/LICENSE`, `examples/*/LICENSE` | The copyright line carries a first name (owner's call, below) |
| about 40 test and fixture files | First names in examples ("Jack's iPhone", a name to pronounce). The docs no longer say whose name it is, so in the tests it is just a name |
| `evals/history/2026-10-31T07-32-46-*.json:354` | A recorded path with the owner's first name as the account |
| `docs/decisions/100-*.md:33` | A time zone |
| `docs/decisions/079-*.md:7` | A real meeting's loop id; harmless |
| `docs/decisions/013-*.md:56`, `070-*.md:7` | The owner's webcam and phone models, behind audio bugs |
| `docs/brain/research/2026-10-31-onboarding-from-claude-history.md` | Counts from the owner's own Mac, no content |
| `docs/decisions/115-*.md:38`, `docs/DEVLOG.md:1050, 1058` | The launch order, a recorded decision |

## Secrets
- **Tree:** gitleaks reports 45 matches. All are test vectors (crypto fixtures, fake keys in redaction tests, two test private keys), the extension's public `key` in `light/extension/manifest.json`, and the Firebase client keys in `src/phone/firebase.ts` and `ios/Resources/GoogleService-Info.plist`, which are public by design. Restricting those keys to the app's bundle ids is on the flip list.
- **History:** 91 matches, 23 distinct values, and every one of them is also in the current tree. Nothing secret exists only in history.

## History and GitHub's own text
Nothing secret is only in history, but some personal things are:
- **One commit's author email** (an address at another of the owner's domains) on a branch commit of pull request #164. Deleting the branch doesn't remove it: GitHub keeps `refs/pull/164/*`, which go public with the repo.
- **The owner's full name** as the author name on 40 commits on `main` and 58 on other branches, and in one `Co-authored-by` line on `main`. The GitHub profile itself shows no name. (44 commit messages on `main` and 614 commits on other refs also carry a placeholder test identity, `trial <t@t>`: not personal, just untidy.)
- **Every line reworded above** stays in old commits, and the rewording PR's diff shows the old words beside the new.
- **Issue and pull request text:** a few bodies use the personal framing (#142, #186), list screenshots under the owner's home folder (#66) or name private repos' issues (#136, #163, #210, #211). Editing them keeps the old text in GitHub's edit history until an admin deletes it in the web UI.

So the history needs a decision before the flip, not a rewrite now. `docs/FLIP.md` has both paths: transfer as is (with a GitHub Support request for #164's refs, and the edit history cleaned by hand), or a fresh-history export into the new organisation.

## Found along the way
- **The meeting's background worker** didn't get the project's `.env`, `.git` and `.inloop` deny rules that the builder has, so a search rooted at the loop could match inside `.env` (#216). Fixed: it gets the same `denyRules`, and `test/host-worker.test.ts` checks them.
- **The privacy page** doesn't say that the worker can search and read the web (on by default) (#215). The README does.
- **`THIRD_PARTY_NOTICES.md`** was missing the packages bundled into the app's own code, including the Apache-2.0 Firebase SDK; they are listed now, and shipping their full licence texts is #214.

## The owner's calls
1. **History:** transfer as is, or a fresh-history export (`docs/FLIP.md`, step 0).
2. **Which name publishes it:** the copyright line, the author name in commits, the company on the certificate and the build page (already open in `docs/PUBLIC-RELEASE.md`).
3. **The domain,** which also retires the site address that carries the account name.
4. **The name and logo under MIT:** today the identity in `brand/` is covered by the same licence as the code. Many projects add a line that the name and logo are not licensed for others' products.
