# 085: Claude's own skills beside our craft guides, and options by judgement

- **Status:** accepted (amends ADR-058)
- **Date:** 2026-11-01

## Context
The owner marked two ADR-058 decisions "Adjust" on his review page:
- "Our own craft guide per kind of work; no outside skills or plugins." His note: "what about /design skill -- like trigger Claude to use design skill? I want to still use what is built in".
- "A logo's first version shows three directions and asks; other work picks the strongest option itself." His note: "depends on what the user wants and the item -- should it be presented with options or pick the best; looser rule?"

What the installed SDK (0.3.312, Claude Code 2.1.312) does, read from `sdk.d.ts` and checked with a probe session:
- `skills` is a filter over every discovered skill (`'all'`, or names; a plugin's skills are `plugin:skill`). The builder passes `PROJECT_SKILLS`, so only our guides list.
- **Bundled skills** ship inside Claude Code and are there for every user with no config: `dataviz`, `deep-research`, `claude-api` and so on. There is no bundled `frontend-design`, `pptx`, `docx`, `xlsx` or `pdf`.
- `frontend-design` is a plugin in Anthropic's official marketplace (Apache-2.0). On a machine that installed it, it sits in `~/.claude/plugins/cache/…` and loads only through user settings, which the builder doesn't read (ADR-003).
- `pptx`, `docx`, `xlsx` and `pdf` are synced from claude.ai to accounts that have them (`~/.claude/skills/synced/<account>/`, with a manifest naming the source). They're proprietary, so the app can't ship them. Most of each is how to make the file with Python or JS scripts.
- `plugins: [{ type: 'local', path, skipMcpDiscovery }]` loads a plugin folder's skills (and its hooks, agents and commands, if it has any).

So "built in" means three different things, and only one of them (bundled) reaches every user by itself.

## Options
How Claude's skills reach the builder:
1. **A: find them, copy their instructions into one plugin the app owns, and name each in the `skills` filter.** Bundled ones are only named. `frontend-design` comes from the person's install if they have one, else from a copy the app ships. Synced ones are used when present. Only SKILL.md text (and a licence) is copied: no scripts, hooks, agents or MCP servers.
2. **B: load the person's user settings (`settingSources: ['user']`).** Every plugin, hook and personal skill they have would load into the builder, and it would only work on machines set up like the owner's.
3. **C: load the installed plugin folders directly with `plugins`.** A plugin can carry hooks (ADR-024), and a machine without the plugin gets nothing.
4. **D: ship copies of all of them.** The document skills' licence doesn't allow it.

Which document skills:
1. **A: only where they fit how work is made here.** The builder has no shell and makes `.slides.md`, `.csv` and `.md`, not Office files. `pptx` has real deck craft (flow, layout variety, an avoid list), so its craft sections load, cut out of the rest. `docx` and `pdf` are all file mechanics. `xlsx`'s model section is colour coding and number formats a `.csv` can't carry (it stores percentages as fractions, which would show as 0.15 here); its structure rules are already in `financial-model`.
2. **B: load all four whole.** About 15,000 tokens of instructions for files the builder can't make, and a pull towards making them.

Options or a pick:
1. **A: a judgement rule, the same words in the builder prompt and the guides, leaned by the role, overridden by the person's word.**
2. **B: keep fixed rules per kind of work.** The owner asked for looser.
3. **C: always ask.** Slow, and the board ("You're the board") wants presentations, not menus.

## Choice
A, A and A.

**Claude's own skills** (`src/core/builder/builtin-skills.ts`). Before each build, `prepareBuiltinSkills()`:
- names `dataviz` (bundled with Claude Code);
- takes `frontend-design` from the person's install from `claude-plugins-official` (newest, user scope), else from `templates/builtin-skills/frontend-design/` (shipped, with its licence and a notice);
- takes `pptx` from claude.ai's synced skills when the manifest says Anthropic made it, keeping only "Deck content and flow" and "Design Ideas" without the colour, font and inch subsections; if those headings move, it's skipped;
- writes them as one local plugin, `builtin`, at `<home>/.inloop/builtin-skills` (rewritten only when a skill changed, swapped in whole), loaded with `skipMcpDiscovery`, and adds `builtin:frontend-design`, `builtin:pptx` and `dataviz` to the `skills` filter.

The trace's `inputs.builtin_skills` records which loaded, from where, with a content hash, so an eval or a trace on another machine can be told apart. Live edits keep to the project's skills. `INLOOP_BUILTIN_SKILLS=off` (or `bundled`) narrows them, for comparing.

The guides stay the bar. Each points at the skill that fits, "if it's listed": `site-quality` and `brand-identity` at `frontend-design` for the visual direction ("then build and check to this guide; where they differ, this guide wins"), `slide-deck` at `pptx` and `dataviz`, `financial-model` at `dataviz`. The builder prompt and the project's CLAUDE.md say the same once. Without them, the guide alone is the build we had.

**The options rule**, in the builder prompt:

> **Options, or your pick.** Show the person two or three genuinely different options (mark them `data-select` and `queue_question` which to take forward) when any of these hold: they asked for options; it's a taste call (a first logo or visual identity, a name, a tagline) and nothing in the brief, the moodboards, the standing feedback or `decisions.md` settles it; or the options differ in a way only they can judge. Otherwise pick the strongest yourself, say in a line why, and name the runner-up in one line in the task note and your summary, so they can ask for it. How they want Claude to work leans it: the board ("You're the board") or a boss with an employee wants your pick; a coworker or a coach leans to options on taste calls. Standing feedback about this ("always show me options", "just pick") beats all of it.

`brand-identity` and `site-quality` defer to it ("options or a pick, by the rule in your instructions"), the CEO role says to present a pick with the runner-up named, the coworker role to show options early on taste calls, and the brand loop's first round of three directions gives way when the charter, a decision or feedback already settles it.

**Evals:** `builder-logo-settled` (the direction is a recorded decision: should pick) and `builder-logo-just-pick` (a first logo with nothing settled, but standing feedback says "just pick": should pick), paired with `builder-logo-v1` (nothing settles it: should ask). A new check, `no_question_matching`, fails a run that asks what was settled. `builder-website-v1` also checks that the builder loads `frontend-design` (`tool_input_matching` on `Skill`).

## Why
- Bundled skills are the only "built in" every user has; the rest depends on the machine. Copying instructions into a plugin the app writes keeps the ADR-003/ADR-024 line (no user settings, no hooks, no MCP from outside) while still using what's there, and the shipped `frontend-design` copy means a person without Claude Code plugins gets it too.
- A skill costs its line in the listing every build and its body only when the builder loads it, so the kind of work decides what's paid for. The three listings add about 700 tokens to each build's context (a probe session, with and without them); `frontend-design` is about 2,300 tokens once loaded and `pptx`'s cut about 1,300 (from their size); `dataviz` lives inside Claude Code and wasn't measured. A build reads 0.5M–1.4M tokens in all, mostly cached context re-read each turn, so this is around 1%.
- The rule is the owner's own test: what the person wants and the item decide, not the kind of work. The role leans it because a board wants a recommendation and a coworker wants to choose together. The person's word wins because ADR-058 made their feedback stand.
- **Measured** (builder Opus 5.5, grader Sonnet 5.5, `--repeat 3` except the model case at 2; history in `evals/history/2026-11-02*options-*` and `*builtin-skills-*`; cost is the SDK's estimate, used on the plan, nothing billed):
  - **Website** (`frontend-design` beside `site-quality`). Before: 3 of 3 passed, desktop judge 8.5, 9, 9, phone 8, 8, 8, about $1.03 and 690k tokens a run. After: 3 of 3, desktop 8.5, 9, 9, phone 8, 8, 8, about $1.01 and 621k. Level: the baseline was already strong (ADR-058). One more run with a new check confirmed the builder loads `frontend-design` for a website (1 of its 2 Skill calls), 12 of 12 checks, desktop 8.5.
  - **First logo, nothing settled** (`builder-logo-v1`: should show options). Before: 1 of 3 passed (one left the task undone after asking, one drew only 2 of 3 marks as paths), judge 6.5, 8.5, 8, every run asking which direction. After: 3 of 3, judge 8.5 each, every run three named directions and a question. Three runs each, so treat the pass rate as noise-level; the behaviour (options) held.
  - **Logo, direction decided** (`builder-logo-settled`, new: should pick). Before 3 of 3 (judge 8, 8, 8), after 3 of 3 (8, 8.5, 8), none asking which. After took longer (12.3 against 9.9 minutes, $1.95 against $1.73), loading more and rendering more versions.
  - **Logo, "just pick" in standing feedback** (`builder-logo-just-pick`, new: should pick). Before 3 of 3 (9, 8.5, 8.5), after 3 of 3 (8.5, 8.5, 8), each one logo with the runner-up named in a line.
  - **Model** (regression for the `financial-model` pointer). 0 of 2 before and after on the same rubric point ADR-058 describes (the judge sees only `model.csv`'s totals); judge 3, 4 before and 3, 3 after; no chart was drawn, so `dataviz` wasn't loaded.
  - **What it says:** the new cases pass on the old prompts too. Opus already read "nothing settled says which" broadly and honours standing feedback, so the rule writes down behaviour the owner wanted rather than changing it, and the two new cases hold it there. The skills change is level on quality and slightly cheaper or equal per run, apart from the settled logo.
  - **Usage spent:** 30 builder runs, about $38 of plan usage by the SDK's estimate (27M tokens), plus about $0.40 of probe sessions.
- **Data model:** none. A new folder in the app's home (`.inloop/builtin-skills`), rebuilt from sources each build.
- **Cost:** no new services, nothing billed. Per build, plan usage was level (website, first logo) to about 13% more (a logo with a settled direction).
