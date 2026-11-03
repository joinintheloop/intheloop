# 031: Meeting views: the work big or the people big

- **Status:** accepted
- **Date:** 2026-10-30

## Context
The meeting had one layout: the stage, a fixed 272px column of tiles, and the side panel. In a
voice meeting the column held two tiles and then nothing (#39 parked a "Now · Next" card there as
a stopgap); at 1180 wide with the panel open it shrank to about 200px. Issue #25 asks for views
like Google Meet's layouts. ui-principles: one control bar with a ⋯ menu, "the stage is the hero",
"people tiles are small and can float, like FaceTime and Around", and settings in one place.

## Options
1. **Meet's four (Auto, Tiled, Spotlight, Sidebar).** Familiar, but with two people and one stage,
   Tiled and Sidebar look nearly the same, and Auto would be Spotlight almost always, because
   something is nearly always on stage here. Four words, two behaviours.
2. **Auto only**, switching by what's on stage. No choice to make, but nobody can ask for the
   people big when they want a conversation, and the layout moving on its own breaks calm.
3. **Two views plus "Hide self-view"**, in a ⋯ menu: the work big (tiles floating over the stage's
   corner) by default, or the people big (stage beside large tiles).
4. **Keep the column, only narrower.** Smallest change, but it still spends a strip of the window
   on mostly nothing.

## Choice
Option 3. The floating tiles snap to the left or right top corner of the stage when dragged; the
bottom corners are left alone because captions, the Next pill and decision cards live there. The
view, self-view and side are remembered in localStorage on this Mac. The layout is CSS over the
same DOM (`view-work` / `view-people` on the room, `float` on the tiles), so no meeting state or
IPC changes. The listen-mode switch and the everyday mic line move into ⋯ → Listening; the Now ·
Next card goes, since the phase rail and the Next pill already say it.

## Why
It's the fewest choices that cover both needs (look at the work, or look at each other), it gives
the stage back its width by default, and it matches the menus people already know from Meet and
Zoom. Revisit if loops gain more people (other agents or humans): then a real tiled grid, and maybe
Auto, earn their place. Also revisit if people often drag tiles away from something a page shows
in its top corner: a bottom position or a minimised strip could join.

## Update, 2026-10-30 (polish wave 2, the owner's calls)
- **People big is removed** (the owner picked option a on "peoplebig"): two dark boxes with an orb
  and a disc earned no place without video or teammates. The code path is deleted, not hidden; a
  Mac that remembered it (`inloop.meetingView = people`) is moved to work big.
- **The tiles go to any of the four corners** (the "tiles" call): your self-view is a small
  FaceTime-style picture in picture, bottom right by default, dragged to the nearest corner on
  release (`snapCorner`). The bottom corners are free now because captions and the Next pill moved
  into a lane under the stage, and decision cards keep out of the tiles' side.
- **Claude's tile depends on where Claude presents.** With the orb presenting a page (the owner's
  new default, built on `orb-default`), Claude has no tile and the work gets the whole stage but
  your self-view's corner; with "Claude in its tile", or where the orb can't present, Claude's tile
  sits with yours in the same corner. (Preview integration, 2026-10-31: the orb's own `orbView`
  decides, so with the orb on Claude has no tile over boards and decision cards either, since #53's
  orb travels over the whole stage; `claudeHasTile` and the localStorage seam were removed.)
