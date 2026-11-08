# 106: The kickoff stage: a document written with you, and the orb at the part being asked

- **Status:** accepted
- **Date:** 2026-11-08
- **Works with:** ADR-029 (the orb presenter), ADR-055 (the charter and the kickoff), ADR-060 (the identity), ADR-102 (the kickoff walks itself)

## Context
The owner, 2026-11-08: "ensure 1st meeting on a loop is really clean … ensure the clay blob that is agent — highlights, brings focus, etc. … new meeting presentation and selections are really clean. This is a super important major flow of the software."

What the kickoff's stage did (ui-shots `meeting-kickoff*`):
1. **The orb did nothing.** The charter is a board, so `orbView` gave it no aim and no local anchor; only decision cards and before/afters had one. The orb sat at home while the kickoff walked from part to part. The kickoff shots also ran with the tile presenter, so nobody had looked at the default.
2. **The charter read as a ten-field form.** Every empty part was a dashed box with grey hint text, the last row was cut off at the bottom of the stage at 1440×900, and the part being asked was only a slightly stronger border.

## Options
**What the orb points at in the kickoff**
1. Nothing new: it rests at home and hops when Claude speaks. Cheap, but the owner asked for it to bring focus, and the walk (ADR-102) already knows the part.
2. **The charter's `focus` is the target** (chosen): the part being asked is a local anchor, like a before/after's side. It travels when the walk moves on, perches on the role card while it's up, and turns to you when you talk (unchanged).
3. Beats for the kickoff: the host's words would name anchors as a prepared plan does. The kickoff's words are improvised (ADR-102), so there are no beats to carry.

**Where it sits**
1. Beside the part (`perchSpot`), as on a page. In the charter's two columns that's the gutter, over the next column's cards.
2. **A seat in the part's corner** (chosen): the asked part keeps room on its right and a `data-orb-perch` mark; the orb sits in it and the spotlight lights the part around it. With the tile presenting, the seat holds a small working Open O instead.

**The empty parts**
1. Keep every part on the page, quieter (lighter dashes). Still a form, and still too tall for 1440×900.
2. **Only what's written and what's being asked are on the page; the rest wait in one "Still to talk about" list** (chosen), headings only, in the room's own tint.
3. Collapse empties into a count ("5 more"). Hides what's coming, which a first meeting should show.

## Choice
2, 2 and 2.
- `orbPosition` reports `charter` (with `focus`) and `text` (text, question, agenda, slide and decision boards) as stage kinds; `orbView` sets `local` to `part:<field>` (`charterLocal`: role and step share `part:role`; nothing asked or an odd value is `board`, the charter's title), or `board` for a text board. A decision card up still wins.
- `OrbStage.localTarget` turns a `part:` anchor into a loop target with the card's own radius and the seat's centre as `perch`; `board` is a `near` target with `quiet: true` (no spotlight, so a board's words aren't dimmed). The actor sits on a `perch` when one is given. The overlay re-measures on scroll, `transitionend` and `animationend` in the stage, since the charter scrolls and its parts settle in.
- The charter (`charterStage` in `src/app/shared/charter-stage.ts`): written parts are paper with a pine tick; the asked part has a pine ring and wash, its question in Fraunces italic with a caret, and the seat; details go two to a row, the asked one across both; the moodboard zone shows only while the look is asked. The eyebrow says how many parts are written. A just-saved part's words arrive one by one (`fillWords`: 55 ms apart, all within 0.9 s), the card settles and the amber dot pops; reduced motion keeps none of it (the orb fades between parts, ADR-029).
- The spotlight on a charter part is softer (12% rather than 26%): the rest of the page is paper the person still reads.
- The role card's cards share the row when they all fit (1440: all six, no fade) and scroll with the next one peeking when they don't (1180, 1024), as the owner asked on Nov 7; the fade shows only while there's more.
- A text board with several lines (the kickoff's standard and how we'll work) is a short list of paper rows on the room's colour instead of one run-on paragraph.
- On a short stage (under 820 px high) the charter's head tightens, and its foot fades when there's more below.
- ui-shots: `meeting-orb-kickoff-*` play the kickoff with the orb (start, a part being asked, mid-walk, after the walk, the look, dark and reduced, the role card, a text board). The mock now says the host's words a sentence at a time, as the app does.

## Why
The kickoff is the first thing anyone sees of a loop, and it's where the orb has the most to show: one question at a time, on a page that fills in. The walk already moves `focus`, so the orb follows the meeting's one position, as ADR-029 requires, without a second source of truth. A seat is cleaner than perching in a gutter, and it says "Claude is asking this" even with the tile. Hiding the empty parts makes the page short enough to fit and makes the asked part the only open question on it.

**Data model:** none. No prompt, tool or `src/core/meeting` change.
