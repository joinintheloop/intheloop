# 054: A deck walks slide to slide; the planner and the judge read what the work says

- **Status:** accepted
- **Date:** 2026-10-31

## Context
After #75, `present-deck-walkthrough` passed but sat on the clarity threshold (7, 7, 7 at `--repeat 3`). The kept transcripts and the judge's rationales showed three causes, none of them the host's model:

- **A question after every slide.** ADR-049 lets the host add one handing-back question after prepared words. On a deck it always did: a menu after the title ("the morning plan, what we bake, or who does what first?", then it walked them in order anyway) and "Anything to change there?" after each slide.
- **Slide words written blind.** The planner saw only anchor names (`doors`, `soldout`), so the beats said "it sets when the doors open" (no time) and "it covers what we do when loaves sell out", which the slide never says. Asked about it, the host contradicted its own prepared words.
- **A judge that couldn't see the work.** Its ground truth was the commit subject, so "Maya and Theo each have their jobs" was "unsupported", and it missed real overclaims: three fixtures said "with short descriptions" for loaves that had none.

## Options
1. **Prompt the host** not to ask between slides. It already got "one short question… if it needs handing back" and asked menus.
2. **The app holds the question mid-deck** (`deckGoesOn`): when the plan's next segment is another slide of the same deck, nothing follows a slide's words. Questions come from the planner (a slide's `prompt`, about that slide alone) or after the last slide.
3. **Give the planner a tool to read pages.** More turns and cost for text that fits in the briefing.

For the judge: commit subjects only; the stage's text at each show (large, repetitive); or the changed work's own text once, as of the meeting's start.

## Choice
2. The planner's briefing gets each anchored page's text (500 characters a page, 8,000 in all) and is told to say what the page says, the page over the builder's note. The judge's ground truth gets the changed work's text from git (`workOf`: six files, 1,500 characters each). In the spirit of ADR-049: a sentence the host already said in a response isn't said again, a reply to an interruption doesn't carry on with the cut words, and words said to a card that pick nothing are a person line.

## Why
- Every fix is at a cause the transcripts show. Deck: 5/5 at `--repeat 5`, clarity 8, 9, 8, 7, 8 (was 7, 7, 7; 6, 7, 6 with the new judge). The other present-* cases pass 3/3; yields went from 2/3 to 3/3.
- The new judge isn't more lenient: it scored the before-runs lower, and it catches invented details.
- Revisit if people miss a question between slides in real meetings (a long deck could feel like a monologue), or if decks outgrow the briefing's text budget.
