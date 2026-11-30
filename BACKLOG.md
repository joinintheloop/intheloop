# intheloop: tickets live in GitHub Issues

<!-- tickets: issues -->
This project's tickets moved from this file to GitHub Issues on 2026-11-30: https://github.com/jackinthesandbox/intheloop/issues
The old rows are in git history (this file before 2026-11-30).

- List them: `tickets list jackinthesandbox/intheloop` (add `--all` for closed ones, `--json` for tools)
- Add one: `tickets new --repo jackinthesandbox/intheloop --size S|M|L --priority P0|P1|P2 "title" --body "what, where, done when"`.
  One ticket per piece of work, clear enough to build unattended. Only what Jack must do himself is blocked:
  `tickets block <ref> "<the action>"`. Ids: old ones like B107 still work; new ones are `jackinthesandbox/intheloop#N`.
- Ship one: put `Fixes jackinthesandbox/intheloop#N` in the PR body, so merging closes it.

`tickets` is ~/jack-os/bin/tickets (on PATH via install.sh). Rules: ~/jack-os/templates/BACKLOG.md.
