# 144: The public repository is an export of the private one

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-062 (open source), ADR-115 (the organisation), `docs/FLIP.md` (Path B)

## Context
Launch day. The owner chose a fresh-history export over transferring the repository as it is: private notes and personal details are in old commits and pull request pages, and a transfer would have needed GitHub Support to purge some first. That leaves the question of where work happens afterwards, since the export has different commit ids and none of the pull requests.

## Options
1. **Move development to the public repository** and archive the private one. One place, and outside pull requests merge the normal way. Every open worktree and session on the old history breaks the same day, and the private word list stops being checked on each change.
2. **Keep developing in the private repository and publish by re-running the export** (chosen). The export rewrites the same commits to the same ids while its rules don't change, so publishing again is a plain fast-forward push, and every publish passes the same checks for private wording and secrets.

## Choice
Option 2 for now. The owner's tickets stay in the private repository: several quote his to-dos, and four describe unfixed holes in the iPhone link that shouldn't be public before the fix. Bugs and ideas from others go in the public repository's issues.

## What it costs
A pull request from outside is applied to the private `main` by hand, with its author credited, and then published. If that happens more than now and then, move to option 1.

## Also on launch day
- **Setup says what the app does.** The site and the app both offer a Claude plan and an API key, and both say Anthropic recommends a key for apps like this. The key stays first in the app (ADR-139): leading with the plan is the owner's call.
- **A first meeting Claude drops out of, before there is a plan, is marked `kickoff_unfinished`** (additive, in `sessions.json`), so the next Join is the first meeting again and the held one keeps its transcript, recap and link.
- **A meeting's background Claude doesn't open web pages while a folder is shared** (#272). It can still search.
- **Claude Code keeps no session copy** of meetings, meeting prep or builds (`persistSession: false`): the loop's folder is the only record, as the README says.
