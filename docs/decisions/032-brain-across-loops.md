# 032: The brain across loops: a project index and do/don't memory

- **Status:** accepted
- **Date:** 2026-10-30

## Context
ADR-017 gave the person a brain (`~/InTheLoop/brain/about-me.md`, `memory.md`) that every agent reads through `brainDigest`. Issue #21 found it thin: agents didn't know the person's other projects, memory didn't separate "how I like to work" from "don't do this", and only About me could be edited in the app. The owner asked for "memories of how they like to work, what not to do, what loops / projects they are working on".

The plan review (Codex and Fable, on the issue) set the limits: extend ADR-017 rather than add a second brain; keep the index to names and one-line goals, so detail from unrelated projects doesn't leak into every digest or crowd out this project's context (the 6,000-character cap); and make editing and deleting shared memory safe when two processes write at once. The full Brain screen and first-run questions come later.

## Options
1. **Sections inside `memory.md`** ("How I like to work", "Don't do this"), plus `brain/loops.md` for the index. One file the person already has, readable as it is; an old file reads as all "how I like to work". Editing needs a read-modify-write, so appends lose their "one line, no lock" safety.
2. **A `kind` attribute on each memory line, one flat list.** Appends stay lock-free, but the file no longer shows the split, and a person moving a line has to edit an attribute.
3. **Separate files** (`dos.md`, `donts.md`). Simple to append, but two more files for one idea, and old `memory.md` lines need a migration.
4. **The index computed only in memory**, no file. Nothing to keep in sync, but the person can't see what the agents are told about their other projects.

## Choice
Option 1, with the index both computed and written:
- **`memory.md` has two sections.** The section a line sits under decides its kind, so moving a line by hand works; a pre-section file reads as "how I like to work" unless a line says `kind=dont`. Every change (the host's `remember` and `forget`, the app's Edit, Forget and Undo) goes through one lock (`brain/.memory.lock`, the same mkdir lock as the project store) and a rename, so nothing is lost and a reader never sees half a file. Forget removes the line; it doesn't just mark it.
- **`brain/loops.md`** lists every project with its goal, parent and next meeting, written by the app when home refreshes. Agents don't read the file: `brainDigest` reads the projects themselves, so it's never stale. The file carries one choice back: a `[-]` line (or **Leave out** in the app) keeps a project out of the others' context, and makes any meeting plan prepared before that stale (it might mention the project). Home's refresh takes the same lock, so it can't write back an old choice.
- **The digest, most important first:** the don'ts (with ids, for `forget`, and where each was learned), About me (now capped at 2,500 characters, so a long one can't push everything else out), how they like to work, the parent, this project's notes, and last the other projects' names and one-line goals (at most 100 characters each, 900 in all), so the index is the first thing cut. The total stays 6,000. Angle brackets are swapped out as before.
- **The host** gets `remember` with `kind: "dont"` and a new `forget` tool, and one line in `prompts/host.md`: say so when a don't holds it back, so the person can say "forget that".
- **The app** shows it under **About me** on home, the existing sheet for things about the person: "Claude will remember" (two groups, each line with Edit and Forget, Undo after a forget) and "Your projects" (each with Leave out), only once there are two.

## Why
- **Still one brain, still plain files** the person owns (ADR-017). Old files load as they are (ADDITIVE); the first change rewrites `memory.md` with sections and keeps every line.
- **The index can't crowd out the work, or carry much from one project to another:** names and short goals only, its own budget, cut first, and any project can be left out.
- **Prompt-injection surface:** another project's goal is the one new text that crosses between projects, and the builder of that project can write it. It's one line, 100 characters, labelled as names and goals, with angle brackets swapped; memory text is still written only by the host's tools and the person.
- **Revisit** when the Brain screen arrives (it may want its own file per kind), or if the index needs search rather than "send everything" once people have dozens of projects.
