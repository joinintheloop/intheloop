# Loops

A loop is one way of working with In the Loop: plan an event, start a business, coach towards a goal, write a thesis. The rhythm never changes (you meet, Claude works in between, shows you the work, you decide, you meet again). A loop says what that rhythm is *for*.

The ones in this folder ship with the app. Yours go in `~/InTheLoop/loops/` and show up in the picker next to them, marked "yours". A loop of yours with the same id as a shipped one replaces it, so you can tune "Plan an event" without forking anything. To offer a loop to everyone, open a pull request that adds a folder here.

## The contract

**A loop changes what Claude makes and how meetings run. It cannot change what Claude is allowed to do.**

Nothing in the app's guards reads a loop. Whatever a loop says, the builder still writes only inside `site/`, has no shell and no git, and the host still has only its meeting tools. A loop's text reaches the models as guidance, labelled as such, and every piece of it is capped. That is also why a loop can't bring Claude Code skills (yet): a skill's frontmatter can declare hooks and its body can run commands, which a loop must not be able to do. Put the craft in `builder.md`.

## A loop is a folder

```
thesis/
  loop.json      the manifest: id, label, blurb, author, tags, meeting defaults, first meeting
  builder.md     what Claude makes between meetings, and what it never does
  host.md        how to run the meetings after the first (optional)
  example/       a sample project: plan.md and site/ with real work (optional, encouraged)
```

A loop can also be one file, `thesis.json`, with the builder text inline as `"builder"`. That's fine for a personal loop; a contributed one should be a folder so the prose is readable in review.

## The three moments

Write a loop by answering three questions. Each maps to one part of the folder.

**1. The first meeting** (`loop.json` → `firstMeeting`). One opening line that says how this works, then two to four questions whose answers Claude needs before it can do anything useful. Ask for what only the person knows: when, who, how much, what good looks like. Don't ask what Claude can find out.

**2. Between meetings** (`builder.md`). What gets made, in which format, and what never happens. The app shows pages (`.html`), decks (`.slides.md`), documents (`.md`) and spreadsheets (`.csv`) on the same stage, so say which suits which piece: a budget is a sheet, a plan is a document, a pitch is a deck. Name the files you expect (`budget.csv`, `plan.md`). Then the lines: never book, pay, sign up or contact anyone; mark guesses as guesses; turn choices into questions for the next meeting. At most 4,000 characters.

**3. Every meeting after** (`host.md`). How a check-in in this loop should go: what to ask before showing anything, what to put on stage first, how to close. A coaching check-in opens with what got in the way; an event meeting opens with what got sorted and what it cost. At most 2,000 characters. Leave it out if the default (show what changed, take feedback, agree next steps) is right.

## `loop.json`

```json
{
  "id": "thesis",
  "label": "Write a thesis",
  "blurb": "Chapters, a reading list and a timeline; a weekly check-in on what you wrote.",
  "author": "Sam Okafor",
  "tags": ["writing", "learning"],
  "defaults": {
    "meeting": { "lengthMinutes": 20, "frequency": "weekly", "focus": "read what was written, decide the next chapter's shape" }
  },
  "firstMeeting": {
    "opening": "Say in one sentence how this works: we meet weekly, I prepare and organise in between, and each time we look at what you wrote. Then ask about the thesis.",
    "questions": [
      { "id": "topic", "title": "The topic", "ask": "What's the thesis about, and who is it for?" },
      { "id": "deadline", "title": "Deadline and shape", "ask": "When is it due, and how long should it be?" },
      { "id": "done", "title": "Good enough", "ask": "What would make you proud of it?" }
    ]
  }
}
```

- `id`: lowercase letters, digits and dashes, 2 to 31 characters, and the folder's name.
- Files in a loop are plain files. A symlink is refused (it could point anywhere), and so is a huge one.
- `label` (up to 40 characters) and `blurb` (up to 160) are what the picker shows. Write them in the person's words, not the app's.
- `author` shows as "by …" in the picker. Shipped loops have none.
- `tags` are for a future gallery. Use existing ones where they fit: `planning`, `business`, `personal`, `learning`, `writing`, `habits`, `site`.
- `defaults.meeting`: `lengthMinutes` (5 to 180), `frequency` (plain words: "weekly", "every 2 days"), `focus` (one line). `defaults.presenter`: `style`, `maxSentencesPerTurn` (1 to 6), `slides`. Nothing else is accepted, and each has a length cap, because every one of these is read into prompts. Preferences resolve as shipped default < loop < what Claude learned about the person < what they set.
- `firstMeeting.questions[].id` can't be `opening` or `plan`; the first meeting uses those itself.

## Example

`example/` is a project folder as the app would leave it after a build or two: a `plan.md` and a `site/` with the real formats (a `.csv`, a `.md`, a deck). It's what a gallery would screenshot, and what reviewers look at to see whether the loop produces something worth meeting about. `scripts/loop-check.ts` renders everything in it and fails on errors. The shipped loops don't have one yet; a contribution that brings one sets the bar.

## Before you open a pull request

- [ ] `npx tsx scripts/loop-check.ts <your folder>` passes.
- [ ] `label` and `blurb` read like something a person would choose, not a feature list.
- [ ] `builder.md` names the formats and files, and says what Claude never does in this loop.
- [ ] Nothing in the loop asks Claude to spend money, sign up for anything, contact anyone, act outside `site/`, or remember things "everywhere" on the person's behalf. (Most of it wouldn't work, and all of it fails review.)
- [ ] If there's medical, legal or financial territory, the loop says to point the person to a professional, the way the coaching loop does.
- [ ] You've started one project from it and held the first meeting (`inloop new test --loop <id>` then `inloop meet test`, or the app).

Add yourself as `author`. Credit stays with the loop.
