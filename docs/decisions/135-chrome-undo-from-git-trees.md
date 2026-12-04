# 135: In the Loop for Chrome's Undo is a git tree per piece of feedback

- **Status:** accepted
- **Date:** 2026-12-04
- **Works with:** ADR-113 (In the Loop for Chrome), ADR-134 (busy or idle)

## Context
Ticket #197 (B47): "A checkpoint commit per feedback, a before and after picture under Claude's reply, and an Undo button that puts that one change back." It is one of the three things the launch plan says must be built before the Show HN. The philosophy's "trust comes from showing": every change shows up as a before and after.

## Options
1. **A real commit per feedback** on the person's branch. Easy to undo with `git revert`, but it writes into their history, mixes with their own commits, and fails on a dirty index or mid-rebase.
2. **A stash, or a commit on a hidden ref.** `git stash create` skips untracked files; a ref is something the person never asked for and has to clean up.
3. **Two git trees per feedback, kept in the server's memory** (chosen). `git add -A` into a throwaway index (a copy of the real one, so unchanged files aren't re-read) and `git write-tree`, once when Claude starts on the feedback and again when it replies (and at the end of the turn, through the Stop hook). The difference is the change.
4. **Copy files ourselves.** No git needed, but we'd have to decide what to copy (ignore rules, sizes), which git already does.

## Choice
Option 3. Undo restores exactly the files that differ between the two trees, and only if every one of them is still as Claude left it; otherwise it changes nothing and says which file moved on. It then tells Claude, through the channel, which files are back. Feedback that arrives mid-turn gets its "before" when that turn ends, so terminal work isn't swept into it. The panel takes the "before" picture when you send (pins hidden for the shot) and the "after" once the page has reloaded or the dev server has swapped the change in; the server keeps both in the session's temporary folder and serves them to the panel only. Claude isn't sent them.

## Why
- Nothing touches the person's branch, index, stash or history; the only trace is ordinary objects in `.git/objects`, which `git gc` removes in time.
- It respects `.gitignore`, so `node_modules` and build output are never recorded or restored.
- No git, no Undo: the panel still shows the pictures, just no file list or button.
- Revisit if people want to undo an older change past a newer one (today that's refused rather than merged), or want checkpoints to outlive the session (today they're in memory).
