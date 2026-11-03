# 017: A brain, sub-projects, and starters beyond websites

- **Status:** accepted (extended by ADR-032: do/don't memory and the project index)
- **Date:** 2026-10-29

## Context
Every project was a website, and each one only knew its own plan, feedback and learned preferences. The owner asked for three things:
- a brain around projects: what Claude should know about the person, and facts and references per project;
- sub-projects (a business with a website and a launch event inside it);
- starting points beyond websites: plan an event, start a business, start a hobby, coaching or a goal, each with suggested defaults.

## Options
1. **Nest sub-projects inside the parent's folder** (`shop/projects/launch/`). Mirrors the idea, but a git repo inside a git repo, and every path, name and guard would have to learn about nesting.
2. **Keep projects flat; a sub-project names its parent** in a small `project.json`. Every existing path, lock, guard and command works unchanged.
3. **Keep the brain in a database.** Queryable, but the person can't open and edit it, and it's unlike everything else in the project folder.

## Choice
Option 2, with the brain as plain files.
- **The person's brain:** `~/InTheLoop/brain/`.
  - `about-me.md`: the person writes it, under *About me* on home.
  - `memory.md`: things learned in one project that apply everywhere, written by `remember` with `scope: "everywhere"`.
- **Each project's brain:** `brain/notes.md`, holding facts and references the host keeps with the new `save_note` tool (dates, places, names, links). It's read-only for the builder.
- **`project.json`:** `{ kind, parent? }`. A project without one is a website with no parent, so existing projects need no migration.
- **Sub-projects:**
  - A sub-project is its own project, with its own plan, meetings and git history.
  - It reads its parent's goal and notes.
  - It's only one level deep, and home lists it under its parent.
- **Starters:** `templates/kinds/<id>.json` for website, event, business, hobby and coaching. Each sets:
  - meeting defaults, layered as: shipped default < kind < learned memory < explicit setting;
  - the first meeting's questions;
  - what the builder makes between meetings.
  Non-website kinds still build simple pages in `site/`, so meetings can show the work on stage, with before/afters, unchanged.
- **Who reads the brain:** the host (its meeting context), the meeting planner (its briefing) and the builder (its prompt). Each gets a capped digest: about the person, what was learned elsewhere, the parent's goal and notes, and this project's notes. It's labelled as context, not instructions.

## Why
- **Nothing existing breaks.** Old projects keep working, and the guards, paths and git history are untouched (ADDITIVE).
- **The person can see and edit everything Claude knows,** in plain files next to their projects.
- **New kinds are data.** Adding one is a JSON file, not code.
- **Limits:**
  - The digest is capped at 6,000 characters.
  - There's no brain search yet: everything relevant is sent each time.
  - Non-website kinds rely on the builder prompt to stay in their lane (no booking or buying). That holds today, but isn't yet covered by evals.
