# Onboarding from the person's past work with Claude: what's on a Mac, and what can be reached (2026-10-31)

**Question (the owner, 2026-10-31).** "For onboarding the 1st time - use Claude to see what folders and work they have already been doing with Claude as starting point. And ask Claude - based on memories of that person and past work for suggestions (All of this with clear approval and simple explanation). And then use that to build the past work of the user into loops for follow-ups and further work."

**How.** Looked at the shapes of files on the owner's Mac (record types, field names, counts, sizes, timings; never copying content into the repo), read the installed Agent SDK (`@anthropic-ai/claude-agent-sdk` 0.3.312, `sdk.d.ts`), and checked Anthropic's help pages on claude.ai memory. Every fixture and screenshot in the repo is synthetic.

**Short answer.** Claude Code leaves a useful, readable trail on the Mac: which folders it worked in, when, Claude's own memory notes per folder, and a title and last request per session. That's enough to suggest "keep going with this" loops cheaply. claude.ai's memory, chats and projects are **not** on the Mac and **not** reachable through the SDK; the honest route is copy and paste, which the flow offers.

---

## 1. What's on a Mac, and what we use

| Where | What it is | Usable? | Used for |
|---|---|---|---|
| `~/.claude/projects/<slug>/` | One folder per working folder Claude Code ran in. `<slug>` is the path with every non-alphanumeric character turned into `-` (lossy: `/a-b` and `/a/b` collide). | Yes | The folder list (names and file times only) |
| `~/.claude/projects/<slug>/<session>.jsonl` | A session transcript, one JSON object per line. Record types seen: `user`, `assistant`, `attachment`, `system`, `ai-title` (`aiTitle`), `custom-title` (`customTitle`), `last-prompt` (`lastPrompt`), older `summary`, plus many internal ones (`queue-operation`, `api-request`, `file-history-snapshot`, `cost-state`…). User records carry `cwd`, `gitBranch`, `entrypoint`. Files reach tens of MB. | Yes, carefully | A session's title and last request, from 64 KB at each end of the file (128 KB when smaller); the `cwd` from the first 64 KB when history doesn't name the folder |
| `~/.claude/projects/<slug>/memory/*.md` | Claude Code's auto-memory for that folder: an index `MEMORY.md` and topic files, a few KB each. On the owner's Mac 15 of 29 folders had some. | Yes, the richest signal | Read (capped) for the summary, and for ideas if ticked |
| `~/.claude/projects/<slug>/<session>/subagents/` | Subagent transcripts | Not needed | Never read |
| `~/.claude/history.jsonl` | Every prompt typed: `display` (the text), `pastedContents`, `timestamp`, `project` (the folder), `sessionId`. ~900 KB here. | Partly | Only `project` and `timestamp`, to name folders exactly and date them; the typed text is parsed past and dropped, never kept or sent |
| `~/.claude/CLAUDE.md` | The person's global instructions to Claude Code | Yes, opt-in | Ideas, only when ticked |
| `<folder>/CLAUDE.md` | The project's instructions | Yes | The summary (capped); `README.md` when there's no CLAUDE.md |
| `~/.claude/sessions/`, `file-history/`, `shell-snapshots/`, `debug/`… | Runtime state, backups, keys for running sessions | No | Never read |
| `~/Library/Application Support/Claude/` | The Claude desktop app (Electron). `config.json` holds an OAuth token cache (`oauth:tokenCache…`), `IndexedDB/https_claude.ai_0…` is ~20 KB, `claude-code/` holds bundled Claude Code binaries, `local-agent-mode-sessions/` a few Cowork session folders. **No conversations or memory are stored locally**: claude.ai chats live on Anthropic's servers. | No | Never read. The token cache is exactly what must never be touched |

The Claude desktop app's own "Code" sessions write to `~/.claude/projects` like the CLI, so they're covered.

**Sizes on the owner's Mac (shapes only):** 235 project folders, 10 GB of transcripts; 29 distinct working folders after folding worktrees and removing the home folder, temp folders and In the Loop's own loops; listing them took 0.3 s, reading one folder within the caps 7 ms. Reading whole transcripts would be slow, mostly tool output, and full of secrets, so we never do.

**Format risk.** The transcript records are Claude Code's internal format, and they have changed (`summary` gave way to `ai-title`). The SDK has `listSessions()` (summary, first prompt, cwd, last modified) that hides this, but it reads every session in every project (0.9 s here) and gives no last request. We parse ourselves, tolerate unknown records, and degrade to "first request" or nothing; a format change makes suggestions thinner, never wrong about the folder. Revisit if `listSessions` grows a per-folder, bounded mode.

## 2. What isn't reachable

- **claude.ai memory, chats and projects through the SDK: no.** The Agent SDK runs Claude Code against the Messages API on the person's account. Nothing in `sdk.d.ts` reads claude.ai memory or projects; the only claude.ai surfaces are connectors (`claudeai-proxy` MCP servers, which In the Loop deliberately disables, ADR-005) and plan usage. The `memory` option in the SDK is agent memory files on disk, not claude.ai memory.
- **On the Mac: no.** The desktop app keeps no conversations locally (above).
- **What's possible instead:**
  1. **Copy and paste (built).** Claude's memory can be viewed and edited in claude.ai's settings ([Anthropic: manage memory](https://support.claude.com/en/articles/12123587-manage-memory), [how memory works](https://support.anthropic.com/en/articles/11817273-how-does-claude-s-memory-work)). Simpler for a non-technical person: ask Claude in the Claude app "Write a short summary of what you remember about me and my work…" and paste the answer. The ideas step offers exactly this, with a Copy button.
  2. **Data export (not built).** claude.ai's Settings › Privacy › Export data emails a ZIP of conversations as JSON (the link expires). Whether memory is in it is reported both ways ([Anthropic](https://support.claude.com/en/articles/12123587-import-and-export-your-memory-from-claude) says memory summaries are; [a third-party guide](https://takeoutday.org/guides/claude-memory-export) says not). Parsing a whole chat history is a bigger privacy and cost question; option C in ADR-064.
  3. **Ask the person (the kickoff already does).** A first meeting asks what they're working on.

## 3. Privacy findings that shaped the design

- **Secrets are everywhere.** Even capped reads of CLAUDE.md and memory files hit a secret on the first folder tried (one hidden by the redactor). Transcripts are worse (pasted keys, `.env` contents in tool output), which is another reason never to read their bodies.
- **macOS privacy prompts.** Reading `~/.claude` raises no prompt. Reading a folder's own CLAUDE.md under `~/Documents`, `~/Desktop` or iCloud Drive makes macOS ask once for that place, as In the Loop. The listing never opens the folders (a test makes one unreadable and still lists it); the folder screen says macOS may ask.
- **In the Loop's own sessions** run in `~/InTheLoop/<loop>` and would otherwise show up as past work; they're excluded, and the summary calls use `persistSession: false` so they leave no transcript at all.

## 4. Cost, measured

One real run on a synthetic Mac (four folders: a bakery website, a garden club, a thesis, dotfiles), Haiku 5.5 on the owner's subscription: **folders $0.0030 (one call, 20 s), ideas $0.0020 (13 s), total $0.005** (a second run with the final prompts: $0.0054; the SDK's estimate; on a plan it's plan usage, not money). Folders go four to a call, two calls at a time, so a full twelve-folder run is about three calls: **about $0.01–0.02 per onboarding**, well under a cent per folder. `npx tsx scripts/past-work-sample.ts` repeats it.

Sources: [Manage memory (Anthropic)](https://support.claude.com/en/articles/12123587-manage-memory), [Import and export your memory (Anthropic)](https://support.claude.com/en/articles/12123587-import-and-export-your-memory-from-claude), [How does Claude's memory work (Anthropic)](https://support.anthropic.com/en/articles/11817273-how-does-claude-s-memory-work), [Claude memory export guide (takeoutday.org)](https://takeoutday.org/guides/claude-memory-export).
