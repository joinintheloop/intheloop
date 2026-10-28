---
name: plan-format
description: How plan.md, feedback.md and questions.md are structured in an In the Loop project. Use when reading the plan or deciding what to work on.
---

# Plan format

`plan.md`:
```
# Plan: <project name>

## Goal
<who it's for, what it must do, what "done" looks like>

## Phase 1: <name>
- [ ] task_k3m9xq: <one concrete, checkable change> {fb=fb_abc123}
- [x] task_p8d2ve: <done task>
```

Every tracked line in plan.md, feedback.md and questions.md uses the same format: `- [status] id: text {key=value …}`.

| Mark | Status |
|---|---|
| `[ ]` | todo |
| `[~]` | doing |
| `[x]` | done |
| `[?]` | blocked (usually on a question) |
| `[-]` | dropped |

- Phases are worked top to bottom. Within a phase, tasks are worked in order.
- `{fb=…}` links a task to the feedback that caused it. Read that feedback before starting the task; it's the acceptance test.
- Only the app writes these files. To change a task's status, use `mark_task`. To raise something you can't decide, use `queue_question`.
