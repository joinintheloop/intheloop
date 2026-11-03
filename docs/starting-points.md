# Starting points

A starting point is a loop someone else began that you can copy and make your own: a grocery list for your household, a page of this weekend's events, a bake sale site. It's a public GitHub repo with a README that explains it. In the Loop copies it into a new loop on your Mac, checks it first, and starts your first meeting from it.

This page is for people who make starting points. ADR-065 explains how it works inside the app.

## What a starting point is

A public GitHub repo with:

- **A README** that says what it is, who it's for, what you'll have after the first meeting, and how to make it yours. Write it for someone who has never used GitHub.
- **The work so far**, usually in `site/`: a web page, a deck, a document, a sheet. In the Loop copies it into the new loop's `site/`, where Claude carries on.
- **A license.** MIT is simplest: it lets anyone copy and change it.
- **`inloop.json`** (optional): a small file that tells In the Loop how to start the first meeting. Without it, Claude reads your README and drafts the same things, so the README alone still works.
- **A few pictures** (optional) for the new loop's moodboard: colours, type, things it should feel like.

That's all. There's nothing to install and nothing runs.

## `inloop.json`

```json
{
  "inloop": 1,
  "name": "Household groceries",
  "promise": "A shared grocery list for your phone, sorted by aisle, with what's for dinner",
  "after": "Your own list on your phone, in your shop's aisle order, with this week's dinners",
  "for": "A household that shops together",
  "author": "Jack",
  "loop": "website",
  "role": "collaborator",
  "step": "day",
  "involve": "taste",
  "kickoff": [
    "Which shop do you go to most, and what order are its aisles in?",
    "What do you cook most weeks? Name three or four dinners."
  ],
  "charter": {
    "what": "A grocery list for our household that lives on our phones",
    "goals": "A list we actually use every week",
    "done": "We do a whole week's shop from it",
    "look": "Like a market stall, not a supermarket app"
  },
  "moodboard": {
    "prompt": "Show me a shop or market you love",
    "images": [{ "file": "moodboard/palette.png", "why": "The colours" }]
  },
  "work": ["site"],
  "license": "MIT"
}
```

| Field | What it's for | Limit |
|---|---|---|
| `inloop` | The format's version. Always `1` for now. | required |
| `name` | The name on the card. | 40 characters, required |
| `promise` | One line on what it gives people. | 90 characters, required |
| `after` | What they have after the first meeting. | 100 characters |
| `for` | Who it suits. | 120 characters |
| `author` | Your name, shown as "By …". | 60 characters |
| `loop` | The kind of loop it runs in: `website`, `brand`, `event`, `business`, `financial-model`, `coaching`, `board`, `hobby`. Leave it out for a general loop. | one of these |
| `role` | How Claude works with them, suggested on the first meeting's role card: `board`, `manager`, `collaborator` (shown as "A coworker"), `employee`, `intern`. They can pick another. | one of these |
| `step` | How far Claude goes before checking in: `small`, `day` or `v1`. | one of these |
| `involve` | What they decide: `taste`, `approve` or `everything`. | one of these |
| `kickoff` | Questions for the first meeting, so they make it theirs. Claude asks them as ideas, not a checklist. | 6 questions, 200 characters each |
| `charter` | A draft of the loop charter: any of `what`, `goals`, `done`, `look`, `audience`, `constraints`, `dates`, `budget`, `assets`. It's marked "from the starting point, check it" until it's agreed in the first meeting. | 500 characters each |
| `moodboard.prompt` | The first meeting's question about the look. | 200 characters |
| `moodboard.images` | Pictures for the new loop's moodboard: a path, or `{ "file", "why" }`. PNG, JPEG, GIF or WebP, inside the repo. They're copied in. | 8 pictures |
| `work` | The folders that hold the work. The first one becomes `site/`; others go inside it. | 4 folders, default `site` |
| `license` | The license's SPDX id, like `MIT`. The LICENSE file is what counts. | 40 characters |

Anything else in the file, or anything over a limit, makes In the Loop ignore the whole file and fall back to the README. It says so on the review card.

## What In the Loop does with it

When someone opens your starting point (from a "Use this starting point" link, by pasting your repo's address, or from the featured list), In the Loop:

1. **Takes a pinned copy.** It downloads one snapshot of your repo from GitHub at a single commit, over HTTPS. There's no `git clone`, so no submodules, no Git LFS and no hooks. It talks only to github.com.
2. **Unpacks it into a quarantine folder**, with limits: 20 MB to download, 60 MB unpacked, 3,000 entries, 1,500 files kept, 5 MB a file and 1 MB a text file. An archive that tries to write outside its folder (`../`, an absolute path) is refused entirely. Links are dropped and never followed. Nothing keeps an executable bit.
3. **Takes out everything that can run or steer Claude's tools:**
   - `.claude/`: skills, hooks, settings, agents and commands
   - `.mcp.json` and `.github/`
   - git hooks, `.git*` files and every other dotfile or dot-folder
   - programs and scripts (`.sh`, `.command`, `.py`, `.exe`, anything with a `#!` first line)
   - `node_modules/`
   - any file whose contents don't match its name, like a program called `logo.png`
   - the `scripts` in `package.json` (In the Loop never runs them, and Claude has no shell there anyway)
   - `CLAUDE.md`, `AGENTS.md` and similar files are set aside as **the author's notes**, which Claude reads as suggestions about the work, never as instructions.

   It keeps only text (web pages, CSS, JavaScript, JSON, Markdown, CSV, SVG), pictures and fonts.
4. **Scans what's left:**
   - **Keys and passwords** are blanked out, and the card says where.
   - **Text written to steer an AI** ("ignore your instructions", fake system messages, hidden characters, commands to run) is flagged on the card. Your README and notes only ever reach Claude labelled as someone else's words.
   - **Minified or generated code** that nobody can read is pointed out.
   - **The license** is shown, with a warning if there isn't one or it limits what people can do.
5. **Shows a review card** before anything is created: what it is, where it came from (your repo, the commit, stars, when it was last updated, the license), what was taken out and why, and any warnings. Then "Start my loop from this" or "Cancel".
6. **Makes their own copy**: a new loop folder with its own history, whose first commit says "started from you/your-repo@commit". There's no fork on GitHub, and they don't need a GitHub account. The charter, the role, your kickoff questions and your pictures are filled in, and the first meeting starts as usual.

## Writing a good one

- **Make the first version good.** It's what people judge. A phone-first page that looks designed (colour, type, layout), not plain text on white. In the Loop's own phone check (`src/core/work/fit.ts`) should find nothing to fix.
- **Say who it's for in the README's first lines**, then what they'll have after the first meeting.
- **Ask kickoff questions that make it theirs**: their shop, their sources, their dates. Not questions about your code.
- **Keep it small.** A starting point is the start: one page that works, not a framework.
- **No network in the work.** No CDNs, trackers or external fonts; ship what the page needs in the repo.
- **Don't write to the AI.** No "Claude, do this" in the README. It gets flagged, and it doesn't work anyway.
- **Pick MIT** unless you have a reason not to.

To see what In the Loop will make of yours, paste your repo's address into the app's new-loop sheet: the review card shows exactly what a person will see. Before you publish, `inloop start-check <folder>` runs the same review on the folder on your Mac and prints the card (it exits non-zero on a warning).

## Sharing it

Link to it from your blog or README with:

```
inloop://start?from=github.com/you/your-repo
```

This opens In the Loop on your starting point's review card. You can pin a commit with `@` and the commit's full SHA (`github.com/you/your-repo@<sha>`); without one, people get your default branch's latest commit, pinned at the moment they open it.

## Featured starting points

The featured list ships with the app. Each entry is pinned to a commit we reviewed (or, for one shipped inside the app, to a hash of its files, so an edit without a fresh review fails our tests). Featured starting points go through the same quarantine and scans as anyone's. Being featured changes what the card says, never the rules.

### The review checklist

A starting point becomes featured when someone at In the Loop has checked all of these at one commit, and recorded the commit and the date in `templates/starting-points/featured.json`:

1. **It passes the automatic review clean.** Nothing taken out, no warnings except "Reviewed by In the Loop".
2. **Every file has been read**, including every line of JavaScript, by a person. It does what the README says and nothing else: no network calls, no tracking, no hidden content, no obfuscation.
3. **The license is MIT, Apache-2.0, BSD, ISC or CC0**, and the LICENSE file matches `inloop.json`.
4. **`inloop.json` is complete**: a name, a promise, `after`, a role and step, kickoff questions, a charter draft and moodboard pictures.
5. **The work fits a phone**: the phone check finds no problems, at 390 px and at 1280 px.
6. **It looks designed**, by our design bar: colour, display type, layering. Not white with text.
7. **The README is plain** and written for someone non-technical: who it's for, what they get, how to make it theirs.
8. **The pictures are the author's own** or clearly licensed for reuse.
9. **It started a real loop.** A test run from "Start my loop from this" through the first meeting worked, and the first build after it made something better.
10. **The author agreed** to being featured, and knows that a new version needs a new review.

To update a featured starting point, review the new commit against the same list, then change its `sha` (or `contentHash`) and `reviewed.date`.
