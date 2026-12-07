# #201: the launch-blocking three, checked together

2026-12-07. B52 asked that three pieces land before In the Loop for Chrome goes to Show HN, and
that the whole thing be tried on a real dev server. Pointing at an element is common now
([research, 2026-11-16](../../brain/research/2026-11-16-point-and-tell-tools.md)), so these are
what it takes for the pin to be worth installing. Each shipped under its own ticket. This page
checks they work together on one build of main.

| Piece | Ticket | Shipped in | Decision | Tried with a real Claude Code session |
| --- | --- | --- | --- | --- |
| Say which file (file and line in each pin) | B38, #188 | #245; Next.js in #252 and #259 | [ADR-133](../../decisions/133-chrome-says-which-file.md) | Vite `src/App.jsx:19:11`, Next `app/Hero.tsx:9:7` ([#251](../251/README.md)) |
| Undo, with before and after | B47, #197 | #247 | [ADR-135](../../decisions/135-chrome-undo-from-git-trees.md) | Vite and Next: pictures, Undo refused after a later edit, Undo puts the file back ([#251](../251/README.md)); by hot update with no reload ([#253](../253/README.md)) |
| Busy or idle, also for work started in the terminal | B41, #191 | #246 | [ADR-134](../../decisions/134-chrome-busy-or-idle-from-hooks.md) | "Claude is on it", hidden after the turn ([#251](../251/README.md)) |
| A real dev server, and a claude.ai artifact | B37, #187 | #254, #260 | none | Vite 8 and Next 16 end to end ([#251](../251/README.md)); artifact frames ([#187](../187/README.md)) |

## The run on one build

`scripts/light-smoke.ts` on main at `1963bec` drives all three in one pass, with the script
playing Claude Code: a pin from a React dev build carries `Source: src/Hero.jsx:5:7`; the reply has the before and
after pictures and Undo, Undo is refused after a later edit and then puts the file back; and the
hooks turn the panel busy for a prompt typed in the terminal and quiet when the turn stops.
Result: passed, all 31 checks, including the artifact frames and the page's own errors going
with a pin.

## What's left before the launch

None of it is code in this ticket, and each already has a ticket:

- Claim the npm name `intheloop` (#231) and put the extension on the Chrome Web Store (B39, #189):
  the owner's steps.
- Five Claude Code users try it (#221), then the Show HN post (#222): the owner's.
- The store's pictures and a 30-second clip (B51, #200).
- After the launch: a review link for someone with no terminal (B49, #199, parked).
