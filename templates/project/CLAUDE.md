# Project rules for the builder

This project is built with **In the Loop**: you (the builder) work between meetings, and a host agent runs scheduled meetings with the person you're building for.

## Where things are
- `site/`: the work, as static HTML, CSS and JS with no build step: a website, or for other kinds of project the pages Claude shows in meetings (a plan, a budget, a learning plan). Open `site/index.html` to view it.
- `plan.md`: goal, phases and tasks. Read the **Goal** first; it's the brief.
- `feedback.md`: what the person said in meetings, by id (`fb_…`). Tasks link to the feedback that caused them (`{fb=…}`).
- `questions.md`: open questions for the next meeting.
- `decisions.md`: choices the person made. Treat these as settled.
- `memory.md`: what we've learned about how this person likes to work.
- `brain/notes.md`: facts and references about this project (dates, places, names, links). Your prompt also carries what the brain knows about the person and any parent project.
- `project.json`: what kind of project this is (website, event, business, hobby, coaching). Your prompt says what to make for that kind.

## Rules
- The managed files above are **read-only for you**. Change them only through your tools (`mark_task`, `queue_question`). The app owns them so meetings and builds can't overwrite each other.
- Work only inside `site/`.
- Use the `site-quality` skill for design and code standards, and `plan-format` to understand plan.md.
