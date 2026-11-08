# 055: Roles over modes, the loop charter, and templates vs the general kickoff

- **Status:** accepted
- **Date:** 2026-10-31

## Context
The owner, on Oct 31: "help me improve the flow of the new loop — I'm thinking there are some loop template ideas to help with cold start, but if the user just wants a general loop — then have the loop start with defining it — things like how do you want me involved? — as board, as collaborator, as manager, etc. and then set end goals, set moodboards, collect project details and setup … overall in the loop is kinda like a company … how big of steps between before checking in; what a user is involved in". The people using it aren't technical.

ADR-042 gave each project a mode (report, pair, coach, advise), asked as one question in the first meeting. Modes answer "who's the expert", but in words people don't use about work, and they say nothing about how far Claude goes before checking in or what the person wants a say in. A general loop's first meeting (ADR-034) agreed the project's loop and a standard, but the things the owner listed (goals, the look, audience, dates, budget, existing assets) had no home: they landed, if at all, as notes in the brain.

## Options
**How the person says how Claude is involved**
1. **A: roles as a layer over modes.** Board, manager, collaborator, employee, intern, each mapping to a mode, plus a step size and an involvement with defaults per role. Old projects keep their mode and get the matching role.
2. **B: replace modes with roles.** One concept, but every prompt, the board loop and every existing project would change, and the four mode prompts are tuned and evaluated.
3. **C: three independent sliders** (who leads, step size, say). Most flexible; but a non-technical person has to compose a way of working from parts, which is the job a role does for them.

**Where what the loop is gets written**
1. **A: `charter.md` in the project,** one `## ` part each (what it is, end goals, done when, look and feel, who it's for, constraints, dates, budget, what you already have), with the role kept in `project.json`.
2. **B: `charter.json` next to the plan.** Easy for code and for a form; but it can't be read or edited in a text editor without care, and it would be the only JSON prose in a project whose other agreements (`loop.md`, `standard.md`) are Markdown.
3. **C: fold it into the brain notes.** No new file, but nothing to show on stage, and notes are facts, not an agreement.

**Templates and the general loop**
1. **A: one kickoff for both,** with a template supplying a suggested role, step size, a moodboard prompt and a first deliverable, and the general loop asking for the step size too.
2. **B: separate flows:** a wizard for general loops, a meeting for templates. Two things to learn, and the wizard breaks "say it, don't set it up" (UI principles 5 and 7).

## Choice
Option A in each.
- **Roles** (`src/core/project/roles.ts`): board → advise, manager → coach, collaborator → pair, employee → report, intern → report with small steps. **Step size** is `small` (one piece, then check in), `day` (a day's work, today's behaviour) or `v1` (all the way to a finished first version). **Involvement** is `taste` (taste and big calls), `approve` (approve each piece) or `everything`. Each role brings a step size and involvement; the person can change either. `project.json` gains optional `role`, `step`, `involve`; `setRole` writes the role's mode too, and `setMode` keeps the role in step, so everything that reads the mode is unchanged.
- **Every agent sees them:** `prompts/roles.md` has a section per role, step and involvement, put together as labelled guidance beside the mode's for the host, the planner and the builder. The builder's opening line follows the step size (one task and stop; or on to a whole first version).
- **The charter** is `charter.md`, written by the host's `save_charter` (only the parts given) and by the person from Home's **Loop charter** sheet, and read by every agent as one capped, defused line per part. JSON was option B: Markdown matches `loop.md` and `standard.md`, a person can open it in any editor, and the card needs only the part headings, which code parses. The role stays in `project.json` because code resolves it; the card shows both.
- **The kickoff** puts the charter on stage and fills it in as the person talks: the role card (five options; the decision schema now allows five), the step card for a general loop, goals and done when, the look (with a drop zone for pictures and links that writes to the save inbox, round-3 contract, `target: {project}`), the details, the loop's own questions, the standard drafted from the goals without asking again, how the project runs, and a first plan sized to the step. A template suggests its role on the card and states its step size in words, so a cold start is faster.
- **Templates:** two new (`brand`, `financial-model`), and the rest relabelled where the owner's words differ ("Business plan", "Learn something", "Board review", "Coaching toward a goal"). Each has a role, step size, kickoff questions, a moodboard prompt and a first deliverable.
- **The new-loop sheet** keeps the free-text box first (ADR-034) and shows the templates as a gallery with "From scratch" first and picked by default.

## Why
- **Roles are words people use about work,** and one pick sets three things sensibly; the mode stays the engine, so its tuned prompts and the board loop keep working. "Board" means Claude plays the board (you present, it challenges), as in ADR-042; the one-line description on the card says so, because "as board" could also be read as you being the board.
- **The charter makes the kickoff visible.** The person watches what they said become an agreement, and can fix it by hand later, without a settings screen in the meeting.
- **The contract holds** (ADR-024): roles, the charter and the drop zone are guidance and data, never permission. No guard reads them; the builder can't write `charter.md` (it's outside `site/`).
- **Data model: ADDITIVE.** Optional `role`, `step`, `involve` in `project.json`; optional `charter.md`; optional `defaults.role|step|involve` and `firstMeeting.moodboard|deliverable` in a loop; two new shipped loops; two new trace events (`role.set`, `charter.saved`). An older project with only a mode plays that mode's role. A personal loop with a question id the kickoff now uses (`role`, `step`, `goals`, `look`, `details`) still loads; that question is dropped from the kickoff. The first meeting's `mode` segment is now `role`; a prepared or recorded first meeting with a `mode` card still sets the mode.
- **Costs:** a longer first meeting (more segments), held to about ten minutes by "skip what they've said"; measured by the `onboarding-charter`, `onboarding-template` and `onboarding-modes` evals.
- **Revisit** if people pick a role and then fight its step size (the defaults are wrong), if `small` steps make builds stop too early to show anything, or once the moodboard track's inbox API lands (swap `moodboard-inbox-shim.ts` for it).

## Addendum: design, Oct 31

The owner: "Focus on the flow of a new loop. And picking board / coworker / etc. That should have better design, and be polished. Some inspiration from the hosted website", then "very boring white bg text — that should not be default … people associate quality and trust with design." The flow worked but read as a form. This pass is visual and wording only; nothing about how roles, the charter or templates work changes.

**What it looks like now**
- **A colour field with paper over it.** The new-loop sheet, the charter sheet and the kickoff's role and step cards open on the identity's pine (ADR-060), with the question in Fraunces and the Open O drawn big and faint as structure; the choices sit on paper panels and cards laid over it. Ideas taken: Airbnb's host setup and Apple's setup screens (one big question on a field, the answer area below), Notion's template gallery (a picture, a name and a promise per template), Duolingo's goal pickers (warm picture cards, a suggested one marked), Things 3 and Linear (restraint: one accent, quiet type, motion only for change), Arc's onboarding (a single brand gesture carrying the moment).
- **Pictures for choices** (`glyphs.tsx`), all drawn with the Open O's pen: sage is Claude, the amber dot is you. Roles are little scenes (the board: three o's across a table from you; a coworker: two o's overlapping with you where they meet; the intern: a small o and a check-in at every short step); templates are what they make. Shapes were drawn, rendered and redrawn until each read at 56 px.
- **The role card** says, for each role, what Claude does, what you do, how often it checks in (in words and as dots) and one "Good for" example; the template's suggestion is first and tagged; click, press 1–5 or say it. Picking closes the loop on the card (brand.tsx's gesture) while the others step back. **The step card** is a lap of the loop: the dot travels round to the stop you pick, and a finished first version is the whole lap, where the dot sits in the break as in the mark. Both are the meeting's ordinary choice card underneath (`LoopPickers.tsx`, chosen when every option id is a role, or a step).
- **The charter on stage**: a Fraunces title, the role band as a colour field (role, step loop, say dots), parts as cards that settle in with an amber dot when saved, the details under the goals (the meeting's tiles float over the stage's bottom right), and the moodboard zone as kraft paper with paper tape, where pins land crooked. The Home charter sheet matches, with picture pickers for role, step size and say instead of menus.
- **Templates** can carry a gallery card in `loop.json`: `card.promise` (one line) and `card.after` (what you have after the first meeting). ADDITIVE: optional, and the blurb and deliverable stand in without it.

**Decisions**
1. **"Collaborator" is shown as "A coworker".** The owner says "board / coworker", and it fits the company metaphor next to manager, employee and intern. The stored id stays `collaborator` (old `project.json` files, loops' `defaults.role`, evals and the `set_role` tool are unchanged), and the option carries `say` words so "collaborator", "co-worker" or "partner" still pick it by voice. B: keep "Collaborator" (the landing page's word, but it reads formal and outside the company frame). C: "Partner" (warm, but reads as a business partner who co-owns it, or a spouse).
2. **A pine field with paper panels**, not white sheets. B: paper sheets with coloured picture tiles only (calmer, but the "white bg text" the owner ruled out). C: the dark call's surfaces for the whole flow (strong, but heavy over Home and less warm).
3. **Four facts per role card.** The independent critique asked for one line per card (Duolingo); the owner's brief asked for what Claude does, what you do, how often it checks in and an example, so the facts stay, cut to a few words each. B: one sentence and "Good for". C: name and picture only, details on hover (hidden from voice and keyboard users).
4. **The step size as a lap of the loop.** B: a straight three-stop slider (clear, but no brand). C: three plain cards (what it replaced).
5. **Pickers chosen by their options** (every id a role, or a step), so the host, the plan and the phone see an ordinary decision. B: a `picker` field on the decision (explicit, but a schema change the host could misuse). C: new stage item kinds (more plumbing for the same card).
6. **Kraft paper and tape for the drop zone,** per the brand board, with paper-white tape so amber stays rare (the critique asked for a dashed box). B: a dashed pine box. C: the Moodboards screen's cork.

Also fixed: the kickoff's drop zone shared the `.mood-drop` class with the Moodboards screen's full-stage drop overlay, which drew a dashed overlay over the whole stage; it's `.charter-drop` now. A decided card says "Decided: A coworker" rather than "Decided: collaborator, A coworker". On the iPhone a worded option shows its number, not its id, and the suggestion is tagged.

## Addendum, 2026-11-07: "What is *your* role?"

The owner, after his first real kickoff: "Change it to 'What is YOUR Role?' (Not all caps but emphasis on your). As in - I want to be the board. Claude does everything. Left align for least amount of work. Have a border of suggestion if there is one. And have it scrolling to fit more. Make it clear it scrolls by showing part of next one. Fix so it actually fits - less text, clear, and don't force every answer on screen."

The card now asks "What is *your* role?" and names the person's side of each role (`RoleInfo.you`): the board (`ceo`: Claude does everything and reports back), the client (`employee`), the supervisor (`intern`), a partner (`collaborator`), the presenter (`board`, the advisory panel), the doer (`manager`). It runs from the least work for the person to the most (`effort`), not suggestion first, and the suggestion has a ring and its badge. Each card is just the name, one line and the check-in rhythm, in one row that scrolls sideways with the next card showing in part. Stored ids, chips, guidance and the charter keep Claude's side ("Your intern"). Bare "board" now means the person; the panel is "the presenter", "advisory panel" or "board of directors", and when two options' words match, the longer phrase wins (`matchOption`).
