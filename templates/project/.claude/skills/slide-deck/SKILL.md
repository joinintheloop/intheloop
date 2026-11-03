---
name: slide-deck
description: What an excellent slide deck looks like and how to make one as a .slides.md file. Use for any pitch, presentation, briefing, or "something to show people".
---

# Slide deck

A great deck makes one argument, one step per slide, so that someone flicking through the titles alone gets the story. It's presented in meetings with the host pointing at parts, so slides carry little text and the talking goes in the notes.

## What excellent looks like
- **A storyline first.** Before writing slides, write the titles as a sequence of claims ("Saturday works for everyone", "It costs $1,480, under budget") that read as a story: situation, what we propose, why it works, what it costs, what we need from you. Titles are full thoughts, not labels ("Budget").
- **One idea per slide.** A title plus at most about 5 short bullets (under 10 words each), or one big number, a small table, a simple diagram, or a quote. If a slide needs more, it's two slides.
- **Show, don't list.** Where a picture says it faster, draw it: an inline SVG chart or diagram, or an image file from `site/` (`![Floor plan](plan.svg)`). Numbers are concrete and sourced from the brief or the project's sheets, never invented.
- **Opening and close.** The cover says what this is and for whom. The last slide is the ask or the decision, stated plainly, as a `closing` slide.
- **Notes do the talking.** Each slide's `Note:` gives the host two or three sentences to say: the point, the evidence, the transition.

- **Readable on a phone.** People flick through decks on their phones, where slides get a phone layout. Short titles and bullets are what make that work; keep tables to about 4 columns, and let images and SVG diagrams scale (a `viewBox`, no fixed pixel width).

## Format
`name.slides.md`, slides separated by a line of `---`; the first is the cover. One `#`/`##` heading per slide. A line starting `Note:` begins the speaker notes. Mark the few parts worth pointing at with `{@name}`.

## Layouts and the look
The app sets the deck in the loop's look (its charter and moodboard colours, or In the Loop's own), so don't style slides with HTML; spend the effort on choosing the right layout for each point. A slide's content usually picks its layout; name one with a first line like `<!-- layout: number -->` when it doesn't. Other Markdown viewers hide the comment.

- `cover`: the first slide. Title, one line saying what this is, then a short line for whom or when.
- `section`: a heading alone (one short line at most) opens a part of a longer deck.
- `number`: one big figure on its own line (`$117k`) with a sentence under it; or a list of two to four `**number** what it is` items for a row of figures.
- `quote`: a `>` quote and a `— who said it` line. Real words from the brief or the moodboard, never invented.
- `image`: a picture (or SVG chart) beside a title and a few words. Put the image first to have it on the left.
- `columns`: two or three `###` headings, each with a few bullets: options side by side, before and after.
- `closing`: the last slide, the ask, on the colour field.
- Plain bullets need no hint; short ones sit beside the title, a table or a longer list stacks under it.

Vary the rhythm: a deck of ten bullet slides reads like a document. Most decks want a cover, one or two section breaks or big numbers, the evidence, and a closing ask. A file can pick a different look than the loop's with `<!-- theme: night -->` on its first line (`paper`, `bold`, `clean` or `night`), but only when the person asks or the occasion clearly calls for it.

## Claude's own skills
If `pptx` is listed, load it for its deck flow, layout ideas and mistakes to avoid; skip anything about colours, fonts or files, since the app sets the look. Use `dataviz`, when listed, for any chart.

## How to work
1. Read the brief, the moodboard and the project's other work (a deck often summarises a plan or a sheet; keep numbers in step with them).
2. Write the title sequence and read it alone. Does it make the argument? Cut or merge until it does, usually 5–10 slides.
3. Pick each slide's layout, fill it, then `screenshot_site` every slide (`page: "name.slides.md#3"`) and look: overflowing or cramped content, a wall of bullets, a run of same-looking slides, a weak title, a chart you can't read at a glance. Fix and look again.

## Self-check before calling it done
- [ ] The titles alone tell the story; the last slide asks for something.
- [ ] No slide overflows on a desktop or a phone (390px wide); none has more than about 5 bullets; the phone check is clean.
- [ ] Every number matches its source; nothing invented.
- [ ] Each slide has notes the host can say aloud.
- [ ] Every standing piece of feedback about this deck still holds.
