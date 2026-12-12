# 142: In the Loop for Chrome can send a note as Later, and runs the queue while you're away

- **Status:** accepted
- **Date:** 2026-12-11
- **Works with:** ADR-113 (In the Loop for Chrome), ADR-134 (busy or idle from hooks), ADR-135 (Undo)

## Context
Ticket #196 (B46): "A pin or note can be sent as Later; queued items run unattended when the session is idle, and on the last day before the weekly reset the queue runs up to a set floor of plan usage (the `/buildout` idea, for anyone). Each finished item gets a before and after." Decided by the owner on 2026-11-22: "Unattended queue runs only edits inside the project folder with a checkpoint commit; anything outside, installs, or network calls wait for a click."

Three things had to be found: when a session is idle, how much of the plan's week is used, and how to hold what an unattended item may not do.

## Options
When it runs:
1. **Right after each turn ends.** It would take over a session the person is still typing in.
2. **After the session has sat idle a while** (chosen): the hooks from ADR-134 already tell the server when a turn stops. Ten minutes by default. On the last day, after one Later item, the next goes straight after it, since the idle time is the queue's own.

Where the plan's weekly usage comes from:
1. **A `claude -p` call** to read its `rate_limit_event`: spends usage to measure usage.
2. **Claude.ai's usage endpoint** with the login token: not a published API, and it means handling the person's credentials.
3. **Claude Code's status line input** (chosen): it carries `rate_limits.seven_day.used_percentage` (0–100) and `resets_at` (epoch seconds) on Pro and Max plans; no hook input does. `loop` sets a status line for its run (`--settings`) that saves the reading to `~/.intheloop/plan.json` and then runs the person's own status line (from the project's local, project and user settings, in Claude Code's order) with the same input, so theirs looks the same. `LOOP_STATUSLINE=off` leaves the status line alone.

How "wait for a click" is enforced:
1. **Tell Claude only.** Cheap, but a rule in a prompt isn't a guard.
2. **Deny in a hook.** Claude stops, but then the person can't let it through.
3. **`PreToolUse` returns `ask`** (chosen) while an item runs unattended: Claude Code asks, in the terminal and through the channel's permission relay as Allow / Not now in the panel. Edits and reads inside the folder (symlinks resolved, `.git/` excluded), the session's own picture folder, planning tools, the reply tool, and a short list of shell commands that only read (`ls`, `grep`, `git status/diff/log/show`, `git add`…, with every path argument, flag value and redirect checked against the folder) go without asking. Everything else asks, including edits to files git ignores (the checkpoint can't hold them), edits to files that decide what runs (`package.json`, git hooks, `.claude/`, CI workflows), and anything that runs the project's own code (`npm test`, `npm run`, `git commit`): the item may have written that code, and code can reach the network. A review of the first draft found ways past a looser list (a background `&`, `1>>~/.zshrc`, `--output=/tmp/x`, `PATH=. ls`), which the tests now hold. The hook says nothing at all when no item runs, and fails closed (asks) if it can't decide. Claude is also told the rule with the item.

The checkpoint commit:
1. **A commit on the person's branch.** It would sweep their uncommitted work into it and move their branch while they're away.
2. **Commits on a private ref** (chosen): `refs/intheloop/later/<id>/before` and `/after`, made from the same throwaway-index trees as Undo (ADR-135) with `commit-tree` on top of HEAD. The branch, index and stash are untouched; git's housekeeping keeps them; Undo from the Later list restores from them even after the session that ran the item has ended.

## Choice
`light/server/later.mjs` keeps the queue per folder in `~/.intheloop/later/<folder>/` (pictures beside it), decides when it may run (`policy`), and judges tool calls (`guard`). The channel server runs the next waiting item when the session has been idle long enough, usage is under the day's limit, and the folder has git: on ordinary days the queue stops at 80% of the week; in the 24 hours before the weekly reset it runs down to a floor (5% left by default, `loop later floor <n>`). Without a plan reading (an API key, or the status line turned off) it goes by idle time alone. The panel has Later beside Send (⌘⇧↵), a bar under the top bar ("Later: 2 waiting · starts in 4 min"), and a list with Run now and Remove for waiting items and, for finished ones, Claude's reply, before and after pictures, what changed and Undo.

## Why
- It uses what the person's plan would lose anyway, the week's leftover on its last day, without touching what they need on other days (the 80% cap).
- Nothing it does unattended can reach past the folder without a click, and everything it does inside the folder can be taken back.
- Reading the status line costs nothing and needs no credentials.

## Limits
- Because tests and scripts wait for a click, an unattended item can't check its own work by running them; it says what it changed and the person runs them on return. A sandbox for the session would lift this, and is the next step if items stall on it often.
- The weekly reading is as fresh as the last time Claude Code drew its status line; a reading older than six hours isn't used.
- The "after" picture is taken only if the panel is open on the item's page when it finishes; otherwise See it opens the page (in the same session) and takes it then.
- If the person types in the terminal while an item runs, the guard stops (they're back), and the item is marked done when that turn ends.
