# 069: The Outer Loop: brain dumps, a set-me-up interview, and suggestions, around every loop

- **Status:** accepted
- **Date:** 2026-11-01

## Context
The owner (Nov 1): "Overall want to help with cold starts. So on empty about me or empty moodboards, etc — want a way to interview person in a loop to set up? And then suggest that. A bit subtle or optional, but an option. Still clear and simple. Also brain dump - way for a person to just say a bunch of stuff. And use agent to sort. Like could be across projects, etc. Maybe as a loop type. Or like there is always a loop / project around the person's "Outer Loop" and that becomes using In the Loop, brain dump across projects, set up, suggestions."

A new account starts with an empty About me, empty moodboards and no loops. Past work (ADR-064) helps people who used Claude Code; everyone else starts from nothing. And once someone has loops, there's no one place to say "here's everything on my mind" without picking which loop it belongs to first.

## Options and choices

**What the Outer Loop is.** (A) Always there, one per account: a built-in loop about the person and how they use In the Loop, holding brain dumps, the interview and suggestions. (B) A "Brain dump" loop type in New loop. (C) No loop, just a sheet. **A**, as the owner leaned. B makes the person create something before they can dump into it, and a project's machinery (plan, builds, meetings) has nothing to do there. C has nowhere to keep what was said.

**Where it lives on disk.** (A) `~/InTheLoop/Outer Loop/`, plain files: `dumps/<id>.md` (what was said, word for word), `dumps/<id>.json` (what Claude sorted it into, and what was kept or skipped), `offers.json`, a README. (B) Inside `brain/`. (C) A hidden `.outer-loop/`. **A.** Loop folders are lowercase letters, digits and dashes, so a name with a capital and a space can't collide with any loop, ever; it has no `plan.md`, so everything that lists loops (Home, the phone, moodboards, past work, the loop index) skips it with no new filter. B mixes raw words into the files every agent reads; C hides the person's own words from them.

**Is it a project?** (A) No: no plan, no meetings, no builds; its page is a sheet. (B) A real project with an interview loop type, so the meeting machinery runs the interview. **A.** B would put a card on Home competing with real work, run a build after the interview, and need special cases in every list that shows loops. Revisit B if the interview should be a voice meeting (below).

**The interview.** (A) Five fixed questions, one at a time on the field, typed or dictated (macOS Dictation types into the box), then one cheap-model call reads all the answers and proposes. (B) A real voice meeting with the host, reusing `runMeeting`. (C) A model call between each question to pick the next. **A.** The next question is instant, the cost is one call, and it works for people who can't or won't talk. B is the follow-up if people want to talk it through: the meeting needs a project, a stage and a host prompt of its own. C adds 5 to 15 seconds of waiting per question (the SDK starts a Claude Code process each call).

**Sorting.** (A) One turn of `models.outerLoop` (Haiku), no tools, JSON schema, the moodboard filer's pattern (`claudeModel`, trace role `outer_loop`), with the person's loops, boards, About me, memories and loop templates as context, their words fenced as data, secrets redacted first. (B) Sonnet. (C) Rules. **A.** Measured live on a throwaway home: a dump of seven things took 13 to 15 s and $0.002 to $0.0024; the interview $0.002. B costs ~10× for the same sorting. Rules can't tell a note for the bakery site from one for the wedding.

**Destinations, and nothing written before Keep.** Five: About me (`appendAboutMe`), memory (`addSharedMemory`), a moodboard pin (`addItem`: note, quote, color or link), a note for an existing loop, and a new loop. Each proposal has Keep, Edit, Move (a menu of every destination) and Skip (with Undo). Only Keep writes, through that place's own writer. A note for a loop goes the way "Tell Claude" does (`noteBetweenMeetings`, now in core: a feedback item and a task under "Notes between meetings", committed, and a build when Claude is free); a new loop is `createProject` with `startedFrom: { kind: 'idea' }` (ADR-064's field) and a brain note saying where it came from. Claude's answer is checked: a note for a loop that doesn't exist becomes a note pinned on Everything you like (nothing said is lost), boards must be real, a color must be a color, a link a web address, at most three new loops and 24 items. Each destination's own limit applies to the words (a memory 300 characters, a link's or color's note 500, anything else 600): the sort is told, and an edit or a move that wouldn't fit is refused in plain words rather than cut, so what's kept is what the review showed; About me refuses past its 20,000 characters. A kept pin goes through the moodboard keeper, so an open board refreshes and Claude reads it again. Option B, a "Keep all" button, was left out: the owner asked that each proposal be approved.

**Suggestions.** (A) Read from what each loop's summary already says (work ready to show, questions waiting, a stopped build, a first meeting not held, no meeting booked), plus a link to Settings › Past work. (B) A new model call that suggests next steps. **A**, as the brief asked: no new recommender. New-loop suggestions from dumps live in the review itself.

**The offers on empty states.** One quiet line with the Open O, a link and × ("Not now"): an empty About me ("Not sure what to write? Let Claude interview you, about 5 minutes"), an empty Everything you like (the interview), an empty loop board ("Or just say what you picture… Brain dump"), and the end of onboarding ("Want a head start?"). The state lives in `offers.json` on the Mac, so a dismissal holds everywhere. The interview offer goes once the interview is done or dismissed; the dump offer once a dump is made or it's dismissed. (B) Window `localStorage`, like tips (per window, and the phone couldn't know). (C) A tips-style card (more than the owner's "a bit subtle").

**The phone.** `outer:view`, `outer:dump`, `outer:decide`, `outer:retry` on `PHONE_METHODS`, capability `outer` (ADDITIVE, `PROTOCOL` stays 2). Dumps are commands that may wait for a sleeping Mac (kept, then sorted); Keep and retry are live-only, since a Keep can start a loop. Arguments are strict (`parity.ts`); the view is whole dumps (waiting ones first) sized in UTF-8 bytes to fit a sealed 64 KB Connect receipt, so the words the phone shows are the words Keep writes; a single dump too big alone comes as whole items with a count of the rest (`more`).

### Naming
"Outer Loop", the owner's own words, with a plain line under it everywhere it appears: "You, and everything around your loops". B: "You" (plain, but reads as a profile page, and the brain dump isn't about you). C: "Home base" (vague). The interview is "Let Claude interview you" on offers and "Set me up" on Home's card, where it has to be short.

## Decisions for the owner
1. **The Outer Loop is always there, not a template** (A). B: a Brain dump loop type in New loop. C: a sheet with no loop behind it.
2. **Home's entry is a small card at the top of the sidebar**, above Projects, with "Brain dump" and "Set me up" (until done). B: a row in the sidebar's foot by Moodboards and Settings (quieter, easy to miss). C: a card in the main column (competes with the next meeting).
3. **Its page is a sheet in the loop flow's pine-and-paper language**, not a fifth screen. B: a full view like Moodboards. C: a Settings pane.
4. **The interview is five fixed questions, typed or dictated**, then one sort. B: a voice meeting with the host. C: Claude picks each next question.
5. **Sorting uses Haiku** (`models.outerLoop`, about $0.002 a dump). B: Sonnet. C: rules.
6. **A note kept for a loop goes the way Tell Claude does**, and may start a build when Claude is free. B: only a task, waiting for the next meeting. C: a brain note (facts only, never acted on).
7. **A kept loop suggestion starts the loop at once** (`startedFrom: idea`). B: it opens New loop prefilled. C: it's only listed under What's next.
8. **Move is a menu on each item showing where it goes**, which doubles as the label. B: a separate "Move" button. C: drag between groups.
9. **No "Keep all".** B: Keep all per dump. C: Keep all per group.
10. **Offers are remembered on the Mac (`offers.json`)**, gone once used or dismissed. B: per-window `localStorage`. C: shown until the empty state fills.
11. **Unknown loops and boards in Claude's answer become a note on Everything you like.** B: dropped. C: shown with "Pick where it goes".
12. **The Outer Loop folder is `~/InTheLoop/Outer Loop/`**. B: inside `brain/`. C: a hidden folder.

## Why
- **Cold starts get warm without a form.** Five questions turn into About me, two to five memories, a starting moodboard and a loop or two, each a click to keep.
- **Trust.** Nothing changes until Keep, every proposal says why ("You said…"), and everything said is kept word for word in a folder the person can open.
- **Cheap.** One Haiku call per dump or interview, about a fifth of a cent.
- **No parallel stores.** Every kept thing lands where it would have if the person had put it there themselves.

## Consequences
- **Data model: ADDITIVE.** A new folder `~/InTheLoop/Outer Loop/` (created on first use); `config.models.outerLoop` (default Haiku); trace role `outer_loop`; new optional `outer` methods on the window's API and the `outer-changed` event; four phone methods and capability `outer`. Old homes load unchanged; nothing existing is renamed or required.
- **Prompt change (harness).** The sort prompt lives in `src/core/outer/sort.ts` (like the moodboard filer's), not `prompts/`, so it isn't in the prompt manifest's hash; the run is traced as `outer_loop` with its purpose (`outer-dump`, `outer-interview`).
- **`noteBetweenMeetings`** moved from the service's `leaveNote` into `src/core/project/notes.ts`, unchanged in behaviour.
- **Revisit** the interview as a voice meeting (option B) if people ask to talk it through; a "Keep all" if reviews of long dumps feel slow; the phone's own empty-state offers.
