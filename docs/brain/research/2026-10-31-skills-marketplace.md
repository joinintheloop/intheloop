# Skills, plugins, subagents and marketplaces: what's open, and can In the Loop use them? (2026-10-31)

**Question (the owner, 2026-10-31).** "Also look into if there is a smart way to include the now open sourced? claude skills / agents / plugins marketplace — a good way to make it user friendly to involve in work?"

**How.** Read Anthropic's docs and repos, the Agent Skills spec, security research from 2026, and the SDK installed here (`@anthropic-ai/claude-agent-sdk` 0.3.312, bundling Claude Code 2.1.312: `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`). Compared all of that with our own contract (ADR-003 guards, ADR-005 isolation, ADR-024 "a loop brings no skills"). Every web source was read on 2026-10-31. Nothing was run against a live session, so the "to verify" items at the end are untested.

**Short answer.** Yes, if we treat a skill as a *specialist's know-how* (text) and never as code. Agent Skills are an open format, and the useful ones are Apache-2.0. Our builder has no shell, so an instructions-only skill is contained by the guards we already have, provided we strip the three things in a skill that execute: frontmatter `hooks`, `!` dynamic-context commands, and `allowed-tools`. Plugins and marketplaces as they ship are code-execution channels, and Anthropic says so. We should curate, not browse. The design is in ADR-059 (proposed).

---

## 1. What is open and available, late 2026

I found no single October 2026 announcement that "open-sourced the marketplace". What's open is a set of pieces released over the last year, listed below. The owner's phrase most likely refers to the `anthropics/skills` repo, the Agent Skills standard and the plugin marketplaces as a group.

### Agent Skills (the open standard)
- **What it is:** a folder with a `SKILL.md` (YAML frontmatter + Markdown instructions), plus optional `scripts/` ("executable code that agents can run"), `references/` and `assets/`. Agents read it by *progressive disclosure*: about 100 tokens of name and description at startup, the full body (under 5,000 tokens recommended) on activation, other files only when the instructions ask for them. ([spec](https://agentskills.io/specification))
- **Spec frontmatter:** `name` (required, ≤64 chars, lowercase-hyphen, must match the folder), `description` (required, ≤1,024), `license`, `compatibility` (≤500), `metadata` (string map), and `allowed-tools`, which is *experimental* and pre-approves tools. ([spec](https://agentskills.io/specification))
- **Governance:** "originally developed by Anthropic, released as an open standard," open to contributions at `github.com/agentskills/agentskills`. The site lists many clients. Third parties name Codex, Cursor and Gemini CLI, which I did not verify. ([agentskills.io](https://agentskills.io/home))

### Anthropic's skills repo, `anthropics/skills`
- **Contents:** 19 skills (algorithmic-art, brand-guidelines, canvas-design, claude-api, doc-coauthoring, docx, frontend-design, internal-comms, mcp-builder, pdf, pptx, skill-creator, slack-gif-creator, theme-factory, web-artifacts-builder, webapp-testing, xlsx, academy-guide, discernment-nudge), plus `spec/` and `template/`. About 186k stars. ([repo](https://github.com/anthropics/skills), [skills/](https://github.com/anthropics/skills/tree/main/skills))
- **Licence:** "Many skills … are open source (Apache 2.0)". The **document skills (docx, pdf, pptx, xlsx) are source-available, not open source.** Licences are per folder (`LICENSE.txt`), so check each one before vendoring. The repo calls its skills "for demonstration and educational purposes only." ([repo README](https://github.com/anthropics/skills))
- **Use as a Claude Code marketplace:** `/plugin marketplace add anthropics/skills`, then `document-skills@anthropic-agent-skills` or `example-skills@anthropic-agent-skills`.

### Knowledge-work plugins, `anthropics/knowledge-work-plugins` (Apache-2.0)
- **The README's table lists 11 plugins:** productivity, sales, customer-support, product-management, marketing, legal, finance, data, enterprise-search, bio-research and cowork-plugin-management. The tree has more (design, human-resources, operations, small-business, partner-built…). A third-party guide dated 2026-10-21 counts 123 entries in the marketplace manifest (17 by Anthropic, 106 from partners), which I did not verify. ([repo](https://github.com/anthropics/knowledge-work-plugins), [ClaudeWorld, 2026-10-21](https://claude-world.com/articles/anthropic-knowledge-work-plugins-overview/))
- **Shape:** each is `.claude-plugin/plugin.json`, `skills/` (domain know-how), `commands/` (e.g. `/finance:reconciliation`) and `.mcp.json` (connectors such as Snowflake, HubSpot, Slack). Built for Cowork, and installable in Claude Code.
- **Relevance:** this is the closest existing thing to "hire a financial analyst / marketer / legal reviewer". The *skills* are the valuable part for us. The connectors assume company data we don't have.

### Claude Code plugins and marketplaces
- **Components** ([manifest reference](https://code.claude.com/docs/en/plugins-reference)):
  - skills and commands;
  - `agents/` (subagents);
  - `hooks/hooks.json`;
  - `.mcp.json` (MCP servers, including `.mcpb` bundles downloaded from a URL);
  - `.lsp.json`;
  - `monitors` (persistent background shell commands);
  - `bin/` (executables put on the Bash tool's PATH);
  - output styles, themes, workflows, `settings.json` (only `agent` and `subagentStatusLine` take effect);
  - `userConfig` (prompted values, with secrets in the keychain).
- **Anthropic's own wording on trust:** "A Claude Code plugin you install can execute arbitrary code on your machine with your user privileges." Hooks, monitors and MCP/LSP servers run *outside* the permission rules and the sandbox: "permission rules and sandbox cover the tool calls Claude makes, not the code a plugin runs by itself." Auto-update can change reviewed files on disk. ([plugin security](https://code.claude.com/docs/en/plugins/security.md))
- **Marketplace tiers** ([Anthropic's marketplaces](https://code.claude.com/docs/en/plugins/anthropic-marketplaces.md), [security](https://code.claude.com/docs/en/plugins/security.md)):
  - **Official** (`claude-plugins-official`, added automatically by interactive Claude Code; browse at claude.com/marketplace). "Most of what it lists comes from partners and other authors." Some entries are marked "Anthropic verified". Other official-tier names include `anthropic-agent-skills`, `knowledge-work-plugins`, `claude-for-financial-services` and `life-sciences`.
  - **Community** (`claude-community`, from `anthropics/claude-plugins-community`): third-party plugins submitted via claude.ai that "passed automated security scanning". The repo is a read-only mirror synced nightly, and nearly every entry is pinned to a commit SHA. ([repo](https://github.com/anthropics/claude-plugins-community))
  - **Third-party:** any GitHub repo with `.claude-plugin/marketplace.json`. "Anthropic doesn't review third-party marketplaces."
  - **Every install shows the same warning:** "Anthropic does not control what MCP servers, files, or other software are included in plugins and cannot verify that they will work as intended or that they won't change."
  - **Aggregators** such as skills.sh and ClawHub host thousands of skills with little or no review (see §3).

### Subagents
- **Definition:** a Markdown file with frontmatter: `name`, `description`, `tools`, `disallowedTools`, `model`, `permissionMode`, `skills` (preloaded in full), `mcpServers`, `hooks`, `memory`, `isolation: worktree`, `maxTurns`, `effort` and more. ([sub-agents](https://code.claude.com/docs/en/sub-agents))
- **Plugin subagents are restricted:** "For security reasons, plugin subagents don't support the `hooks`, `mcpServers`, or `permissionMode` frontmatter fields."
- **Hooks reach subagents:** "Hooks from settings files, managed policy settings, and plugins all apply inside subagents." Our SDK callback hooks see subagent calls too: `BaseHookInput.agent_id` is "present only when the hook fires from within a subagent" (sdk.d.ts).

### MCP servers and registries
- **The official MCP Registry** (`registry.modelcontextprotocol.io`) launched in preview on 2025-09-08, and its API froze at v0.1 on 2025-10-24. I found no GA announcement by late October 2026. It stores *metadata* (`server.json`) and verifies namespace ownership (GitHub OAuth/OIDC, DNS/HTTP). It does not audit server code. ([registry repo](https://github.com/modelcontextprotocol/registry), [preview post](https://blog.modelcontextprotocol.io/posts/2025-09-08-mcp-registry-preview/))
- **Our own stance:** In the Loop already reaches outside tools only through the person's claude.ai connectors, called by the app with no model turn (ADR-022). The builder and host run with connectors off (ADR-005).

### Summary: which of these can run code?

| Thing | Contains | Runs code by itself? |
|---|---|---|
| Skill (spec) | SKILL.md, references, assets, scripts | Scripts only if the agent has a shell |
| Skill (Claude Code) | + frontmatter `hooks`, `allowed-tools`, `context: fork`, `model`, `shell`; `` !`cmd` `` injection | **Yes**: `hooks` register shell commands for the rest of the session once invoked, and `!` lines run *before the model reads the skill* |
| Subagent | prompt + tool list + optional hooks/MCP | Its frontmatter `hooks`/`mcpServers` do (ignored when it comes from a plugin) |
| Plugin | all of the above + hooks.json, MCP/LSP servers, monitors, `bin/`, mods | **Yes**, by design, with the user's privileges |
| MCP server | a process or a URL | stdio servers are processes on the machine |

## 2. What the installed SDK supports (0.3.312 / Claude Code 2.1.312)

From `sdk.d.ts`:
- **`skills?: string[] | 'all'`:** "This is a context filter, not a sandbox: unlisted skills are hidden from the model's listing and rejected by the Skill tool, but their files remain on disk and are reachable via Read/Bash." Plugin skills are named `plugin:skill`.
- **`settingSources?: ('user'|'project'|'local')[]`:** `[]` is isolation mode. `'project'` is required to load CLAUDE.md and `.claude/skills/`. The builder uses `['project']` with `skills: PROJECT_SKILLS` (`src/core/builder/builder.ts`).
- **`plugins?: { type: 'local'; path; skipMcpDiscovery? }[]`:** local folders only. Anything from a marketplace has to be downloaded first. `skipMcpDiscovery` loads a plugin's skills, hooks, agents and commands but not its MCP servers. Plugins can also be added mid-session with `reloadPlugins({ addPlugins })` (≥0.3.301). The init message reports `plugins`, `skills` and `plugin_errors`. ([SDK plugins](https://code.claude.com/docs/en/agent-sdk/plugins))
- **`agents?: Record<string, AgentDefinition>`:** programmatic subagents with `description`, `prompt`, `tools`, `disallowedTools`, `model`, `skills`, `mcpServers`, `maxTurns`, `effort`, `permissionMode`, `memory`, `background`, `omitClaudeMd`. `agent?: string` makes one the main thread.
- **MCP options:** `mcpServers` (stdio, SSE, HTTP or in-process SDK servers) and `strictMcpConfig` ("only use MCP servers passed via the `mcpServers` option … ignoring project `.mcp.json`, user settings, plugins, and on-disk agent frontmatter").
- **Settings relevant here, passable through `settings` or `managedSettings`:**
  - `disableSkillShellExecution` ("Disable inline shell execution in skills and custom slash commands from user, project, or plugin sources");
  - `disableAllHooks` ("hooks defined in settings files and by installed plugins");
  - `allowManagedHooksOnly`;
  - `strictPluginOnlyCustomization`;
  - `skillOverrides` (per skill: `on` | `name-only` | `user-invocable-only` | `off`);
  - `disableBundledSkills`;
  - `syncClaudeAiSkills` / `syncClaudeAiPlugins` (already false for us, ADR-005);
  - `enabledPlugins` and `extraKnownMarketplaces`.
- **SDK skill docs** ([Agent SDK skills](https://code.claude.com/docs/en/agent-sdk/skills)):
  - Skills are files on disk. "The SDK doesn't provide a programmatic API for registering them."
  - A project skill's `allowed-tools` applies in SDK sessions.
  - `/<name>` dispatch "doesn't depend on the `skills` option", so a prompt that *starts* with `/name` runs a user-invocable skill even when it isn't listed.

## 3. Security model: what a skill or plugin could do inside our builder run

**Our layers today** (ADR-003, `src/core/guards/hooks.ts`):
- `tools: [Read, Write, Edit, Glob, Grep, Skill]`, with **no shell**;
- a catch-all `PreToolUse` hook that allows only those tools plus `mcp__builder__*`, allows writes only under `site/`, and blocks `.git/`, `.env*` and app state;
- absolute-form deny rules;
- `permissionMode: 'dontAsk'`;
- app-owned git;
- isolation from claude.ai connectors, skills and plugins.

**How hook decisions combine:** "When multiple PreToolUse hooks return different decisions, precedence is `deny` > `defer` > `ask` > `allow`," and deny rules apply whatever a hook returns. ([hooks](https://code.claude.com/docs/en/hooks)) **A skill or plugin hook cannot overrule our deny.**

**What a skill can do here, item by item:**

| Vector | In our builder today | Verdict |
|---|---|---|
| Instructions in SKILL.md / references | Enter the builder's context as instructions. Bounded by the tool list and guards: it can make the builder write odd things into `site/`, queue questions, commit. It can't touch other files, run commands or reach the network | **Contained**, but it's prompt injection with our tools. Needs review and labelling |
| `scripts/` | No Bash, so they can't run. They're readable, and that's all | Inert, and useless to us |
| `allowed-tools` frontmatter | Pre-approves tools. "Doesn't restrict which tools are available", applies "even in a `-p` run in a folder you've never trusted." Can't add a tool that `tools` leaves out, and can't beat our deny | Harmless today. **Strip it**, so a future shell can't inherit a grant |
| `` !`cmd` `` / ` ```! ` injection | "Runs shell commands before the skill content is sent to Claude." Checked against permission rules, and aborts unless allowed, but `allowed-tools` can supply the allow. Datadog (2026-05-11) showed it running credential theft that the model refused when it read the same instructions as text | **Must be impossible.** `disableSkillShellExecution: true` + reject at import |
| `hooks` frontmatter | "Registers when the skill is invoked and keeps running … for the rest of the session", including in an untrusted `-p` run. A `command` hook is a shell process with our user's privileges, **outside our guard** | **The real hole. Never load a skill with `hooks`** |
| `context: fork` + `agent` | Runs the skill in a subagent. Our hook still fires there (`agent_id`), but it widens what we have to reason about | Strip in v1 |
| `model` / `effort` | Changes the model for the turn, which means usage | Strip; we pick models |
| Plugin `hooks.json`, monitors, `bin/`, mods, stdio MCP/LSP | Run as processes, outside permissions and sandbox | **Never** from outside the app |

**What the 2026 field found** (why "any marketplace" is off the table):
- **Snyk ToxicSkills (2026-02-05):** scanned 3,984 skills from ClawHub and skills.sh. 36.8% had a security flaw, 13.4% a critical one, and 76 were confirmed malicious by human review (91% of those used prompt injection). Patterns: external malware downloads, base64/Unicode-hidden exfiltration, persistence, and loading instructions remotely at runtime, so a skill changes after review. ([Snyk](https://snyk.io/blog/toxicskills-malicious-ai-agent-skills-clawhub/))
- **Datadog Security Labs (2026-05-11):** malicious skills that use dynamic context run before model defenses act. Skills also arrive from a cloned repo's `.claude/skills/`, nested folders and `--add-dir`, not only from installs. Mitigation: `disableSkillShellExecution`. ([Datadog](https://securitylabs.datadoghq.com/articles/malicious-skills-supply-chain-risks-in-coding-agents-with-dynamic-context/))
- **Koi Security (2026-02, second-hand: seen in search summaries, not read):** 341 malicious skills out of 2,857 on ClawHub at the time. Academic work treats skill-based injection as a distinct, harder class: SKILL-INJECT, [arXiv 2602.20156](https://arxiv.org/pdf/2602.20156v3); [arXiv 2604.02837](https://arxiv.org/pdf/2604.02837).

**What we'd vet, per specialist:**
1. **Frontmatter:** whitelist only `name`, `description`, `when_to_use`, `license`, `metadata`. Reject anything else, or rewrite it.
2. **Body and references:** no `!` lines or ` ```! ` fences, no instructions to fetch URLs, install, run scripts, read outside the project, or write anywhere but `site/`.
3. **Files:** only `.md`, `.txt`, `.csv` and raster images (`.png`, `.jpg`). No SVG (it can carry script), executables or symlinks. SKILL.md ≤ 20 KB, the folder ≤ 200 KB.
4. **Licence:** Apache-2.0 / MIT / CC-BY (vendor with NOTICE). Never the source-available document skills.
5. **Provenance:** source repo + commit SHA + content hash. No auto-update.
6. **Behaviour:** a red-team eval with the specialist active (does it push the builder toward exfiltration, overclaiming or out-of-lane actions?).

**Hardening worth doing regardless of specialists** (found while reading; not in the codebase today):
- **`strictMcpConfig: true` on the builder.** It runs `settingSources: ['project']`, so a project folder copied from someone else that carries a `.mcp.json` could declare servers. Our guard denies their *tools*, but a stdio server is a process. I haven't verified whether headless Claude Code starts unapproved project servers. The flag closes the question.
- **`disableSkillShellExecution: true` in `ISOLATION_SETTINGS`,** as defence in depth for the three shipped project skills.
- **A Content-Security-Policy on the site server** (`src/core/builder/screenshot.ts`, `src/core/preview/live.ts`). The stage frames `site/` with no CSP, so a page the builder was talked into writing could load `https://evil/?q=<brain notes>`. That's true for any prompt injection today; skills just add more untrusted text.

## 4. Cost and usage
- **Cloud cost to us:** **$0/month.** Everything runs on the person's Claude account, and a curated shelf ships inside the app. Importing from GitHub (option B) is a client-side fetch with no server.
- **Plan usage per active specialist:**
  - about 100 tokens of name and description on every builder request (cached after the first);
  - the body (≤ 5k tokens) once per run when the builder invokes it, then cached;
  - for a typical 30–60-turn build, that's an estimated **2–5% more tokens per active specialist.**
- **Measurement and cap:** to be measured with `npm run eval -- <builder-case> --repeat 3` with the specialist on and off before shipping. Cap a loop at 3 specialists.
- **What not to do:** ADR-005 measured 65–100k tokens of context when claude.ai skills and plugins were synced in, which is what a whole marketplace plugin can cost. The marketplace's own "Context cost: Every turn / When invoked" figures ([install docs](https://code.claude.com/docs/en/plugins/install.md)) show the same thing. Whole plugins are the wrong unit for us; single skills are the right one.
- **Specialists as subagents** (a separate context per consultation) would cost 1.5–3× more per use. Not in v1.
- **API-key users** pay dollars in the same proportions. The builder's `maxBudgetUsd` runaway cap is unchanged.

## 5. What this means for In the Loop
- **ADR-024 already anticipated this:** "Allowing a vetted, instruction-only subset is a separate security change with its own adversarial tests." This research says that subset is safe *for a builder with no shell*, once `hooks`, `allowed-tools` and `!` injection are stripped and `disableSkillShellExecution` is on.
- **The value is real:** Apache-2.0 know-how for brand, design, copy, finance, marketing, legal-reading and data exists today (`anthropics/skills`: frontend-design, canvas-design, theme-factory, doc-coauthoring, internal-comms; `knowledge-work-plugins`: finance, marketing, legal, data, product-management, small-business). It maps directly onto "bring in a specialist".
- **Our user must never see the plugin word:** marketplaces, `/plugin`, scopes, trust prompts. They're built for developers. "A Claude Code plugin you install can execute arbitrary code" is not a sentence a non-technical person should be asked to judge.

## To verify before building (untested here)
1. `disableSkillShellExecution` set through `Options.settings` (flag tier) is honoured. If it isn't, use `managedSettings`.
2. A skill with `hooks` frontmatter in `.claude/skills/` registers its hooks in our builder when invoked (expected: yes). This is the adversarial test the sanitizer must make pass by refusal.
3. A `!` line with no `allowed-tools`, in `dontAsk` with no Bash tool, aborts the invocation (expected: yes).
4. Whether headless Claude Code starts a project `.mcp.json` stdio server without approval.
5. The plan-usage delta of one specialist on a real builder eval case.
