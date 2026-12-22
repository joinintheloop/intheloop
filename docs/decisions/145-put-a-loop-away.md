# 145: Putting a loop away, and moving a meeting, outside a meeting

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-010 (calendar invites), ADR-017 (loops inside loops), ADR-087 (a loop's page), ADR-091 (shared loops)

## Context
A loop could be made but never put away: the only way was to find its folder in Finder. A booked meeting could only be moved by asking Claude in another meeting, and a missed one just stayed missed. The owner decided the shape: Archive and Delete in the loop page's menu, archive undoable, delete never touching the person's own folders, and changing or cancelling a booking from the loop's page.

## Choices

### Archived is a mark on this Mac, not a field in the loop
`.inloop/archived.json`, beside the loop's other private files. A field in `project.json` was the obvious alternative, but a shared loop syncs that file, so one person tidying their Home would archive the loop for everyone. It would also need a commit, and the plan prepared for the next meeting is thrown away when the last commit changes. A mark that can't be read still counts as archived. Moving the folder to an archive folder was the other option: every absolute path to it (runs, links, the window's state) would break.

### One helper lists loops
`src/core/project/loop-folders.ts`. Nine places read the loops folder themselves. They now ask the helper, which leaves archived loops out unless told otherwise, and `openProject` refuses an archived loop by default, so a path nobody thought of fails with "Restore it from Archived on Home" rather than working on a loop the person put away.

### Archiving stops what the loop had going
- Its next meeting is cancelled, and restoring books it again if the time is still ahead and nothing else was booked. If cancelling fails, the loop is still archived and nothing says the meeting was cancelled. A shared loop's meeting stays, since the others may still come, and this Mac stops syncing it.
- A running build stops and is still owed: restoring picks it up. So does a build waiting for the usage limit.
- Loops inside it stand on their own on Home, and keep reading its notes. Restoring puts them back under it.

### Delete is a move to the Trash, or nothing
- The app never removes the folder itself. If the Trash can't take it, the loop stays and the app says why.
- Only a real folder directly in the loops folder, with a real `plan.md`, never through a link. Shared folders of the person's own are only recorded paths, so they are never touched.
- Refused during a meeting, and while another copy of the app is working in the loop. This app's own build is stopped first.
- Answers still being looked up for it are stopped only once the folder has gone, so a Trash that refuses costs nothing.
- The question names the loop, what goes, what stays, and offers Archive instead.
- Loops inside it stay, and their `parent` is cleared, so a later loop of the same name doesn't adopt them. Put Back in Finder brings the loop back, but not those links.
- A shared loop: only this Mac's copy goes.

### The builder's lock is held while a loop is put away
Archive and Delete hold `.inloop/builder.lock`, the one a build, a put-back and late answers already take, so no other copy of the app can start one until they finish. With the lock held they look for another copy's meeting again, at the last moment. The archive mark is written under the store's lock, which a starting meeting now records itself under too, and a meeting or build that was getting ready refuses when it finds the mark.

What is left:
- **Delete against a meeting starting in another copy.** Meetings don't take the builder's lock, and the store's lock can't be held through the Trash move (it goes stale after ten seconds, and the move isn't ours to time). A meeting another copy records between the last look and the end of the move, normally under a second, isn't seen: its loop is in the Trash, whole, and that meeting may leave a small folder without a plan behind, which isn't listed as a loop.
- **The lock file itself.** It is created and then given its owner's number, so another process reading it between the two would take it for abandoned. That was so for builds already.
- **Put Back.** The lock goes to the Trash inside the folder. Put back while this app is still open, the loop looks busy to another copy (not to this one) until this app quits.

### A booking is read and changed in one step
Moving and cancelling look at the booking and write it inside the store's lock, so one that a meeting just fulfilled can't come back. Both are refused while another copy is in the loop's meeting. Undo, and a new time for a missed meeting, are refused once something else is booked: a stale note must not cancel a newer meeting.

### A moved meeting is the same calendar event
Moving keeps the meeting's id, so the invite has the same UID with a higher SEQUENCE. Cancelling writes the invite again as `METHOD:CANCEL`. A deleted loop's cancellation is kept in `.calendar/` in the loops folder, since its own folder is gone. The person opens the file from the note that says what happened: the app has no access to their calendar and doesn't ask for any. An event added by the Google link can't be reached at all, so the app says to change it there.

## What it costs
- After a move or a cancel, the calendar follows only once the person clicks.
- A new loop with an archived loop's name gets a folder ending in `-2`. Its title is unchanged.
- Meetings of an archived loop don't show in the trace viewer or the host report until it's restored.
- The iPhone has no Archive or Delete. Its lists leave archived loops out.
