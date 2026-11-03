# 087: A loop has a page; meetings go straight in

- **Status:** accepted
- **Date:** 2026-11-01

## Context
In the Mac app, clicking a project in Home's sidebar opened its pre-join screen, so the only way to look at a loop was to start a meeting with it. The owner: "clicking on a project on the left took me to start a meeting; i'd rather have a project landing page. if meeting is scheduled and on calendar -- have those flows go into meeting. but a project / loop -- go into landing page with info on that loop." The iPhone already has a loop page (ADR-067 phase C): a pine header with the name, the role, the next meeting and Start or Join, then Work, Plan, Minutes and Charter.

The UI principles allow four screens (Home, pre-join, the meeting, the end screen), so a loop page can't be a fifth.

## Options and choices
**Where the page lives.** (A) A new full-window view, like the Work view: room to spread out, but a fifth screen, and it hides the sidebar you just clicked. (B) A sheet over Home, like the charter: no new screen, but a sheet is for a task with Done, not for browsing, and it would stack under the charter and picture sheets it opens. (C) Home's main pane, with the sidebar staying: Home with one loop picked, the way Linear or Slack show a project beside their sidebar. **C.** It stays Home; a **Home** button in the page's bar (which moves the window) goes back to the overview, and the picked loop is the raised row in the sidebar.

**What opens it, and what still goes into a meeting.** A sidebar row, and the hero's name on Home's overview, open the page. Join, Meet now and Start first meeting (the overview hero's and the page's own), an event on the week calendar, a calendar invite's `inloop://` link, a notification, the Outer Loop's Open, a new loop just made and the phone's Take over go straight to pre-join or the meeting, as before. A booked meeting is something you meant to do at a time; a loop is something you go and look at.

**What it shows.** The overview's hero card for that loop (status, when, role chip, picture, name, its goal, Claude's line about it, the agenda, Join), then cards in two columns: the work (the six newest pieces as tiles; a tile opens the Work view on that piece), meetings (booked ones as dates, then the last three as minutes: what was decided and what Claude built after), the plan (done out of total, the next open tasks and what was just done), the charter (the role, the goals and what done means, with Open the charter) and the moodboard (six pins and Claude's one line on it). On a new loop the work and plan cards don't show (rule 6, nothing sits there empty); the meetings card says what will appear after the first meeting.

**Where the plan and minutes come from.** The window had no reader for either. (A) Parse `plan.md` in the renderer: the renderer has no file access. (B) One service method, `loop:detail`, returning the plan's phases and tasks and the last five meetings as minutes, read with the same `meetingRecords` the phone's loop snapshot uses, minus the transcript lines. **B.** Optional in `InLoopApi` like `charter`, so an older shell just shows the page without the plan and minutes.

**Coming back.** The picked loop is kept in `App`, not in Home, so leaving for a meeting, the work or a moodboard and coming back lands on the same loop's page.

## Data model
None. One read-only service method (`loop:detail`), added to the Electron preload, the main process's allowlist and the native shell's bridge.

## Cost
None. Reading `plan.md`, the meetings and the git log is local; no model calls.

## Revisit when
People want to change things on the page itself (tick a task, edit the charter in place, leave a note) rather than opening the place each lives, or the overview and the page start to repeat each other enough to merge.
