# 077: Figtree SemiBold for headings, and "You're the board"

- **Status:** accepted
- **Date:** 2026-11-01

## Context
Two notes from the owner on Nov 1.

On the identity (the lowercase "in the loop" wordmark in Figtree SemiBold, ADR-060): "great, use Figtree SemiBold in more places. And that style of font -- like demo ppts, app, etc. Confirm it is free to use and a good choice for design".

On roles: "I've used board as a way that agent should treat you. If the human is the board, then agent should just do big work and give report. Less check-ins." Until now "board" meant the opposite: a loop type and a role in which Claude voices an advisory board (Dana, Sam, Rui) that questions the person.

**Is Figtree free and a good choice?** Figtree (Erik Kennedy, 2022, Google Fonts) is under the SIL Open Font License 1.1 with no Reserved Font Name: free to use, embed and redistribute in a commercial app and in documents, as long as the font isn't sold on its own and the licence travels with it. The repo already carried `OFL-Figtree.txt` beside every bundled copy (the Mac renderer, `templates/work/fonts`, `web/fonts`); the iPhone now bundles a cut too, with its `OFL-Figtree` asset and a licence page under You › About. As a design choice it is a geometric sans with a large x-height, open apertures and a full weight range (300–900): SemiBold headings read clearly at 20–90px and next to SF on the phone, it has tabular figures for numbers, and it's the wordmark's own face, so titles and the mark match. The one weakness is no true italic, so italic voice stays in Fraunces.

## Options and choices
**Where Figtree SemiBold goes.** (A) Every title and heading: the Mac renderer's `--display` token (screen titles, sheet titles, card titles, the hero, the pickers) becomes Figtree at 600; the iPhone's titles (large titles, card titles, the loop hero, sheets) go through a new `Theme.heading`; the headings of every deck, document and sheet Claude makes are Figtree SemiBold in all four looks. (B) Only the screens' one big title and the decks' titles, leaving card and section titles in Fraunces (two display faces on one screen). (C) Replace Fraunces everywhere, captions and quotes included. **A.**

**The serif.** Fraunces stays, but only as the reading voice: Claude's words (captions, a spoken question, its reading of a moodboard), quoted words (pinned quotes, a brain-dump quote) and, in the paper and night looks of Claude's work, pull quotes and a cover's line in Fraunces italic (a new `--quote` token, `Theme.quote`). It keeps the voice warm and gives the italic Figtree lacks, and it's a different job from titles, so the screen still has one heading face. Option B was all-Figtree work (drop Fraunces from decks: a smaller page, but paper and clean would barely differ); C was keeping serif headings in paper and night (what the owner asked to move away from). A loop that names a serif for its look (Fraunces, Didot…) still gets it for headings, with the lighter serif weights those looks had.

**The iPhone's font.** (A) A static SemiBold cut of the variable font (Latin, 27 KB) as a data asset registered on first use, like Fraunces (`brand/tools/fonts.py --ios-figtree`). (B) The whole variable font in `UIAppFonts` (more weights than we use, 100+ KB). (C) SF Semibold, no bundle (doesn't match the Mac or the wordmark). **A.**

**The old "board" loop and role.** (A) Keep the stored ids (`board` for the loop type and the role) and rename only what people see: "Advisory panel" (the loop's label, the role card's name, "Your advisory panel" as the chip); "board" said aloud no longer picks it, "advisory panel", "panel", "advisory board", "board of directors" and "my board" do. Old loops and projects keep working with no migration. (B) New ids (`panel`) with `board` read as an alias (cleaner names in code, but a protocol and storage alias on the Mac and every phone, for no visible gain). (C) Remove the board loop (it's the one that seats named members; people use it). **A.**

**"You're the board".** (A) A new role, id `ceo` (Claude plays the executive who reports to the board), shown as "You're the board": mode `report`, step `v1` (a finished first version), involvement `taste` (taste and the big calls), rhythm 1. It's real behaviour, not a label: the step size changes the builder's opening line and its plan (keep going to a whole first version), the involvement and a new `## Role: ceo` section in `prompts/roles.md` reach the host, the planner and the builder (take big chunks, decide the small and medium calls and note each, report with receipts, bring at most one or two decisions). Old Macs and phones show it from the line the Mac sends (`catalog.choices.roles`), as they do any role they don't know. (B) A preset that only sets employee + v1 + taste (no role of its own, so the chip and cards can't name it and the prompt can't treat it differently). (C) Make it the default role (a bigger change to everyone's first meeting than the owner asked for). **A**; revisit C once people have used it.

## Data model and protocol
ADDITIVE: a new role id `ceo` in `project.json` `role`; a Mac without it reads it as unknown and falls back to the loop's role. No protocol change (PROTOCOL 2): roles already travel as `{id, label, line}`. No ids renamed.
