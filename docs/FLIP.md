# Flip day: making the repository public

The ordered steps for the day the owner makes this repository public. Each step says who does it (**owner** or **agent**), the exact command, and the check that proves it worked. Nothing here has been run yet. Read [`docs/public-readiness-audit.md`](public-readiness-audit.md) and [`docs/PUBLIC-RELEASE.md`](PUBLIC-RELEASE.md) first.

Run the commands from a clean checkout of `main` on the owner's Mac, after setting:

```bash
OLD=jackinthesandbox/intheloop
NEW=joinintheloop/intheloop
ARCHIVE=jackinthesandbox/intheloop-archive   # private, already exists
```

## 0. Pick how history goes public (owner, 10 minutes)

Nothing secret is only in history, but a few personal things are (the audit's "History" section). Two ways:

- **A. Transfer as is** (keeps every issue, pull request, review and link). Before the flip: close pull request #164 unmerged (it is still open, and Support won't purge an open pull request's refs), then ask GitHub Support to remove its refs (support.github.com, "Remove sensitive data", naming `refs/pull/164/head` and `refs/pull/164/merge`; a few days), and delete old revisions of issue #186 and pull request #142 bodies in the web UI (each body's "edited" menu, "Delete revision"). What stays public on this path: the old wording of every reworded line and the whole old `docs/brain/owner-notes.md`, in old commits and in pull request #213's diff; the owner's full name as author on 40 commits on `main` and 58 on other refs, and in one `Co-authored-by` line on `main`; the bodies of #66, #136, #163, #210 and #211 (the audit's "History" section) unless edited and their revisions deleted.
- **B. Fresh-history export into the new organisation.** A new repository gets `main` only, with the reworded lines and author names rewritten in every commit and commit message; this repository stays private as the archive. What it loses in public: every pull request page, review and comment (the Codex reviews included), closed issues, other branches, and every commit id, so ids quoted in docs and old links no longer match. Open issues move with `gh issue transfer`; pull request pages, reviews and comments stay in the archive, and "(#123)" in old commit titles is rewritten to "(old PR 123)" so GitHub can't link it to a new, unrelated issue. The steps are in "Path B" at the end.

**Check:** the choice is written in `docs/PUBLIC-RELEASE.md` before step 1.

## 1. Pre-flight (agent)

```bash
git switch main && git pull --ff-only
npm ci && npm run check; echo "exit=$?"            # must print exit=0
gitleaks git --log-opts="--all" --redact .          # every finding must be a known fixture (audit, "Secrets")
git grep -n -i -E '/Users/[a-z]+/|@gmail\.com|workers\.dev' -- . ':!web'   # only the lines the audit keeps
```

**Check:** exit 0, no new gitleaks finding, and no new hits.

## 2. Archive every branch before deleting any (agent)

The private archive repository already exists. Copy all branches of this repository into it under `intheloop/`, so any deletion later can be undone:

```bash
M="$TMPDIR/intheloop-mirror.git"
git clone --mirror "https://github.com/$OLD.git" "$M" \
  && git -C "$M" push "https://github.com/$ARCHIVE.git" 'refs/heads/*:refs/heads/intheloop/*' \
  && echo archived
```

**Check:** it printed `archived`, and every branch is in the archive at the same commit. This must print nothing:

```bash
diff <(git ls-remote --heads origin | sed 's#refs/heads/#refs/heads/intheloop/#' | sort) \
     <(git ls-remote --heads "https://github.com/$ARCHIVE.git" 'refs/heads/intheloop/*' | sort)
```

Only then `rm -rf "$M"`. The shell never left the checkout, so step 3's `origin` is this repository.

## 3. Delete merged branches (agent)

Only branches whose pull request was merged **and** whose tip is still the merged head. Squash merges mean `git branch --merged` can't tell, so this asks GitHub:

```bash
# merged pull requests whose head branch lives in this repository (not a fork)
gh pr list -R "$OLD" --state merged --limit 500 \
  --json headRefName,headRefOid,isCrossRepository \
  --jq '.[] | select(.isCrossRepository | not) | "\(.headRefName) \(.headRefOid)"' \
  | sort -u > "$TMPDIR/merged.txt"
git ls-remote --heads origin | while read -r sha ref; do
  b=${ref#refs/heads/}; [ "$b" = main ] && continue
  grep -qxF "$b $sha" "$TMPDIR/merged.txt" && echo "$b $sha"
done > "$TMPDIR/to-delete.txt"
cat "$TMPDIR/to-delete.txt"                                   # dry run: read the list
# only after reading it; the lease refuses a branch whose tip moved since the dry run:
while read -r b sha; do
  git push --force-with-lease="refs/heads/$b:$sha" origin --delete "$b"
done < "$TMPDIR/to-delete.txt"
```

On 2026-12-03 the dry run listed 54 of the 151 branches (below). The other 97 are not deleted by this step:
- 60 belong to pull requests closed without merging. The devlog says most of that work landed through the preview squash (#105); nothing here proves each one. The owner decides whether they go (they are archived in step 2).
- 34 never had a pull request (preview-era branches merged into those squashes); same decision.
- 3 have open pull requests: `brain/2026-W49` (#164: close it unmerged once the hub re-delivers its claims with a no-reply author), `codex-runtime` (#17) and `site-waitlist`.

**Check:** `git ls-remote --heads origin | wc -l` is 151 minus the number deleted, and `main` is still there.

<details><summary>The 54 merged branches on 2026-12-03</summary>

app-design, booking-clock, brain-link, chrome-launch, ci/local-check, devlog-nov4, devlog-nov5, devlog-nov7, devlog-nov8-kickoff, dictation-check, docs/b2-resize, eval-kickoff-words, feat/b10-check-version, feat/b14-open-terminal, feat/b6-limit-retry, feat/b9-open-at-login, fix/b3-key-no-credit, host-fixes, host-lab, host-leads-kickoff, identity-a, ios-today, iphone-hints, keep-private, kickoff-prepared, kickoff-stage, lab-gemini-model, learn-loop-lessons, loop-ideas, loop-landing, loupe, loupe-flicker, mac-window-basics, meeting-polish, mood-filters, more-hosts, native-recovery, new-loop-polish, onboarding-import, orphans-main, phase-walk, plan-2026-10-30, plan-nav, preview-v5, qa-main, ship-ready, simpler-new-loop, site-feedback, site/launch-ready, speak-first, starting-points, tickets-pointer-20261130133435, ui-polish-loading, work-themes-r3

</details>

## 4. The organisation (owner, 5 minutes)

Create `joinintheloop` on github.com (free plan): your avatar › Your organizations › New organization.

**Check:** `gh api orgs/joinintheloop --jq .login` prints `joinintheloop`.

## 5. Transfer the repository (owner, 2 minutes; path A)

Settings › General › Danger Zone › Transfer, new owner `joinintheloop`. Or:

```bash
gh api -X POST "repos/$OLD/transfer" -f new_owner=joinintheloop
```

GitHub redirects the old URLs. For path B, do "Path B" below instead.

**Check:** `gh repo view "$NEW" --json visibility,owner` shows `PRIVATE` and `joinintheloop`, and `git remote set-url origin "https://github.com/$NEW.git" && git fetch` works on this Mac.

## 6. Move the links (agent, the flip PR, ticket #202)

One pull request on `$NEW`, before the visibility change. On path B only, first turn links to old pull requests (which stay in the private archive) into plain text, so they can't point at new, unrelated pull requests:

```bash
# path B only
git grep -l 'jackinthesandbox/intheloop/pull/' | xargs perl -pi -e 's#\[([^\]]*)\]\(https://github\.com/jackinthesandbox/intheloop/pull/\d+\)#$1#g'
```

Then, on either path:

```bash
git grep -l -E 'jackinthesandbox/(intheloop|inloop-)' -- . ':!docs/FLIP.md' \
  | xargs perl -pi -e 's#jackinthesandbox/intheloop(?![-\w])#joinintheloop/intheloop#g; s#jackinthesandbox/inloop-#joinintheloop/inloop-#g'
```

Then by hand: add `"repository": {"type": "git", "url": "git+https://github.com/joinintheloop/intheloop.git"}` to `package.json` (keep `"private": true`); point the README's video links at the domain once it exists; update `CLAUDE.md`'s `live:` line and `BACKLOG.md`. The pattern leaves `intheloop-private` and `intheloop-archive` alone, and skips this file.

**Check:** read the whole diff before merging. Then:

```bash
git grep -n -E 'github\.com/jackinthesandbox/(intheloop|inloop-)([^-a-z]|$)' -- . ':!docs/FLIP.md'   # prints nothing
git grep -n jackinthesandbox -- . ':!docs/FLIP.md'   # only intheloop-private, intheloop-archive, ai-brain,
                                                     # the audit's description of the old names, and
                                                     # PUBLIC-RELEASE's note on the old account
```

`npm run check` exits 0, and the PR is merged.

## 7. Restrict the Firebase client keys (owner, 10 minutes, $0)

Google Cloud console › project `in-the-loop-513121` › APIs & Services › Credentials:
- **The iOS key** (the one in `ios/Resources/GoogleService-Info.plist`): Application restrictions › iOS apps › `com.intheloop.ios`, `com.intheloop.ios.share`, `com.intheloop.ios.widgets`.
- **The key the Mac uses** (in `src/phone/firebase.ts`): it is called from Node, so an app restriction doesn't apply. API restrictions › restrict to Identity Toolkit API, Token Service API and Cloud Firestore API.

**Check:** on the real project, not the emulators (`npm run test:ios-connect` uses emulators and proves nothing here): with the shipped Mac app and the iPhone app, turn on Connect, take the phone off the home Wi-Fi, and send a note from the phone; it reaches the Mac.

## 8. Make it public (owner, 1 minute)

```bash
gh repo edit "$NEW" --visibility public --accept-visibility-change-consequences
```

**Check:** in a private browser window, https://github.com/joinintheloop/intheloop opens and the README shows its picture.

## 9. Security reporting, topics, labels (agent, right after step 8)

```bash
gh api -X PUT "repos/$NEW/private-vulnerability-reporting"
gh repo edit "$NEW" --add-topic macos --add-topic ai --add-topic agents --add-topic claude --add-topic voice --add-topic meetings
gh label create loop -R "$NEW" --color 4a9a86 --description "A loop for templates/loops"
```

**Check:** `gh api "repos/$NEW/private-vulnerability-reporting" --jq .enabled` prints `true`; `gh repo view "$NEW" --json repositoryTopics` lists six topics; the Security tab shows **Report a vulnerability**.

## 10. Discussions and reports (owner, 5 minutes)

Settings › General › Features › Discussions on. Then in Discussions › Categories (the API can't): keep the default **Ideas** (slug `ideas`, open-ended), and create **Show your loop** (slug `show-your-loop`, open-ended) and **Help** (slug `help`, question and answer). Delete the other defaults you don't want. The forms in `.github/DISCUSSION_TEMPLATE/` attach by slug.

Settings › Moderation options › Reported content: accept reports from all users (the Code of Conduct points there).

**Check:** starting a discussion in each category shows its form; the issue chooser shows Bug, Idea and Share a loop.

## 11. Checks on pull requests (agent, optional)

Actions minutes are free on public repositories, so `.github/workflows/check.yml` can run on `pull_request` as well as by hand. Outside contributors then get a check without waiting for the owner's Mac.

**Check:** a pull request shows the `check` job passing.

## 12. The first release (owner builds and signs; agent drafts)

```bash
scripts/package-mac.sh arm64 --notarize inloop        # owner: needs the Developer ID and the notary profile
# the smoke fixtures (scratch/home/crumb, scratch/fakemic.wav) live untracked on the owner's Mac (CLAUDE.md, Commands)
INLOOP_APP="dist-mac/arm64/In the Loop.app" npx tsx scripts/mac-smoke.ts scratch/home/crumb scratch/fakemic.wav
NOTES="$TMPDIR/v0.1.0-notes.md"                       # agent writes it: what it is, what it needs, the known gaps
gh release create v0.1.0 dist-mac/arm64/*.dmg -R "$NEW" --title "In the Loop 0.1.0" --notes-file "$NOTES"
```

Then a small PR: the README's "Get it" section links the release's DMG instead of saying there is no download yet.

**Check:** https://github.com/joinintheloop/intheloop/releases/latest shows the DMG; the README's "Get it" links it; it opens on another Mac without a Gatekeeper warning; Settings › About In the Loop › Check for a newer version opens it.

## 13. The site (agent that owns `web/`)

Remove the `noindex` meta from each page in `web/`, let `web/robots.txt` allow everything, switch links to the domain if it exists, then `web/deploy.sh`.

**Check:** with `SITE=https://joinintheloop.com` (or the workers.dev address until the domain exists), `curl -s "$SITE/" | grep -c noindex` prints 0; `curl -s "$SITE/robots.txt"` allows; the Download button reaches the release.

## 14. The starting points (agent, 10 minutes)

They don't exist on GitHub yet. Create them from `examples/starting-points/` the same day:

```bash
for r in grocery-list event-finder; do
  d=$(mktemp -d)
  cp -R "examples/starting-points/$r/." "$d"
  ( cd "$d" && git init -q && git add . && git commit -qm "Starting point for In the Loop" \
      && gh repo create "joinintheloop/inloop-$r" --public --source . --push )
  rm -rf "$d"
done
```

**Check:** `gh repo view joinintheloop/inloop-grocery-list --json visibility` prints `PUBLIC`, and Starting points › From a link accepts `github.com/joinintheloop/inloop-grocery-list`.

## 15. After (agent)

- Re-run step 1's scans on the public repository.
- Update `docs/PUBLIC-RELEASE.md` (every box ticked with the date) and append to `docs/DEVLOG.md`.

## Path B: a fresh-history export (instead of step 5)

Needs `git filter-repo` (`brew install git-filter-repo`). GitHub only moves issues between repositories with the same owner, so the export is created under the owner's account first and transferred to the organisation after its issues have moved.

1. **Write the two maps** (agent), in a scratch folder outside any checkout, say `$TMPDIR/export-maps/`:
   - `replace.txt`: one `old text==>new text` per line, for every row of the "Passages in the tree" table in the private repo's `launch/public-readiness-detail.md`, plus the history-only lines listed there.
   - `messages.txt`: the same lines, plus one line per `Co-authored-by:` identity to rewrite (the mailmap doesn't touch message trailers; `git log main --format=%B | grep -i co-authored-by | sort -u` lists them), plus `regex:#([0-9]+)==>old PR \1`, so "(#123)" in a commit message becomes "(old PR 123)" and can't link to a new issue.
   - `mailmap.txt`: one line per identity in `git log --all --format='%an <%ae>%n%cn <%ce>' | sort -u`, each mapped to the name the owner chose in `docs/PUBLIC-RELEASE.md` ("Who publishes it") and a no-reply address, for example `In the Loop <19190282+jackinthesandbox@users.noreply.github.com> Any Name <any@address>`. filter-repo applies it to authors and committers.
2. **Export** (agent):

   ```bash
   X="$TMPDIR/export"; MAPS="$TMPDIR/export-maps"
   PUBLIC_NAME="In the Loop"; PUBLIC_EMAIL="19190282+jackinthesandbox@users.noreply.github.com"   # the owner's choice
   git clone --single-branch --branch main "https://github.com/$OLD.git" "$X"
   # the owner's notes leave history entirely (they moved private); the pointer comes back as a new commit
   git -C "$X" filter-repo --path docs/brain/owner-notes.md --invert-paths --force
   git -C "$X" filter-repo --replace-text "$MAPS/replace.txt" --replace-message "$MAPS/messages.txt" \
     --mailmap "$MAPS/mailmap.txt" --force
   git show "origin/main:docs/brain/owner-notes.md" > "$X/docs/brain/owner-notes.md"   # run in the old checkout
   git -C "$X" add docs/brain/owner-notes.md
   # the chosen identity from mailmap.txt, not this Mac's git config
   git -C "$X" -c user.name="$PUBLIC_NAME" -c user.email="$PUBLIC_EMAIL" commit -qm "Owner notes moved to the private repo"
   ```
3. **Scan the export before it goes anywhere** (agent): every check must pass.

   ```bash
   git -C "$X" for-each-ref                                   # only refs/heads/main
   git -C "$X" log --all --format='%an <%ae>%n%cn <%ce>' | sort -u   # only the chosen identity and GitHub's
   sed 's/==>.*//' "$MAPS/replace.txt" > "$MAPS/old.txt"
   git -C "$X" grep -I -i -F -l -f "$MAPS/old.txt" $(git -C "$X" rev-list --all); echo "exit=$?"   # exit=1: no file in any commit matches
   git -C "$X" log --all --format='%B' | grep -i -F -c -f "$MAPS/old.txt"           # 0: no commit message matches
   git -C "$X" log --all --format='%B' | grep -c -E '#[0-9]+'                       # 0: no "#123" left to auto-link
   git -C "$X" log --all --name-only --format= | sort -u > "$MAPS/paths.txt"         # every path ever: read it
   gitleaks git --log-opts="--all" --redact "$X"              # only the known fixtures
   ```
4. **Publish privately and move the issues** (owner runs the create, agent the rest):

   ```bash
   STAGE=jackinthesandbox/intheloop-public
   gh repo create "$STAGE" --private --source "$X" --push
   gh issue list -R "$OLD" --state open --limit 500 --json number --jq '.[].number' \
     | xargs -I{} gh issue transfer {} "$STAGE" -R "$OLD"
   gh api -X POST "repos/$STAGE/transfer" -f new_owner=joinintheloop -f new_name=intheloop
   ```
5. Archive `$OLD` (Settings › Archive) and keep it private. Its pull requests, reviews and closed issues stay there.

The map only catches what it lists. The owner reads `paths.txt` and the audit's kept list before step 4, and says in `docs/PUBLIC-RELEASE.md` that the rest may be public.

**Check:** a fresh clone of `$NEW` passes step 3's checks again; `gh issue list -R "$NEW"` shows the moved issues; `gh repo view "$NEW" --json visibility` is still `PRIVATE`. Then continue at step 6 **in that fresh clone** (`git clone "https://github.com/$NEW.git"`, check `git remote get-url origin` names `$NEW`, then `npm ci`), not in the old checkout, whose `origin` is the archive. The devlog's links to old pull requests will point at the private archive; step 6 can leave them or drop the links.
