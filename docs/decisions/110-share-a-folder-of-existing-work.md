# 110: Share a folder of existing work with a loop: picked on the Mac, read only, kept on this Mac

- **Status:** accepted
- **Date:** 2026-11-10
- **Works with:** ADR-003 (guards in the PreToolUse hook), ADR-056 (read-only roots), ADR-064 (past work), ADR-091 (shared loops), ADR-093 (background jobs)

## Context
The owner (Nov 10): "make a far easier UI to give access to a specific folder, including with Claude helping", and the direction behind it: "BIG GOAL will be to take any existing work and put it into 'in the loop'."

Until now a loop's Claude could read only the loop's own folder and the moodboards' pictures. A loop made from past work (ADR-064) was drafted from capped notes about a folder, then told "that folder is theirs: read only", but nothing let it read the folder. There was no way to point a loop at a folder at all.

## Options and choices

**What sharing gives.** (A) Read only: Claude reads the folder and copies what it needs into the loop's own work. (B) Read and write in place: Claude edits the person's files where they are. (C) Import: copy the whole folder into the loop. **A.** A loop's builder commits and reverts inside the loop; writing into someone's Documents has no undo, and a copy of a large folder goes stale the day it's made. B is the follow-up for "keep working on my existing site where it is", and needs its own answer for undo.

**Who can read it.** The builder (Read, Glob, Grep) and the meeting's background worker (`look_into`). The host has no file tools and gets none: it's told which folders are shared and what's at their top level, and hands questions to Claude. A third-party host isn't told the paths.

**How a folder is chosen.** (A) The Mac's own folder picker (`NSOpenPanel`), opened by the shell; the path goes shell to service (`folders:choose` becomes `folders:add`) and never comes from the page, a typed box or the phone. (B) A path box. (C) Drag and drop. **A.** A picker is what people know, it can't be mistyped, and a path that only the shell supplies can't be forged by a page or a paired phone (`folders:*` isn't a phone method; the card's answer carries `given`, never a path).

**Where it lives.** The loop's page gets one card, "Your folders": Add a folder…, and Stop sharing on each. In a meeting, the host's `ask_for_folder` puts up a card ("Share a folder with Claude?" with what for, Choose a folder…, Not now). Saying "sure" leaves the card up while they look; other words take it down like any card. On the phone there's no picker, so the tool tells the host to point at the loop's page. No new screen and no dialog of ours.

**What may be shared.** A folder inside the home folder, or a folder on another drive. Refused in plain words: the home folder itself or anything above it, hidden folders, `~/Library`, system folders, In the Loop's own folder, a whole drive. A folder inside one already shared adds nothing; a wider one replaces those inside it.

**Checked every time, not once.** Each saved folder goes through the same check whenever an agent is about to get it, and must still be exactly the folder that was shared: one swapped for a link to somewhere else, or written into the file by hand, is skipped. Comparisons ignore case, because a Mac's disk does ("~/library" is the Library). A folder whose path has `( ) [ ] { } * ? !` or a backslash is refused for now: the SDK's deny rules read those as patterns, so its secrets couldn't be kept from a search. The shell refuses `folders:add` from the page; only its own picker calls it. (All four from the Codex review of #139.)

**What stays closed inside a shared folder.** `.git`, `.env*`, `.ssh`/`.aws`/`.gnupg`/`.kube`/`.docker`, `.npmrc`/`.netrc`/`.pgpass`, `id_rsa*` and friends, `*.pem`/`*.p12`/`*.pfx`/keychains. Twice: the hook refuses a Read by name, and SDK deny rules cover a Grep or Glob that never names the file. `Edit(<folder>/**)` is denied too. (`*.key` is left readable: it's Keynote.)

**Where it's kept.** `<loop>/.inloop/folders.json`, not `project.json`. `project.json` travels to the other Mac in a shared loop (ADR-091); a path on this Mac means nothing there and isn't ours to hand over. `.inloop/` stays on this Mac and no agent reads it.

**Past work.** A loop made from past work does not get its folder shared automatically: that screen promised a small, listed read, and a whole repository is more than was agreed to. The loop's page offers it.

## Why
- Existing work is where most people start. Without a way in, "bring your work" meant pasting.
- Read only keeps the promise simple enough to say on the button: Claude can read it, and never changes anything in it.
- Claude asking at the moment the folder comes up ("it's all in my old site folder") is the easy path; the card is one click to the picker.

## Consequences
- **Data model (ADDITIVE).** `<loop>/.inloop/folders.json`: `[{ path, at, via: 'picker' | 'meeting' | 'past-work' }]`, per Mac. `Ask` gains `{ kind: 'folder', what }` and `Answer` `{ kind: 'folder', given }`; the iPhone ignores an ask kind it doesn't know. The trace gains `folder.asked` (counts, never a path). `InLoopApi.folders` is optional (the Electron shell has no picker).
- The moodboards' read roots get the same in-folder secret rules; nothing there matched them.
- macOS may ask once to let In the Loop see Documents or Desktop when Claude first reads there.
- **Not done yet (BACKLOG):** a new loop started straight from any folder; writing in place; sharing from the phone; a folder that moved is shown as "can't be found" and has to be added again.
