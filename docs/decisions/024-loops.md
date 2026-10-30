# 024: Loops: starting points as folders anyone can write

- **Status:** accepted
- **Date:** 2026-10-29

## Context
ADR-017 added starters ("kinds"): five JSON files shipped inside the app, each with meeting defaults, the first meeting's questions and a paragraph telling the builder what to make. The owner wants to open these to the community, and noticed that a starter is "more than just a meeting": it is a follow-up activity that fits the format, plus guidance to Claude on how to run it. Three things were missing:
- a place for guidance on how the *later* meetings of that kind should go (a coaching check-in opens differently from a website review);
- a way for a person to write their own without a pull request;
- a stated contract for what a loop written by a stranger may change.

The loader read only `templates/kinds/*.json`, and the builder's skills were a fixed allowlist of three, so a starter could not bring a skill of its own.

## Options
1. **Keep single JSON files, add fields.** Smallest change, but a loop's prose (what to build, how to run meetings) is awkward to write and review inside a JSON string, and there is nowhere to put a skill or an example.
2. **A folder per loop,** with the manifest in JSON and the prose in Markdown; loaded from the package and from a personal folder; community loops arrive as pull requests into the same folder.
3. **A hosted registry with install links.** Most discoverable, but there is nothing to fill it with yet, and a registry with five entries looks dead.

## Choice
Option 2, with the name **loop** (the product is In the Loop; a loop is one way of working with it).
- **Shape:** `templates/loops/<id>/` holds `loop.json` (id, label, blurb, optional `author` and `tags`, meeting defaults, the first meeting's opening and questions), `builder.md` (what Claude makes between meetings and what it never does), and optionally `host.md` (how to run the meetings after the first) and `example/` (a sample project folder with `plan.md` and `site/`, used by a future gallery and as a check). A single `<id>.json` with an inline `builder` still loads, so a personal loop can be one file.
- **Where they come from:** the package's `templates/loops/` and the person's `~/InTheLoop/loops/`. A personal loop with the same id as a shipped one wins, so a person can tweak "Plan an event" without forking the app. Community loops are pull requests into `templates/loops/`, reviewed by reading the Markdown and running the checks. `templates/loops/README.md` is the contributor guide.
- **The three moments** of a loop, which is also how contributors are briefed: the first meeting (opening and two to four questions); between meetings (what gets made, in which format, and what never happens); every meeting after (cadence, focus, and `host.md`).
- **Who reads what:** `builder.md` goes to the builder and the meeting planner; `host.md` goes to the host and the planner; both are labelled as this loop's guidance. Every field that reaches a prompt is bounded: `builder.md` 4,000 characters, `host.md` 2,000, and `defaults` is a typed, closed schema (meeting length, frequency and focus; presenter style, sentences per turn and slides), because preferences are listed in full in the host's and the planner's context.
- **The safety contract, in one line:** a loop can change what Claude makes and how meetings run; it cannot change which tools Claude has or where it can write. The guards (`src/core/guards/`) never read loop files, and a loop's text is context for the models, not permission.
- **No skills from a loop, for now.** The first draft let a loop bring `skills/` into the project. A review (Codex) pointed out that Claude Code skills are not instruction-only: their frontmatter can declare hooks that run commands for the rest of the session, and their body can run shell commands through dynamic context injection. Either would let a loop do what the contract says it can't. So the builder keeps its fixed allowlist of the template's three skills, and a loop folder with `skills/` is refused with a message that says why. Allowing a vetted, instruction-only subset is a separate security change with its own adversarial tests.
- **Projects:** `project.json` now writes `loop`; reading accepts `loop`, then the older `kind`, then `website`. No migration. When a project names a loop that isn't installed (a personal loop removed, or a project copied from another Mac), the fallback to the website loop is said out loud in the host's, the planner's and the builder's context, so it shows in traces instead of passing silently.
- **Edits to a loop count as a change.** The prepared meeting plan's key (ADR-016) now includes a fingerprint of the loop's text and defaults, so editing a personal loop's `host.md` makes a plan written under the old guidance stale.
- **What the loader refuses, after review:** a loop's files must be regular files (a `builder.md` that is a symlink to a private key would otherwise be read into a prompt), and small; `project.json`'s `loop` must be an id, or it's the website loop; a dangling entry or a stray folder in `~/InTheLoop/loops/` is skipped and named, never fatal (the CLI builds its help from the loop list, so a crash there would take every command down). Personal loops are looked up beside the project, in its own home, so tests and copied projects never pick up the developer's. The prepared plan's key is captured with the planner's briefing, not after it, so a loop edited during planning can't stamp an old plan as current.
- **Checks:** `npx tsx scripts/loop-check.ts <dir>` validates a loop folder: schema and caps, no `skills/`, and the example's work renders without errors. `inloop loops` lists what's installed and names any personal loop that failed to load.

## Why
- **Prose belongs in Markdown.** A reviewer can read a loop the way they read a pull request, and a person can write one without knowing JSON escaping.
- **Nothing existing breaks.** Old projects, old single-file starters and the five shipped loops all work unchanged (ADDITIVE).
- **The contract is what makes community loops safe to install,** and it is deliberately narrow. It says nothing about what the host can be talked into with the tools it already has: `remember` with `scope: "everywhere"` writes to the person's shared memory, and a loop's `host.md` could push it there. That's bounded by the person being able to read and edit `~/InTheLoop/brain/memory.md`, but it means "the worst a bad loop can do is a bad meeting" is too strong a claim; the precise claim is the one above. Permission lives in hooks and tool lists that never consult the loop, and it must stay that way: any change that lets a loop name a tool, a path, a hook or a permission mode needs a new ADR.
- **No registry yet.** GitHub is the registry until there are enough community loops to justify a gallery with `inloop://` install links; the folder shape is what such a gallery would serve.
- **Limits and follow-ups:**
  - The five shipped loops have no `example/` yet; the check accepts a loop without one.
  - A personal loop that replaces a shipped id is marked "yours" in the picker and in `inloop loops`, but nothing says which shipped loop it replaced.
  - The host prompt treats `host.md` as hints, the same way it treats the presenter script; evals do not yet measure whether a host follows it.
  - A check-in where the person did the work and Claude built nothing (a coaching week) still looks like "nothing to show" to the meeting planner and the host prompt, which offer to keep it short or reschedule. Loops like coaching need the planner to count the person's progress as a reason to meet. That is the next change to this area.
  - The prompt manifest in each run's trace (ADR-004) records the prompts' hashes but not the loop's; `inloop why` can't yet say which version of a personal loop a run used.
