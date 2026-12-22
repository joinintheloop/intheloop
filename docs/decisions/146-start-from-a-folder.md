# 146: Start a loop from any folder: look, read a little, draft, then meet

- **Status:** accepted
- **Date:** 2026-12-22
- **Works with:** ADR-055 (the kickoff), ADR-064 (past work), ADR-065 (starting points), ADR-104 (the New loop sheet), ADR-105 (prepared words), ADR-110 (shared folders)

## Context
The owner's direction (Nov 10): "BIG GOAL will be to take any existing work and put it into 'in the loop'." Past work (ADR-064) does that for folders Claude Code has worked in, and shared folders (ADR-110) let a loop that already exists read one. Someone with a folder of Word files and spreadsheets had neither: they had to describe their work from nothing, meet, and share the folder afterwards, and the first meeting still asked "What are we working on?"

## Options and choices

**Where it starts.** (A) A card in the gallery behind More ways to start. (B) A row on the New loop sheet's first screen, under the box. **B.** It's the most common reason to have something to work on, and ADR-104 only moved templates out of the way. It adds one row to the sheet and the empty Home, and nothing anywhere else.

**When it reads.** (A) Straight after the folder is picked. (B) After one look at what's in it. **B.** Picking a folder in a window isn't agreeing to send its words to Claude. The look uses names and sizes only, and says how many files Claude would open, that the words go to Claude on their account, that names and text that look like passwords or keys are left out, that nothing in the folder changes, and that the loop's Claude can read the whole folder once they start.

**How much is read.** The start of at most 24 files, 3,000 characters each, 40,000 in all, chosen by telling names (README, brief, plan), how recent they are and how near the top, with a limit for each kind. The cheap past-work model gets those and up to 150 file names in one turn with no tools. Reading more would cost more and wouldn't make a better first page; the loop can read the rest later.

**Which files.** Text, code, web pages, CSV, Word, PowerPoint, Excel and OpenDocument, plus PDF, RTF and old Word files. (A) Add libraries for these. (B) A small zip reader here, and macOS's own `textutil` and PDFKit in a process of their own. **B.** A draft needs words, not layout, and a parser for untrusted files is a large thing to add for that. Pictures, Pages, Numbers and Keynote files count by name only.

**What the person gets.** A draft they can edit: a name, the charter's parts the files support, and two to four agenda items. They can drop it all. What they keep is saved as a charter draft ("Drafted from your folder…, check it"), never as their own words: a loop's description counts as something they said (ADR-042), and this is something Claude said.

**What the first meeting says.** The opening's words come from code and the draft they saw: "I read some of your folder… Here's what I took it to be… What do you want to do with it next?" The answer is saved as the goals. The agenda items follow as parts of their own, in place of the loop's stock questions. With no draft it says it has the folder and asks what it is.

**When something is wrong.** Nothing on the way blocks the start. An empty folder, only pictures, macOS saying no, Claude signed out, offline or out of plan: each says so in a line, and Start makes the loop with the folder shared.

**A whole Desktop, Documents or Downloads.** It can be picked, since some people do keep one piece of work there, but the sheet says so and its main button is Choose a folder inside it. Read it anyway is the quiet one. The home folder, a whole drive and In the Loop's own folder are refused.

**Folders in cloud drives.** ADR-110 refused everything in `~/Library`, which is where iCloud Drive, Dropbox, Google Drive and OneDrive folders really are, so a folder many people keep their work in was refused as "other apps' data". A folder inside one of those drives may now be shared, here and in Your folders. The drive itself, other apps' iCloud folders and the rest of the Library stay refused.

## How it stays safe
- **The page never has a path it can use.** The Mac shell's folder window gives the path to the service (`folderstart:pick`, refused from the page, not a phone method) and the page gets an id.
- **ADR-110's check runs at the pick, before reading and before the loop is made.** A folder swapped for a link in between is refused.
- **Links are never followed.** Every file opened must really be inside the folder. The name rules are checked again on the resolved path, and the open file must be the same one the look saw (device and inode), so nothing swapped in between is read. macOS's tools get its bytes, not its path.
- **Nothing is downloaded.** A file with a size but nothing on the disk is only in the cloud; opening it would fetch it, so it's counted and left.
- **Slow disks.** Everything is asynchronous with a limit per folder, per file and overall, and Cancel stops it. The first folder's limit is long, because macOS may be asking for permission.
- **Secrets.** Names that say password, key or recovery code are never opened or named to Claude; a sheet or a table with a password heading anywhere in what was read leaves the whole file out; the rest goes through ADR-064's redaction before it's cut.
- **Hostile text.** Words from files are fenced as data with their angle brackets swapped, the model has no tools, its answer is capped to known parts, and the person reads the draft before anything uses it. Redaction and fencing lower the risk; they can't promise that no private detail or odd sentence gets through, which is why the person sees the draft.
- **A receipt.** Every file opened goes in the past-work read log, also when the person cancels.

## Data model
ADDITIVE. `project.json` `startedFrom` (kind `past-work`) gains optional `via: 'folder'`, `name` and `agenda`. It holds the folder's name and not its path, because that file travels in a shared loop; the path is only in `.inloop/folders.json`. Older apps and the phone read it as past work.

## Consequences
- Moving a folder's work into the loop, and Claude editing files where they are, are still not here (ADR-110's option B).
- The Electron shell has no folder window, so the row doesn't show there.
- The draft comes from a sample of the files, so it can miss what matters. The meeting asks what they want next rather than assuming.

**Revisit when** people start from folders of Pages or scanned PDFs often enough that names alone make poor drafts, or when working in place gets its undo.
