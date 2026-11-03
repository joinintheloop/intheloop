# 091: Shared loops: two Macs, one private GitHub repo, and whoever meets does the work

- **Status:** accepted (a beta, off by default)
- **Date:** 2026-11-02
- **Amends:** ADR-011 (app-owned git: a shared loop's commits say who made them, and are pushed)

## Context
The owner approved two people working on one loop, each on their own Mac: "whichever computer took the meeting then does the work. The other computer just pulls it in. Then make clear in the loop that work was completed on another device with a quick summary meeting option to see the work."

Then, the same day: "Let's have shared loops be a beta feature. Toggle on in settings. Want to launch without it probably".

Every loop is already a folder with its own local git repo (`~/InTheLoop/<name>/`, ADR-011) and no remote. The app runs on each person's Mac while it's open; there's no server of ours, and the cost rule is about $0 in cloud spend.

## Options

### Where a shared loop lives between Macs
- A. **A private GitHub repo the sharer owns.** Each loop is already a git repo, so pushing and pulling it is what git is for. History, merges and "keep the other version" come with it. Private repos and the API are free, and we use no Actions. The other person needs a GitHub account, which is a hurdle for non-technical people. A GitHub App can make the sign-in one code.
- B. **iCloud Drive (a shared folder).** No account beyond Apple's. But iCloud syncs files, not commits: two Macs writing the same folder get "plan 2.md" duplicates. It can't tell us who changed what, or give us an atomic claim. A `.git` folder inside iCloud is known to corrupt, and sharing a folder needs the person to set it up in Finder.
- C. **A relay of our own** (like Connect, ADR-041). This is the best fit for the future teammates-in-a-meeting idea. But it's a service to run, store data on and pay for, and we'd rebuild history and merging ourselves.

### The builder rule
- 1. **A claim in the repo.** `.inloop-shared/builder.json` names the Mac doing the work. A meeting claims it; the other Macs only pull. It goes quiet after two hours without word, and taking over needs the person's yes.
- 2. Both Macs build and merge the results. This doubles plan usage, and the two builds' work conflicts.
- 3. Only the sharer's Mac ever builds. That breaks the owner's rule: whoever meets does the work.

### Sign-in
- a. **A GitHub App with the device flow.** One code to type at github.com/login/device. It asks only for repository Administration (write: create the repo, invite, accept) and Contents (read and write: push and pull), and only on the repos it's installed on. The tokens expire after eight hours and refresh without a client secret, because they came from the device flow.
- b. **An OAuth App with the device flow.** It has no install step, but it needs the `repo` scope, which is full control of every private repo the person has.
- c. **A personal access token** pasted by the person. Too technical.
- d. **Reuse the GitHub CLI's login** (`gh auth token`), when the person has one.

## Choice
**A, 1, and a with d.** It ships as a **beta, off by default**: there's a "Shared loops" switch in Settings › Beta (`config.json` `beta.sharedLoops`).

### Sharing and joining
- **Share with…** (on the loop's page) does these steps in order:
  - Creates a private repo on the sharer's account, named after the loop folder, with the description "In the Loop: <title>". The repo comes first, so a failure there changes nothing here.
  - Commits whatever is pending.
  - Rewrites the loop's history without the private files. Each commit keeps its message, author and dates. The old history stays on this Mac under `refs/inloop/before-share`, never pushed, and this Mac's meeting records are pointed at the new commits.
  - Writes the shared `.gitignore` and `.inloop-shared/members.json`.
  - Pushes `main`, then invites the GitHub username with push access.
- **Join a shared loop** (in the New loop sheet) takes an invitation, a repo the person can reach, or a pasted link: GitHub's invitation link, the repo's URL, `inloop://join?repo=`, or "owner/name". It:
  - accepts the invitation;
  - clones the repo beside Home, then moves it into `<home>/<name>`, so a half-clone never shows up;
  - gives this Mac its own `memory.md`, `preferences.json`, `sessions.json` and `transcripts/`;
  - adds the person to the members and pushes.

### Identity
- Each person's id is their GitHub login. Their name and look are the meeting look they chose (`me.appearance`).
- Commits in a shared loop are authored "Jack (via In the Loop)" with the GitHub noreply address, plus `InLoop-By` and `InLoop-Mac` trailers. This is a hook in `git.ts` that's set only while the beta is on.
- Decisions, feedback, questions and notes get `who=<id>`; answers get `answered_by=`.

### What's shared and what's private
All of it is in `src/core/sharing/files.ts`, with the reason for each file.
- **Shared:** plan.md, charter.md, decisions.md, feedback.md (with `feedback/shots/`), questions.md, loop.md, standard.md, project.json, brain/notes.md, site/, `meetings/*/script.json`, CLAUDE.md, `.claude/skills/`, `.gitignore`, `.inloop/visual/` (the loop's picture) and `.inloop-shared/`.
- **Private:**
  - transcripts/, memory.md and preferences.json;
  - sessions.json: this Mac's bookings, invites, SDK sessions and ratings. "What changed since your last meeting" is per person, which is right;
  - `meetings/*/invite.ics`, runs/, the rest of `.inloop/`, `.env*`, `*.tmp` and `.DS_Store`.
- Private files are kept out three ways:
  - the `.gitignore`, whose root files are anchored (so `site/memory.md` is still work);
  - the history rewrite when the loop is shared;
  - `assertNothingPrivate`, which refuses any push whose new commits ever held a private path. This is a hard test.
- **Per-person notes and feedback:** we kept one file each and tagged every entry with its author. The other option was `feedback/<person>.md`. Items have ids, so the merge is an exact union, and old single-file loops keep working unchanged.

### The builder rule
A meeting claims the builder when it starts, unless another Mac's claim is live (in a meeting or building, and heard from in the last two hours). A claim that has gone quiet still holds: the meeting queues behind it until the person takes it over.
- If another claim is live, this meeting queues (`next`) and is told so. The claim passes to it when that build is done, and its Mac starts building on its next sync.
- The holder pushes after every builder commit. When nothing has been committed for ten minutes, it commits a heartbeat.
- Before building, a Mac pulls, and builds only if it holds the claim. A Mac that finds it was taken over stops after its current commit.
- **Takeover:** after two hours with no word, the other Mac shows "Sam's Mac hasn't finished; take over the work here?". It only takes over on Take over. Nothing happens on its own.
- **Both meeting at once:** the second meeting's host is told "Jack is in a meeting on this loop now" (from that Mac's presence file). Both meetings' decisions are kept, each tagged with who made it, and the second one's work queues.
- **Notes between meetings** on a Mac that doesn't hold the builder don't start a build. They're pushed, and whoever meets next builds them. This is the owner's rule taken literally.

### Sync
- **When:** the app pulls when it opens, every three minutes, before every meeting (waiting at most eight seconds; offline, the meeting goes ahead) and before every build. It pushes after every meeting, every builder commit and every hand-off of the claim.
- **Pushing:** a rejected push pulls (merging) and tries again. We never force.
- **Offline:** an offline Mac keeps working, and its commits wait. The loop says "GitHub can't be reached; it catches up when it can."
- **Merges** are real merges, not rebases, so a version that loses a conflict stays in history. The rules are in `merge.ts`:
  - Item files (decisions, feedback, questions, notes): the exact union by id. An item both Macs changed takes the further status and both sets of attributes.
  - plan.md, charter.md, loop.md and standard.md: Claude merges them in one short call on the plan (the cheap model; trace role `merge`). The result is checked: the plan must still parse, and no task id or charter section may be lost. If the check fails, or the call does, both versions are kept.
  - project.json: per key. A key both Macs changed keeps this Mac's value and is flagged.
  - builder.json: a deterministic merge (below). members.json: the union. Presence files: each Mac's own.
  - site/, the picture and feedback shots: the builder's side, since it did the work after the meeting. The other version stays as the merge's second parent.
  - Anything else, or a file deleted on one side and changed on the other: both versions are kept. The other side's goes to `.inloop-shared/kept/`, and a question goes in questions.md, so the next meeting asks.
- **Claim merges** are deterministic, so both Macs agree:
  - a takeover beats the claim it took over;
  - a live claim beats one that isn't;
  - two live claims: the earlier one wins and the later one queues;
  - neither live: the later one wins.
- One in-process lock per repo (`withRepoLock`) keeps a builder commit and a sync from racing for git's index.

### "Done on Sam's Mac" and the catch-up meeting
- The card is read from git: the commits since this Mac's `seenHead` whose `InLoop-By` is someone else. It shows:
  - a headline: "Jack's Mac finished the work from Tuesday's meeting", or "…is still working on…";
  - a one-line summary: "3 pages changed, a logo, the plan updated";
  - what was built, the other meeting's decisions, and the work it touched.
- It clears on Dismiss and on any meeting here.
- The work library's New badges already follow the person's own last meeting, so the pulled work shows as New.
- **Catch up · 5 min** starts a `catch-up` meeting through the same machinery. Its script is built in code:
  - the overview;
  - each change (a before/after, or the piece itself);
  - "What Jack decided";
  - "What you think".
- A catch-up never fulfils a booked meeting, and its feedback goes into the shared feedback with `who=`. It's a meeting, so the builder rule applies to it like any other.
- **Notification:** a finished card earns one under the build notice's limit: at most one a day per loop, and none on a day its meeting is booked.
- **The iPhone** gets the same card, states and catch-up through additive fields: `LoopSummary.shared`, `HomeSnapshot.sharedLoops`, `sharing:seen`, and `meeting:start`'s `{ kind: 'catch-up' }`. PROTOCOL stays 2.

### The beta switch
- Every entry point checks one flag: the service's `sharedLoopsOn`, and the window's `useBeta()`.
- **Off (the default):**
  - no Share or Join entries and no GitHub sign-in;
  - the service never creates `SharedLoops`, so there are no timers and no network;
  - no files are written to loops;
  - meetings and builds run exactly as before.
- **Turning it off:** sync pauses. Loops that were shared keep their files and remote untouched and show "Shared loop: sync is off (Beta in Settings)". Turning it on again resumes and catches up.
- The feature's code lives in `src/core/sharing/`, `Sharing.tsx` and `sharing-logic.ts`, so a launch build can leave it off, or remove it, at no risk.

## Why
- Git is the right tool for the job. Every loop already is a repo, history and merges are what shared work needs, and "keep the other version in history" is free.
- GitHub costs $0: free private repos and API, and we use no Actions. The only Claude calls are merges of a plan both Macs changed, on the person's plan.
- The claim makes "whoever met does the work" checkable, on any Mac, from files both Macs have. It never takes over without the person.
- A GitHub App is the least privilege GitHub offers for this: two repository permissions, on installed repos only, and short-lived tokens. The `repo` scope of an OAuth App would reach every private repo the person has.

## Costs and limits
- **Registering the app.** Someone (the owner) must register the GitHub App once and put its client id in config (`sharing.githubClientId`, or `INLOOP_GITHUB_CLIENT_ID`). Until then only the GitHub CLI path works.
- **Installing the app.** The sharer must install the app on their account. With "Only select repositories", a new repo is added to the installation when it's created (best effort; not checked against real GitHub).
- **Accounts.** The other person needs a GitHub account. That's the main hurdle for non-technical people, and why it's a beta.
- **No real-time co-presence.** Two meetings run separately, each told about the other. Teammates in one meeting is still on the roadmap.
- **Token storage.** The token lives in the Keychain (`security`, written over stdin so it never shows in `ps`), and reaches git as env-only config.
