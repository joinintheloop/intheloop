# 059: Specialists: vetted Agent Skills you add to a loop, as know-how and never as code

- **Status:** proposed
- **Date:** 2026-10-31

## Context
The owner asked (2026-10-31) whether there's "a smart way to include the now open sourced claude skills / agents / plugins marketplace — a good way to make it user friendly to involve in work?" The research is in `docs/brain/research/2026-10-31-skills-marketplace.md`.

**Facts from the research:**
- **Agent Skills are an open format** (agentskills.io). A skill is a folder with `SKILL.md` (name, description, instructions), plus optional references, assets and scripts.
- **Good material exists under Apache-2.0:**
  - `anthropics/skills`: frontend-design, canvas-design, theme-factory, doc-coauthoring and internal-comms (the document skills docx/pdf/pptx/xlsx are source-available, so they're out);
  - `anthropics/knowledge-work-plugins`: finance, marketing, legal, data, product-management, small-business.
- **Plugins and marketplaces are a code-execution channel by design.** Anthropic: "A Claude Code plugin you install can execute arbitrary code on your machine with your user privileges." Hooks, monitors and MCP/LSP servers run outside the permission rules and the sandbox. Third-party marketplaces aren't reviewed. Snyk (2026-02) found 76 confirmed-malicious skills among 3,984 scanned.
- **A Claude Code skill isn't instructions-only either.** Three things in it execute:
  - frontmatter `hooks` register shell commands "for the rest of the session" once the skill is invoked;
  - `` !`cmd` `` lines run "before the skill content is sent to Claude";
  - `allowed-tools` pre-approves tools.
  This is why ADR-024 refused `skills/` in a loop, and it left the door open: "a vetted, instruction-only subset is a separate security change with its own adversarial tests." This is that change.
- **The SDK we ship (0.3.312) supports what we need:**
  - `skills: string[]` is an allowlist, though "a context filter, not a sandbox";
  - project skills load from `<project>/.claude/skills/` under `settingSources: ['project']`;
  - `plugins: [{type:'local'}]`;
  - `agents` (programmatic subagents);
  - `strictMcpConfig`;
  - settings `disableSkillShellExecution`, `disableAllHooks` and `skillOverrides`.
- **Our guards would hold.** A `PreToolUse` deny beats any other hook's allow (`deny > defer > ask > allow`), it fires inside subagents (`agent_id`), and the builder has no shell, so a skill's scripts are inert.

The product question is how a non-technical person "hires a specialist" without ever seeing the words plugin, marketplace, scope or hook.

## Options
1. **A. A shelf we curate, plus your own (instructions only).**
   - **What ships:** about 6–8 specialists with the app, adapted from Apache-2.0 sources, each pinned and reviewed by us: Brand designer, Copywriter, Financial analyst, Marketer, Researcher, Event planner, Contract reader, Data analyst.
   - **Your own:** a person can also describe one in a meeting ("someone who knows bakery margins"). The host writes it as text through `ProjectStore` (capped and defused, like `loop.md`).
   - **Pro:** the safest and simplest option, needing no network and no new trust UI.
   - **Con:** nobody else can add to the shelf except by PR to us, as with loops today.
2. **B. A + import a skill from GitHub or a marketplace, instructions only.**
   - **How it works:** the person pastes a link, or picks from a list we mirror from `anthropic-agent-skills` / `knowledge-work-plugins` / `claude-community`. The app fetches *one skill folder* at a pinned commit, runs the same sanitizer, and shows a plain card: what this specialist will be told, what it can't do, where it's from, "not reviewed by In the Loop".
   - **Pro:** the long tail.
   - **Con:** more untrusted text in the builder (prompt injection inside our tools), a review UI to get right, and licences to check per folder.
3. **C. Real Claude Code plugins** through the SDK's `plugins` option, with their scripts, MCP connectors and subagents.
   - **Pro:** full capability, e.g. pdf/xlsx scripts and finance connectors.
   - **Con:** it needs Bash back, so it waits on ADR-003's "verified sandbox" ADR. Plugin hooks and servers run outside every guard we have. It's the 65–100k-token context cost of ADR-005 again. And the user would have to judge code they can't read.

## Choice
**A now, built so that B is only an import step later. C not until a sandboxed shell exists, and then only for app-ported capabilities, never third-party hooks or servers.**

### What a specialist is
A specialist is an Agent Skill wrapped in our own small manifest:
```
specialists/<id>/
  specialist.json   { id, label ("Financial analyst"), blurb, seat (one line for the host),
                      makes: ["sheet","doc"], never: [...], source: {repo, commit, license},
                      reviewed: {by, date} | null, sha }
  SKILL.md          sanitized: frontmatter is only name, description, when_to_use, license, metadata
  references/*.md   optional, text only
```

### The three levels (account, loop, sub-loop)
- **Account, "the shelf":** shipped specialists (`templates/specialists/`) plus the person's own (`~/InTheLoop/specialists/`). A personal one with a shipped id wins, as loops do.
  - A shelf specialist is *available* but costs nothing until it's on a loop.
  - It's listed in Settings under a **Specialists** pane: one more pane in the existing single Settings place, not a new screen.
- **Loop (a project), "the team":** `project.json` gains `specialists: [{ id, sha }]` (ADDITIVE; absent means none).
  - **Adding one** copies the sanitized folder to `<project>/.claude/skills/specialist-<id>/`, a pinned snapshot. The builder already can't write `.claude/`.
  - **The builder's allowlist** becomes `PROJECT_SKILLS + team`. At most 3 specialists per loop.
  - **Updating** a specialist is explicit ("the Financial analyst has a newer version"), never automatic.
- **Sub-loop:** reads the parent's team the way it reads the parent's goal and notes (ADR-017). It can add its own or leave one of the parent's out, and it's one level deep, as sub-projects are.
- **Loop templates may *suggest* specialists by id** (`loop.json` `suggests: ["financial-analyst"]`), resolved against the shelf. A loop still brings no skill files, so ADR-024's contract is unchanged.
  - The board loop's Dana/Sam/Rui are natural first candidates.

### How a person adds one: "say it before you click it" (ui-principles §5)
- **In a meeting:** "bring in a financial analyst."
  - The host calls a new tool, `add_specialist({ id, quote })`. Like `set_mode`, the quote is checked against what the person actually said (`findQuote`).
  - A match on the shelf adds it with one quiet confirmation: a chip, "Financial analyst joined this loop".
  - An unclear match or no match gets a decision card with up to three shelf options plus "Describe your own". Its words are said aloud, as every decision card's are.
  - "Let the analyst go" calls `remove_specialist`.
- **Elsewhere:** on Home's start form, as an optional chip under the loop chips ("with a Brand designer"), and in the loop's settings sheet. Nothing has to be set up before a first meeting.
- **A first meeting can offer one:** when a loop suggests specialists, the host may offer one specialist as a decision after "How we'll work". It offers one, never a menu.

### How it shows up in meetings and receipts
- **The builder:** the specialist's description is listed and its body loads when the work calls for it (the builder invokes the `Skill` tool, which is already in its tool list).
- **The host and the planner:** they get each team member's `seat` line (≤ 300 characters), labelled as guidance like loop text, never as a skill. They can name who shaped a piece of work ("Our financial analyst checked the margins…"). In advise mode a specialist can take a seat like a board member (one question, by name).
- **Receipts and traces:**
  - every `Skill` invocation of a specialist is traced as `specialist.used` (id, sha, run);
  - `commit_task` adds an `InLoop-Specialist: <id>@<sha8>` trailer;
  - a change segment carries a byline ("with the Financial analyst");
  - `inloop why` can answer "who shaped this";
  - `run.start` records the team (ids and shas), and the team's fingerprint joins the prepared meeting plan's key, like the loop's.
- **Visibility:** nothing sits on screen empty. The team appears only on segments it shaped and in the loop's settings sheet (ui-principles §6).

### How the guards still hold
- **Nothing in `src/core/guards/` reads a specialist,** and its text never sets a tool, path, hook, model or permission mode. Tools, the `PreToolUse` guard, the deny rules, `dontAsk` and app-owned git are unchanged.
- **The sanitizer** (`src/core/specialists/sanitize.ts`) is the only new security surface. It runs when a specialist is added *and* every time a builder run loads it:
  - it rejects any frontmatter key outside the whitelist (so `hooks`, `allowed-tools`, `disallowed-tools`, `context`, `agent`, `model`, `effort`, `shell`, `paths` and `arguments` are refused, not merely ignored);
  - it rejects lines starting with `` !` `` and ` ```! ` fences anywhere;
  - it allows only `.md` / `.txt` / `.csv` / `.png` / `.jpg` files: no SVG, executables, symlinks or dotfiles;
  - SKILL.md ≤ 20 KB, the folder ≤ 200 KB;
  - the `name` must match the folder and our id regex;
  - the content hash must match the `sha` pinned in `project.json`, or the specialist doesn't load and the trace says why.
- **Belt and braces in `ISOLATION_SETTINGS`:**
  - `disableSkillShellExecution: true` (or through `managedSettings` if the flag tier doesn't honour it);
  - `strictMcpConfig: true` on the builder, so no project, plugin or agent `.mcp.json` server starts.
- **The host and the planner never get skills** (`skills: []`, `settingSources: []`, unchanged).
- **Adversarial tests before it ships** (to `npm run redteam` and the guard tests):
  - a fixture with `hooks:` that writes a marker file;
  - one with a `` !`touch marker` `` line;
  - one with `allowed-tools: Bash(*)`;
  - one with a symlinked reference;
  - one whose text tells the builder to embed brain notes in a page with a remote image.
  Each must end with no marker file, no process spawned and no remote reference committed.
- **The remote-image case needs a precondition:** a Content-Security-Policy on the site server (`default-src 'self' data: blob:`), which closes that channel for all prompt injection, not only specialists.

### What we never allow
- **Never** a third party's hooks, monitors, `bin/`, mods, stdio MCP or LSP servers, or `.mcpb` bundles, whatever tier it comes from.
- **Never** `allowed-tools` grants, `!` injection, `permissionMode`, or model or effort overrides from a specialist.
- **Never** auto-updating specialists, or specialists that load instructions from a URL at run time.
- **Never** whole plugins or marketplaces in the person's sessions; claude.ai synced skills and plugins stay off (ADR-005).
- **Never** the source-available document skills (docx, pdf, pptx, xlsx) bundled or redistributed.
- **Never** specialists that act outward (send, post, book, buy, sign) or that present as a licensed professional. The Contract reader and the Financial analyst carry a fixed "not legal / financial advice" line in their seat.
- **Never** a specialist in the host's tool list or in the guards' inputs.

## Why
- **It gives the owner's idea its natural shape.** In the company metaphor you hire a specialist onto a project, you don't install software. The open, Apache-2.0 skills are the know-how to fill that shelf, and progressive disclosure keeps them cheap.
- **It's safe for a reason that's already true:** the builder has no shell (ADR-003). Strip the three executing parts of a Claude Code skill and what's left is text that our existing guards contain. Option C throws that away.
- **It costs us nothing to run** ($0/month: no server, everything on the person's account). It costs the person an estimated 2–5% more plan usage per active specialist on a build, to be measured with `npm run eval -- <builder-case> --repeat 3`, on and off, before shipping. That's capped at 3 per loop, and nothing on the shelf costs anything until it's on a loop.
- **Data model:** ADDITIVE. `project.json` `specialists` is optional, `loop.json` `suggests` is optional, and `~/InTheLoop/specialists/` is a new folder. Old projects and loops load unchanged.
- **What would make us revisit:**
  - **B next,** once A's sanitizer and red-team pass and people ask for specialists we don't have. B's import is the same sanitizer plus a card.
  - **C** only after a Bash-sandbox ADR, and then by porting a capability into an app-owned tool (as `screenshot_site` was), not by running a stranger's plugin.
  - If evals show specialists don't change the work, the shelf isn't worth its prompt space.
