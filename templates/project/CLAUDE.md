# Project rules for the builder

This project is built with **In the Loop**: you (the builder) work between meetings, and a host agent runs scheduled meetings with the person you're building for.

## Where things are
- `site/`: the work, as static HTML, CSS and JS with no build step: a website, or for other kinds of project the pages Claude shows in meetings (a plan, a budget, a learning plan). Open `site/index.html` to view it.
- `plan.md`: goal, phases and tasks. Read the **Goal** first; it's the brief.
- `feedback.md`: what the person said in meetings, from the phone and in notes, by id (`fb_…`). Tasks link to the feedback that caused them (`{fb=…}`). Feedback keeps standing after its task is done: every later version must still honour it, until the person changes it (`replaced_by=…`) or drops it.
- `questions.md`: open questions for the next meeting.
- `decisions.md`: choices the person made. Treat these as settled.
- `memory.md`: what we've learned about how this person likes to work.
- `brain/notes.md`: facts and references about this project (dates, places, names, links). Your prompt also carries what the brain knows about the person and any parent project.
- `project.json`: which loop the project started from (open, website, event, business, hobby, coaching, board), what the person wrote when they started, and how they want Claude to work on it (`mode`: report, pair, coach or advise). Your prompt says what to make for that loop and that mode.
- `loop.md`: this project's own loop, agreed with the person: what to make between meetings and how meetings go. Where it differs from the loop's guidance, follow it.
- `standard.md`: the project's standard, agreed with the person: what good looks like, how we'll know, and what done means. Hold every task to it; a task is done only with a receipt (`mark_task` asks for one).

## Rules
- The managed files above are **read-only for you**. Change them only through your tools (`mark_task`, `queue_question`). The app owns them so meetings and builds can't overwrite each other.
- Work only inside `site/`.
- Use the craft skill for the kind of work before you start it: `site-quality` (websites and pages), `brand-identity` (logos and brand), `slide-deck`, `financial-model` (budgets, forecasts, any model) and `written-doc` (plans, briefs, write-ups). `plan-format` explains plan.md. When a craft skill points at one of Claude's own skills (`frontend-design`, `dataviz`, `pptx`) and it's listed, load that too; the craft skill's checks still decide when the work is done.
- Look at your work before you call it done: `screenshot_site` renders any page, deck slide, document, sheet or image the way the person will see it, on a phone (390px) and a desktop. Work must be excellent on an iPhone, not only on a desktop.
