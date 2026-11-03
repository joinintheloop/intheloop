# 058: Craft for the first version, and feedback that sticks

- **Status:** accepted; amended by ADR-085 (Claude's own skills beside the guides, and options by judgement instead of "a logo's first version shows three directions")
- **Date:** 2026-10-31

## Context
The owner, on Oct 31: "for common things — harness of in the loop should be good at getting to a great v1 and taking feedback, feedback sticking throughout, etc. so things like logo design, website, modeling, etc. — first v1 out of the box should be excellent, so pushing claude to use design skill, create artifacts, etc. — other guidance to perform best, while following best practices of claude, not using outside skills/plugins, and giving the model room to do its best."

What was there:
- One skill about the work (`site-quality`, a short list of web rules) and a builder prompt that said "turn that plan into a working site".
- `screenshot_site` existed, but a bare SVG never finished a full-page screenshot, so a logo couldn't be looked at.
- Sheets were plain CSV values. A "model" was typed-in numbers, so changing an assumption changed nothing.
- Feedback was read only while its task was open. Once a task was done, `read_feedback` (open items only) never showed it again, so a later version could undo it without anyone noticing.

## Options
How to push the first version:
1. **A: our own craft skills, one per common kind of work, plus a prompt that sets the bar and makes the builder look at its work.** Skills load only when the work calls for them, so the prompt stays short.
2. **B: Anthropic's public `frontend-design` skill or a plugin.** Good guidance, but the owner ruled out outside skills, and a skill can declare hooks (ADR-024).
3. **C: everything in the builder prompt.** Every build would pay for logo and model guidance it doesn't need, and the prompt would turn into a script.

How a financial model gets formulas:
1. **A: formulas in CSV cells (`=B4*12`, `=assumptions!B3`), worked out by the renderer.** Excel, Numbers and Google Sheets read formulas from CSV, so the files stay portable.
2. **B: an interactive HTML page with JS doing the sums.** Formulas hide in code the person can't see or take to a spreadsheet.
3. **C: real `.xlsx`.** Hard to render, pin and diff (ADR-019 already rejected it).

How feedback sticks:
1. **A: every feedback item stands until dropped or replaced. The builder's context lists them, and a run that commits must report each one it could touch with `check_feedback`, enforced in code.**
2. **B: turn feedback into a separate rules file written by a model.** Rewording loses the person's words and adds a second source of truth.
3. **C: prompt only ("remember earlier feedback").** Nothing checks it, and done feedback isn't in the context to remember.

## Choice
A, A and A.
- **Skills** (`templates/project/.claude/skills/`): `site-quality` (rewritten), `brand-identity`, `slide-deck`, `financial-model` and `written-doc`. Each says what excellent looks like, the process (read the brief and the moodboard, explore directions, build, render and look, critique, fix, then present) and a short self-check that ends with the standing feedback. Goals and a bar, not steps: each is under 900 words, and a test holds them to it. The site guidance follows Anthropic's "Improving frontend design through Skills" (commit to a direction, distinctive type within system fonts, a dominant colour and an accent, depth, one well-placed motion; avoid the converged defaults). `PROJECT_SKILLS` loads them all; an older project gets the missing ones copied in before a build and keeps its own copies.
- **The builder prompt** opens with the bar, then for each task: load the craft skill, read the brief, brain and moodboard (open its images), make two or three real options where taste decides and ask which (a logo's first version shows three directions), and screenshot whatever was made (pages, slides, documents, sheets, SVGs) and critique it before calling it done.
- **Excellent on a phone** (the owner, same day): every craft skill and the builder hold work to an iPhone at 390px as well as a desktop. That means fluid layouts, a viewport tag, columns that stack below about 600px, 16px body text, 44px tap targets, tables that scroll inside their own box, and narrow sheets. The phone check itself and the phone layout for decks belong to the mobile-stage track (ADR-061).
- **Sheets:** a cell starting with `=` is a formula (`src/core/work/formulas.ts`): arithmetic, comparisons, `&`, ranges, `SUM AVERAGE MIN MAX COUNT ROUND ROUNDUP ROUNDDOWN ABS IF IFERROR AND OR NOT`, and `name!B3` for a sibling `name.csv` (same folder only, no links out). The stage shows the value with the formula in `title`; errors show red, and the eval check and `work-shots` report them. Copy to Google sends formulas that read another sheet as their values.
- **Images:** `?frame` serves an image on a plain page, so `screenshot_site` works on `brand/mark.svg`.
- **Standing feedback:** `standingFeedback()` is every feedback item not dropped and not `replaced_by`. The host's `capture_feedback` takes `replaces` when the person changes their mind; the builder's `check_feedback` can mark one `replaced` only by citing later feedback. The builder's context lists up to 40, oldest first ("the later one wins"). After a build commits (a live edit is left to the next build, since the person is waiting), the standing feedback about the whole work, or about a page the run changed, must be checked: a Stop hook asks once, and a miss is a contract violation. Kept ids ride on the commit (`InLoop-Kept`) and the trace (`feedback.checked`), and the run's summary names them.
- **Evals:** `builder-logo-v1`, `builder-website-v1`, `builder-model-v1` (judge rubrics for the first version, plus code checks: three SVG marks drawn with paths, formulas in the sheets, no invented facts) and `builder-feedback-sticks` (four rules from v1, then two builds, v2 and v3, each tempting a break). The runner gained `build.next` (a second build after the person's feedback) and `work_matching`.

## Why
- The bar is set once, where it applies. Skills load per kind of work, and the self-check makes "look at it, then fix it" part of the work rather than an afterthought.
- Formulas make a model a model: change an assumption and every number follows, in the stage and in any spreadsheet app.
- Feedback sticks because the code won't let a version through unchecked, not because the prompt asks nicely. The person's own words are the rule, and only their later words retire it.
- **Measured** (builder Opus 5.5, grader Sonnet 5.5; 33 builder runs; history in `evals/history/*craft-*`):
  - **Logo.** Before: 0 of 2 runs passed, judge 4 and 4. Each showed one direction, and one run asked nothing. After: 3 of 3 passed, judge 8.5, 7.5 and 8.5, each with three named directions drawn as SVG and a question asking which.
  - **Model.** Before: 0 formulas in either run, and the judge gave 3 and 3. After: formulas throughout (assumptions, sheets that reference each other, check rows that come to 0), and 0 formula errors in `work-shots`. The judge still failed it, on what one screenshot can see: December was off-screen (5 and 5). After the mobile change, the breakdowns moved to `revenue.csv` and `costs.csv`, so `model.csv` itself shows only totals (4 and 4). By hand I'd call both after-versions excellent; the case's rubric needs a multi-sheet view.
  - **Website.** About level: the baseline was already strong. Desktop judge before 8 and 8, after 5 (an empty photo box, now ruled out in the skill), 8.5, 8.5 and 6 (it counted a monospace label face as a third typeface). Phone 7–8 throughout.
  - **Feedback sticks.** v1's four rules held through v3 in all 4 runs, before and after (colour judge 9 in each). The baseline held them by reading `feedback.md` itself. After the change, every later build checked them with `check_feedback` and the code enforces it. The gain is the guarantee and the record, not a change in this case's behaviour.
  - **Regressions.** `builder-picks-formats` passed 2 of 2. `builder-addresses-feedback` passed 1 of 2; the failure was a false positive: "Sun 7–2" in the hours strip sat right before a drawn "ALBERTA ST" sign.
  - **Usage.** Builds take about 1.5–2.5× the plan usage and time of before (SDK estimate about $0.65 to $1.10 for a new-case build), spent rendering, critiquing and making options.
- **Data model:** ADDITIVE. Feedback gains optional `date` and `replaced_by` attributes; feedback without them stands, as before. The builder gains one tool. Sheets without `=` cells render exactly as before; a cell that starts with `=` used to show as text and now shows its value.
- **Cost:** no new services. The craft process costs builder tokens per run (see Measured); the builder's `maxBudgetUsd` cap is unchanged.
