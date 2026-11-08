# Loops

A loop is one way of working with In the Loop: plan an event, start a business, coach towards a goal, write a thesis. The rhythm never changes (you meet, Claude works in between, shows you the work, you decide, you meet again). A loop says what that rhythm is *for*.

Loops are suggestions. Most projects start from what the person writes, with no loop picked: they run in `open/`, a loop with no template, and their first meeting agrees how this project will run and saves it as the project's own `loop.md` (ADR-034). A picked loop is a starting point, and its first meeting still ends with that agreement.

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

**1. The first meeting** (`loop.json` → `firstMeeting`). One opening line that says how this works (`opening`, a note for the host; `welcome` and `firstQuestion` are the same said aloud, in Claude's own voice, which the app says the moment the meeting starts; `lookQuestion`, only for a loop where the look always matters, is the look question said aloud), then two to four questions whose answers Claude needs before it can do anything useful. Ask for what only the person knows: when, who, how much, what good looks like. Don't ask what Claude can find out. The host treats these as ideas, not a checklist: it skips what the person already wrote, and closes every first meeting by agreeing how the project runs.

**2. Between meetings** (`builder.md`). What gets made, in which format, and what never happens. The app shows pages (`.html`), decks (`.slides.md`), documents (`.md`) and spreadsheets (`.csv`) on the same stage, so say which suits which piece: a budget is a sheet, a plan is a document, a pitch is a deck. Name the files you expect (`budget.csv`, `plan.md`). Then the lines: never book, pay, sign up or contact anyone; mark guesses as guesses; turn choices into questions for the next meeting. At most 4,000 characters.

**A note on modes.** A loop can suggest how Claude works with the person (`defaults.mode`), and its `host.md` and `builder.md` should suit that mode: a coaching loop's builder prepares exercises and tracks progress rather than doing the person's work; the advisory panel loop's builder keeps the numbers sheet and memo the person presents from. The person can still pick another mode, so don't write a loop that only works in one.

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
    "welcome": "Here's how this works: we meet weekly, I prepare and organise in between, and each time we look at what you wrote.",
    "firstQuestion": "Tell me about the thesis. What's it on?",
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
- `defaults.mode`: how Claude works with the person in this loop until they say otherwise (ADR-042): `report` (does the work and reports back), `pair` (alongside them), `coach` (they do the work; Claude coaches and holds them to the standard) or `advise` (they present; Claude challenges, like an expert or an advisory panel). The first meeting still asks; this is the suggestion. Leave it out to suggest nothing.
- `defaults.role`, `defaults.step`, `defaults.involve`: the friendlier layer over the mode (ADR-055). `role` is the part Claude plays: `ceo` (shown as "You're the board": Claude takes big chunks and reports back), `board` (shown as "an advisory panel"), `manager`, `collaborator` (shown as "a coworker"), `employee` or `intern` (each sets its mode, so you don't need `mode` too). `step` is how far Claude goes before checking in: `small`, `day` or `v1` (a finished first version). `involve` is what the person decides: `taste` (taste and the big calls), `approve` (each piece) or `everything`. The kickoff suggests the role on its card and says the step size; the person can change both.
- `firstMeeting.moodboard` (up to 200 characters): what to ask about the look in the kickoff, e.g. "two or three logos they love, and one they can't stand". `firstMeeting.deliverable` (up to 200): the first thing Claude makes after the kickoff, in the person's words; the start sheet shows it, and the first plan starts from it.
- `defaults.meeting`: `lengthMinutes` (5 to 180), `frequency` (plain words: "weekly", "every 2 days"), `focus` (one line). `defaults.presenter`: `style`, `maxSentencesPerTurn` (1 to 6), `slides`. Nothing else is accepted, and each has a length cap, because every one of these is read into prompts. Preferences resolve as shipped default < loop < what Claude learned about the person < what they set.
- `firstMeeting.questions[].options` (optional, 2 to 5): makes the question a pick-one card in the kickoff, for questions with a few known answers ("How often should we check in?"). Each option has an `id` (like a loop id), a `label` (up to 40 characters) and optionally a `detail` (up to 90). The pick is saved as a note on the project ("Check-ins: Weekly"), which the builder and later meetings read; an option with `frequency` (plain words, "weekly") also sets how often the loop meets. Leave options out for open questions. See `hobby/loop.json` (ADR-103).
- `firstMeeting.questions[].id` can't be `opening`, `mode`, `standard`, `how-we-work` or `plan`; the first meeting uses those itself. A question with `role`, `step`, `goals`, `look` or `details` is dropped from the kickoff, which asks those itself. The kickoff always asks how the person wants Claude involved, fills in the loop charter (goals and when it's done, the look, who it's for, constraints, dates, budget, what they already have), drafts the project's standard and agrees how the project runs, so a loop's questions should be the ones only this kind of loop needs.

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
