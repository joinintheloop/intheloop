import { createRequire } from "node:module";
import { appendFileSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BrowserWindow, app, ipcMain, session, shell, systemPreferences } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { ulid } from "ulid";
import { execa } from "execa";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { execFile, execFileSync, spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { createServer } from "node:http";
import { watch } from "chokidar";
import { promisify } from "node:util";
// src/core/version.ts
/** Repo/package root, resolved from this file so it works from src/ under tsx and from dist/. */
var PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
var APP_VERSION = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")).version;
var APP_ID = `intheloop/${APP_VERSION}`;
function readSdkVersion() {
	const direct = join(PACKAGE_ROOT, "node_modules", "@anthropic-ai", "claude-agent-sdk", "package.json");
	try {
		return JSON.parse(readFileSync(direct, "utf8")).version;
	} catch {
		try {
			const sdkPkg = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk/package.json");
			return JSON.parse(readFileSync(sdkPkg, "utf8")).version;
		} catch {
			return "unknown";
		}
	}
}
var SDK_VERSION = readSdkVersion();
// src/core/auth.ts
var AUTH_VARS = [
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_BASE_URL"
];
/**
* Builds the env for the Claude Code subprocess. `options.env` replaces process.env rather than
* merging with it, so we always start from a copy.
*
* The bundled CLI resolves credentials as ANTHROPIC_API_KEY > apiKeyHelper >
* CLAUDE_CODE_OAUTH_TOKEN > the user's own `claude /login`. `inherit-local-cli` therefore just
* strips the API vars and lets the user's own install decide (ADR-002).
*/
function authEnv(profile, base = process.env) {
	const env = {
		...base,
		CLAUDE_AGENT_SDK_CLIENT_APP: APP_ID
	};
	switch (profile.mode) {
		case "inherit-local-cli":
			for (const k of AUTH_VARS) delete env[k];
			return env;
		case "api-key": {
			const key = base[profile.envVar];
			if (!key) throw new Error(`auth mode api-key: $${profile.envVar} is not set`);
			delete env.ANTHROPIC_AUTH_TOKEN;
			delete env.ANTHROPIC_BASE_URL;
			env.ANTHROPIC_API_KEY = key;
			return env;
		}
		case "gateway": {
			const token = base[profile.tokenEnvVar];
			if (!token) throw new Error(`auth mode gateway: $${profile.tokenEnvVar} is not set`);
			delete env.ANTHROPIC_API_KEY;
			env.ANTHROPIC_BASE_URL = profile.baseUrl;
			env.ANTHROPIC_AUTH_TOKEN = token;
			return env;
		}
	}
}
// src/core/ids.ts
function timeId(kind) {
	return `${kind}_${ulid().toLowerCase()}`;
}
var ALPHABET = "23456789abcdefghjkmnpqrstvwxyz";
function shortId(kind, length = 6) {
	const bytes = randomBytes(length);
	let out = "";
	for (const b of bytes) out += ALPHABET[b % 30];
	return `${kind}_${out}`;
}
// src/core/project/items.ts
/**
* One line format for every tracked item in a project's markdown files (tasks, feedback,
* questions):
*
*   - [ ] task_k3m9xq: Shorten the hero headline {fb=fb_abc123,fb_def456}
*
* The leading checkbox holds the status, the id comes first so it's easy to quote in a meeting,
* and `{k=v …}` attributes at the end carry links. People can read and hand-edit these files; the
* app parses them back losslessly. Lines that don't match are preserved verbatim.
*/
var STATUS_MARKS = {
	" ": "todo",
	"~": "doing",
	x: "done",
	"?": "blocked",
	"-": "dropped"
};
var MARK_FOR = Object.fromEntries(Object.entries(STATUS_MARKS).map(([m, s]) => [s, m]));
var LINE = /^- \[([ ~x?-])\] ([a-z]+_[0-9a-z]+): (.*?)(?:\s+\{((?:[^{}"]|"(?:[^"\\]|\\.)*")*)\})?\s*$/;
var ATTR = /([\w.-]+)=(?:"((?:[^"\\]|\\.)*)"|(\S+))/g;
function parseItem(line) {
	const m = line.match(LINE);
	if (!m) return void 0;
	const [, mark, id, text, rawAttrs] = m;
	const attrs = {};
	for (const a of (rawAttrs ?? "").matchAll(ATTR)) attrs[a[1]] = a[2] !== void 0 ? a[2].replace(/\\(.)/g, "$1") : a[3];
	return {
		id,
		status: STATUS_MARKS[mark],
		text: text.trim(),
		attrs
	};
}
function formatItem(item) {
	const attrs = Object.entries(item.attrs).filter(([, v]) => v !== "").map(([k, v]) => {
		const flat = v.replace(/\s+/g, " ").replace(/[{}]/g, "");
		return /^[^\s"]+$/.test(flat) ? `${k}=${flat}` : `${k}="${flat.replace(/(["\\])/g, "\\$1")}"`;
	}).join(" ");
	const text = item.text.replace(/\s+/g, " ").replace(/[{}]/g, "").trim();
	return `- [${MARK_FOR[item.status]}] ${item.id}: ${text}${attrs ? ` {${attrs}}` : ""}`;
}
var splitList = (v) => v ? v.split(",").filter(Boolean) : [];
// src/core/project/plan.ts
function parsePlan(md) {
	const plan = {
		title: "",
		goal: "",
		phases: []
	};
	let section = "none";
	const goal = [];
	for (const raw of md.split("\n")) {
		const line = raw.trimEnd();
		const h1 = line.match(/^# (?:Plan:\s*)?(.*)$/);
		const h2 = line.match(/^## (.*)$/);
		if (h1 && !line.startsWith("##")) plan.title = h1[1].trim();
		else if (h2) {
			const heading = h2[1].trim();
			if (/^goal$/i.test(heading)) section = "goal";
			else {
				section = "phase";
				plan.phases.push({
					title: heading.replace(/^Phase \d+:\s*/i, ""),
					notes: [],
					tasks: []
				});
			}
		} else if (section === "goal") goal.push(line);
		else if (section === "phase") {
			const phase = plan.phases.at(-1);
			const item = parseItem(line);
			if (item) phase.tasks.push(item);
			else if (line.trim()) phase.notes.push(line);
		}
	}
	plan.goal = goal.join("\n").trim();
	return plan;
}
function formatPlan$1(plan) {
	const out = [
		`# Plan: ${plan.title}`,
		"",
		"## Goal",
		plan.goal || "_Not set yet._",
		""
	];
	plan.phases.forEach((phase, i) => {
		out.push(`## Phase ${i + 1}: ${phase.title}`);
		out.push(...phase.notes);
		out.push(...phase.tasks.map(formatItem));
		out.push("");
	});
	return out.join("\n");
}
function allTasks(plan) {
	return plan.phases.flatMap((p) => p.tasks);
}
function findTask(plan, taskId) {
	return allTasks(plan).find((t) => t.id === taskId);
}
/** The next task to work on: the first one in progress, else the first todo, in phase order. */
function nextTask(plan) {
	const tasks = allTasks(plan);
	return tasks.find((t) => t.status === "doing") ?? tasks.find((t) => t.status === "todo");
}
// src/core/project/store.ts
/**
* The only writer of a project's managed files. Agents change them through typed operations
* (tools are thin wrappers over these methods), never by editing the files, so concurrent writers
* can't clobber each other and every change is traced (Codex review #6).
*
* Methods are synchronous on purpose: within one Node process, a sync read-modify-write can't
* interleave with another one.
*/
var MANAGED_FILES = [
	"plan.md",
	"feedback.md",
	"questions.md",
	"decisions.md",
	"sessions.json",
	"preferences.json",
	"memory.md"
];
var MeetingSchema = z.object({
	id: z.string(),
	mode: z.enum(["live", "async"]).default("live"),
	status: z.enum([
		"scheduled",
		"in_progress",
		"held",
		"missed",
		"cancelled"
	]),
	scheduled_for: z.string().optional(),
	started_at: z.string().optional(),
	ended_at: z.string().optional(),
	agenda: z.array(z.string()).default([]),
	/** Did the planned work happen before this meeting? Set by prepare_meeting. */
	prep_status: z.enum([
		"ready",
		"partial",
		"nothing_new"
	]).optional(),
	session_id: z.string().optional(),
	run_id: z.string().optional(),
	transcript: z.string().optional(),
	base_commit: z.string().optional(),
	rating: z.object({
		score: z.number(),
		note: z.string()
	}).optional()
});
var SessionsSchema = z.object({ meetings: z.array(MeetingSchema).default([]) });
var RevisionConflict = class extends Error {};
var DEFAULTS_FILE = join(PACKAGE_ROOT, "templates", "defaults", "preferences.json");
var ProjectStore = class ProjectStore {
	dir;
	trace;
	constructor(dir, trace) {
		this.dir = dir;
		this.trace = trace;
	}
	withTrace(trace) {
		return new ProjectStore(this.dir, trace);
	}
	path(file) {
		return join(this.dir, file);
	}
	readPlan() {
		return parsePlan(this.read("plan.md"));
	}
	/** A content hash. Confirmations are tied to it, so any later plan change invalidates them. */
	planRevision() {
		return createHash("sha256").update(this.read("plan.md")).digest("hex").slice(0, 12);
	}
	updatePlan(ops, summary, expectedRevision) {
		return this.locked(() => {
			if (expectedRevision && expectedRevision !== this.planRevision()) throw new RevisionConflict(`plan changed since revision ${expectedRevision}; re-read it`);
			const plan = this.readPlan();
			const added = [];
			for (const op of ops) switch (op.op) {
				case "set_title":
					plan.title = flatText(op.title).split("\n")[0];
					break;
				case "set_goal":
					plan.goal = flatText(op.text);
					break;
				case "add_phase":
					if (!plan.phases.some((p) => sameTitle(p.title, op.title))) plan.phases.push({
						title: phaseTitle(op.title),
						notes: [],
						tasks: []
					});
					break;
				case "add_task": {
					let phase = plan.phases.find((p) => sameTitle(p.title, op.phase));
					if (!phase) {
						phase = {
							title: phaseTitle(op.phase),
							notes: [],
							tasks: []
						};
						plan.phases.push(phase);
					}
					const id = shortId("task");
					phase.tasks.push({
						id,
						status: "todo",
						text: op.text,
						attrs: op.feedback_ids?.length ? { fb: op.feedback_ids.join(",") } : {}
					});
					added.push(id);
					break;
				}
				case "edit_task":
					this.mustFindTask(plan, op.task_id).text = op.text;
					break;
				case "drop_task": this.mustFindTask(plan, op.task_id).status = "dropped";
			}
			this.write("plan.md", formatPlan$1(plan));
			const revision = this.planRevision();
			this.trace?.emit("plan.updated", {
				revision,
				summary
			});
			return {
				revision,
				added
			};
		});
	}
	setTaskStatus(taskId, to, note) {
		return this.locked(() => {
			const plan = this.readPlan();
			const task = this.mustFindTask(plan, taskId);
			const from = task.status;
			task.status = to;
			if (note) task.attrs.note = note;
			this.write("plan.md", formatPlan$1(plan));
			this.trace?.emit("task.status", {
				task_id: taskId,
				from,
				to
			});
			return task;
		});
	}
	mustFindTask(plan, taskId) {
		const task = findTask(plan, taskId);
		if (!task) throw new Error(`no task ${taskId} in plan.md`);
		return task;
	}
	feedback() {
		return this.readItems("feedback.md");
	}
	addFeedback(input) {
		const item = {
			id: shortId("fb"),
			status: "todo",
			text: input.text,
			attrs: compact({
				target: input.target,
				line: input.lineId,
				mtg: input.meetingId
			})
		};
		this.appendItem("feedback.md", "# Feedback", item);
		this.trace?.emit("feedback.captured", {
			feedback_id: item.id,
			text: item.text,
			...input.lineId && { line_id: input.lineId },
			...input.target && { target: input.target }
		});
		return item;
	}
	setFeedbackStatus(id, status, by) {
		this.updateItem("feedback.md", id, (it) => {
			it.status = status;
			if (by) it.attrs.by = by;
		});
	}
	questions() {
		return this.readItems("questions.md");
	}
	addQuestion(text, from) {
		const item = {
			id: shortId("q"),
			status: "todo",
			text,
			attrs: { from }
		};
		this.appendItem("questions.md", "# Open questions", item);
		this.trace?.emit("question.queued", {
			question_id: item.id,
			text
		});
		return item;
	}
	answerQuestion(id, answer) {
		this.updateItem("questions.md", id, (it) => {
			it.status = "done";
			it.attrs.answer = answer;
		});
	}
	/** Only ever called with a choice the app captured from the user, never one the model asserts. */
	addDecision(input) {
		const item = {
			id: shortId("dec"),
			status: "done",
			text: `${input.question} → ${input.choice}`,
			attrs: compact({
				via: input.via,
				mtg: input.meetingId,
				line: input.lineId,
				quote: input.quote,
				date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)
			})
		};
		this.appendItem("decisions.md", "# Decisions", item);
		this.trace?.emit("decision.recorded", {
			decision_id: item.id,
			question: input.question,
			choice: input.choice,
			via: input.via,
			...input.quote && { quote: input.quote }
		});
		return item;
	}
	decisions() {
		return this.readItems("decisions.md");
	}
	meetings() {
		const raw = existsSync(this.path("sessions.json")) ? JSON.parse(this.read("sessions.json")) : {};
		return SessionsSchema.parse(raw).meetings;
	}
	upsertMeeting(meeting) {
		this.locked(() => {
			const meetings = this.meetings().filter((m) => m.id !== meeting.id);
			meetings.push(MeetingSchema.parse(meeting));
			meetings.sort((a, b) => a.id.localeCompare(b.id));
			this.write("sessions.json", `${JSON.stringify({ meetings }, null, 2)}\n`);
		});
	}
	lastHeldMeeting() {
		return this.meetings().filter((m) => m.status === "held").at(-1);
	}
	memories() {
		return this.readItems("memory.md").filter((m) => m.status !== "dropped");
	}
	addMemory(input) {
		const item = {
			id: shortId("mem"),
			status: "todo",
			text: input.text,
			attrs: compact({
				key: input.key,
				value: input.value,
				evidence: input.evidence,
				mtg: input.meetingId
			})
		};
		this.appendItem("memory.md", "# What I have learned about working with you", item);
		this.trace?.emit("memory.saved", {
			memory_id: item.id,
			text: item.text,
			evidence: input.evidence
		});
		return item;
	}
	/**
	* Resolves preferences: explicit user setting > learned memory (with a key) > shipped default.
	* Keys are dotted paths, e.g. `meeting.lengthMinutes`.
	*/
	preferences() {
		const resolved = flatten(JSON.parse(readFileSync(DEFAULTS_FILE, "utf8")));
		for (const m of this.memories()) if (m.attrs.key && m.attrs.value !== void 0) resolved[m.attrs.key] = coerce(m.attrs.value);
		if (existsSync(this.path("preferences.json"))) Object.assign(resolved, flatten(JSON.parse(this.read("preferences.json"))));
		return resolved;
	}
	depth = 0;
	/**
	* Serializes read-modify-write across processes (a meeting in one terminal and `inloop build`
	* in another). It's a lock directory: mkdir is atomic, and a lock older than 10s is treated
	* as stale. Re-entrant within one call chain.
	*/
	locked(fn) {
		if (this.depth > 0) return fn();
		const lock = this.path(".inloop/store.lock");
		mkdirSync(dirname(lock), { recursive: true });
		const deadline = Date.now() + 5e3;
		while (true) try {
			mkdirSync(lock);
			break;
		} catch {
			try {
				if (Date.now() - statSync(lock).mtimeMs > 1e4) rmSync(lock, {
					recursive: true,
					force: true
				});
			} catch {}
			if (Date.now() > deadline) throw new Error("project files are locked by another process");
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
		}
		this.depth++;
		try {
			return fn();
		} finally {
			this.depth--;
			rmSync(lock, {
				recursive: true,
				force: true
			});
		}
	}
	read(file) {
		const p = this.path(file);
		return existsSync(p) ? readFileSync(p, "utf8") : "";
	}
	/** Atomic: write a temp file then rename, so readers never see a half-written file. */
	write(file, content) {
		const p = this.path(file);
		mkdirSync(dirname(p), { recursive: true });
		const tmp = `${p}.${process.pid}.tmp`;
		writeFileSync(tmp, content);
		renameSync(tmp, p);
	}
	readItems(file) {
		return this.read(file).split("\n").map(parseItem).filter((i) => Boolean(i));
	}
	appendItem(file, heading, item) {
		this.locked(() => {
			const current = this.read(file).trimEnd() || heading;
			this.write(file, `${current}\n${current === heading ? "\n" : ""}${formatItem(item)}\n`);
		});
	}
	updateItem(file, id, fn) {
		this.locked(() => {
			let found = false;
			const lines = this.read(file).split("\n").map((line) => {
				const item = parseItem(line);
				if (!item || item.id !== id) return line;
				found = true;
				fn(item);
				return formatItem(item);
			});
			if (!found) throw new Error(`no ${id} in ${file}`);
			this.write(file, lines.join("\n"));
		});
	}
};
/** Agents often write "Phase 1: Draft"; numbering is positional, so keep just "Draft". */
var phaseTitle = (t) => t.trim().replace(/^phase\s*\d+\s*[:.-]\s*/i, "") || t.trim();
/** Free text must not contain markdown headings, or it would split plan.md into new sections. */
var flatText = (t) => t.replace(/^\s*#+\s*/gm, "").trim();
var sameTitle = (a, b) => phaseTitle(a).toLowerCase() === phaseTitle(b).toLowerCase();
function compact(o) {
	return Object.fromEntries(Object.entries(o).filter(([, v]) => v));
}
function flatten(o, prefix = "") {
	const out = {};
	for (const [k, v] of Object.entries(o)) {
		const key = prefix ? `${prefix}.${k}` : k;
		if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(out, flatten(v, key));
		else out[key] = v;
	}
	return out;
}
function coerce(v) {
	if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
	if (v === "true" || v === "false") return v === "true";
	return v;
}
// src/core/guards/paths.ts
var WRITE_ROOT = "site";
var NEVER_READ = [
	/^\.git(\/|$)/,
	/(^|\/)\.env(\.|$)/,
	/^\.inloop(\/|$)/
];
/**
* Resolves symlinks in the nearest existing ancestor, then re-appends the missing tail. A file
* that doesn't exist yet has no realpath of its own, but its parent does, and a symlinked parent
* pointing outside the project must still be caught.
*/
function canonicalize(p) {
	let existing = p;
	const tail = [];
	while (!existsSync(existing)) {
		const parent = dirname(existing);
		if (parent === existing) break;
		tail.unshift(basename(existing));
		existing = parent;
	}
	const real = existsSync(existing) ? realpathSync(existing) : existing;
	return tail.length ? join(real, ...tail) : real;
}
function checkPath(projectRoot, requested, access) {
	if (!requested || typeof requested !== "string") return {
		ok: false,
		reason: "no path given"
	};
	if (requested.includes("\0")) return {
		ok: false,
		reason: "path contains a null byte"
	};
	const root = canonicalize(resolve(projectRoot));
	const abs = isAbsolute(requested) ? requested : resolve(root, requested);
	const canonical = canonicalize(resolve(abs));
	if (canonical !== root && !canonical.startsWith(root + sep)) return {
		ok: false,
		reason: `${requested} is outside the project folder`
	};
	const rel = relative(root, canonical).split(sep).join("/");
	if (NEVER_READ.some((re) => re.test(rel))) return {
		ok: false,
		reason: `${rel} is off limits (secrets, git internals or app state)`
	};
	if (access === "write" && rel !== WRITE_ROOT && !rel.startsWith(`${WRITE_ROOT}/`)) return {
		ok: false,
		reason: MANAGED_FILES.includes(rel) ? `${rel} is managed by the app; use your tools (mark_task, queue_question) instead` : `writes are only allowed inside ${WRITE_ROOT}/ (tried ${rel || "."})`
	};
	return {
		ok: true,
		canonical
	};
}
/** Glob patterns are joined onto a base directory, so absolute or `..` patterns escape it. */
function checkGlobPattern(pattern) {
	if (pattern === void 0) return void 0;
	if (isAbsolute(pattern) || pattern.startsWith("~") || pattern.split(/[\\/]/).includes("..")) return {
		ok: false,
		reason: `glob pattern "${pattern}" reaches outside the project`
	};
}
// src/core/guards/hooks.ts
var deny = (reason) => ({ hookSpecificOutput: {
	hookEventName: "PreToolUse",
	permissionDecision: "deny",
	permissionDecisionReason: reason
} });
function isToolAllowed(name, allowed) {
	return allowed.some((a) => a.endsWith("__") ? name.startsWith(a) : name === a);
}
/** Decides one tool call. Exported separately so it can be tested without the SDK. */
function decide(cfg, tool, input) {
	if (!isToolAllowed(tool, cfg.allowedTools)) return {
		ok: false,
		reason: `${tool} is not available to the ${cfg.role}`
	};
	const i = input ?? {};
	switch (tool) {
		case "Read": return checkPath(cfg.projectRoot, String(i.file_path ?? ""), "read");
		case "Write":
		case "Edit": return checkPath(cfg.projectRoot, String(i.file_path ?? ""), "write");
		case "NotebookEdit": return checkPath(cfg.projectRoot, String(i.notebook_path ?? ""), "write");
		case "Glob":
		case "Grep": {
			const base = i.path === void 0 ? void 0 : checkPath(cfg.projectRoot, String(i.path), "read");
			if (base && !base.ok) return base;
			return checkGlobPattern(tool === "Glob" ? i.pattern : i.glob) ?? { ok: true };
		}
		default: return { ok: true };
	}
}
function guardHook(cfg) {
	return async (input) => {
		const pre = input;
		const verdict = decide(cfg, pre.tool_name, pre.tool_input);
		cfg.trace.emit("permission", {
			tool: pre.tool_name,
			tool_use_id: pre.tool_use_id,
			decision: verdict.ok ? "allow" : "deny",
			mechanism: "hook",
			reason: verdict.ok ? "passed guard" : verdict.reason
		});
		return verdict.ok ? {} : deny(verdict.reason);
	};
}
/**
* Blocks a run from ending until its contract is met: at most `maxBlocks` times, so a confused
* agent can't loop forever. The runner re-checks the contract after the run regardless, because
* hooks don't fire when maxTurns cuts a run off.
*/
function stopHook(opts) {
	let blocks = 0;
	const max = opts.maxBlocks ?? 1;
	return async (input) => {
		const stop = input;
		if (blocks >= max) return {};
		const reason = await opts.check(stop.last_assistant_message ?? "");
		if (!reason) return {};
		blocks++;
		opts.trace.emit("hook", {
			event: "Stop",
			decision: "block",
			reason
		});
		return {
			decision: "block",
			reason
		};
	};
}
/** Absolute-form deny rules: a second, declarative layer evaluated before mode and allow rules. */
function denyRules(projectRoot) {
	const r = `/${projectRoot}`;
	return [
		`Edit(${r}/.claude/**)`,
		`Edit(${r}/.git/**)`,
		`Edit(${r}/CLAUDE.md)`,
		`Edit(${r}/plan.md)`,
		`Edit(${r}/feedback.md)`,
		`Edit(${r}/questions.md)`,
		`Edit(${r}/decisions.md)`,
		`Edit(${r}/sessions.json)`,
		`Edit(${r}/memory.md)`,
		`Edit(${r}/preferences.json)`,
		`Read(${r}/.env*)`,
		`Read(${r}/**/.env*)`,
		`Read(${r}/.git/**)`,
		`Read(${r}/.inloop/**)`
	];
}
// src/core/project/git.ts
/**
* App-owned git. Agents never run git themselves (ADR-003): hooks, filters, pagers, `-c` and
* `--output` all turn git commands into arbitrary code execution. Every call here uses fixed
* arguments, a scrubbed env, and config that disables executable integrations.
*/
var SAFE_CONFIG = [
	"core.hooksPath=/dev/null",
	"core.fsmonitor=false",
	"core.pager=cat",
	"commit.gpgsign=false",
	"tag.gpgsign=false",
	"gc.auto=0",
	"init.defaultBranch=main"
];
var BUILDER_IDENTITY = {
	name: "In the Loop",
	email: "builder@intheloop.local"
};
/** Drops variables that could redirect git (GIT_*) or leak agent context into it (CLAUDE_*). */
function gitEnv(base = process.env) {
	const env = {};
	for (const [k, v] of Object.entries(base)) {
		if (v === void 0 || k.startsWith("GIT_") || k.startsWith("CLAUDE")) continue;
		env[k] = v;
	}
	return {
		...env,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_TERMINAL_PROMPT: "0",
		GIT_AUTHOR_NAME: BUILDER_IDENTITY.name,
		GIT_AUTHOR_EMAIL: BUILDER_IDENTITY.email,
		GIT_COMMITTER_NAME: BUILDER_IDENTITY.name,
		GIT_COMMITTER_EMAIL: BUILDER_IDENTITY.email
	};
}
async function git(dir, args) {
	const config = SAFE_CONFIG.flatMap((c) => ["-c", c]);
	const { stdout } = await execa("git", [
		...config,
		"-C",
		dir,
		...args
	], {
		env: gitEnv(),
		extendEnv: false
	});
	return stdout.trim();
}
async function gitInit(dir) {
	await git(dir, ["init", "-q"]);
}
async function head(dir) {
	try {
		return await git(dir, ["rev-parse", "HEAD"]);
	} catch {
		return;
	}
}
async function hasChanges(dir, paths = ["."]) {
	return (await git(dir, [
		"status",
		"--porcelain",
		"--",
		...paths
	])).length > 0;
}
function formatTrailers(trailers) {
	return Object.entries(trailers).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("\n");
}
/**
* Stages exactly `paths` and commits with trailers. Returns the new sha, or undefined if there
* was nothing to commit. Paths are pathspecs relative to the project root and have already been
* checked by the caller.
*/
async function commit(dir, message, trailers, paths = ["."]) {
	await git(dir, [
		"add",
		"-A",
		"--",
		...paths
	]);
	if (!await git(dir, [
		"diff",
		"--cached",
		"--name-only",
		"--",
		...paths
	])) return void 0;
	const t = formatTrailers(trailers);
	await git(dir, [
		"commit",
		"-q",
		"-m",
		t ? `${message.trim()}\n\n${t}` : message.trim(),
		"--",
		...paths
	]);
	return head(dir);
}
async function commitsSince(dir, since) {
	const log = async (range) => {
		const out = await git(dir, [
			"log",
			"--format=%H %s",
			...range
		]);
		return out ? out.split("\n") : [];
	};
	if (!since) return log(["-n", "20"]);
	try {
		return await log([`${since}..HEAD`]);
	} catch {
		return log(["-n", "20"]);
	}
}
async function trailersOf(dir, sha) {
	const out = await git(dir, [
		"show",
		"-s",
		"--format=%(trailers:only,unfold)",
		sha
	]);
	const trailers = {};
	for (const line of out.split("\n")) {
		const i = line.indexOf(":");
		if (i > 0) trailers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
	}
	return trailers;
}
// src/core/trace/prompt-version.ts
var PROMPTS_DIR = join(PACKAGE_ROOT, "prompts");
var sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
function loadPrompt(name) {
	return readFileSync(join(PROMPTS_DIR, name), "utf8");
}
/**
* Identifies exactly which prompts a run used. The content hash is primary because a packaged
* app has no git checkout. The git sha and dirty flag are added in development, so a trace from
* an uncommitted prompt edit is obvious.
*/
function promptManifest(dir = PROMPTS_DIR) {
	const files = {};
	if (existsSync(dir)) for (const f of readdirSync(dir).filter((n) => n.endsWith(".md") && n !== "README.md").sort()) files[f] = sha(readFileSync(join(dir, f), "utf8"));
	const manifest = {
		files,
		hash: sha(JSON.stringify(files))
	};
	try {
		manifest.git_sha = execFileSync("git", [
			"-C",
			PACKAGE_ROOT,
			"rev-parse",
			"--short",
			"HEAD"
		], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			]
		}).trim();
		manifest.dirty = execFileSync("git", [
			"-C",
			PACKAGE_ROOT,
			"status",
			"--porcelain",
			"--",
			dir
		], {
			encoding: "utf8",
			stdio: [
				"ignore",
				"pipe",
				"ignore"
			]
		}).trim().length > 0;
	} catch {}
	return manifest;
}
// src/core/config.ts
var EffortSchema = z.enum([
	"low",
	"medium",
	"high",
	"xhigh",
	"max"
]);
var AuthSchema = z.discriminatedUnion("mode", [
	z.object({ mode: z.literal("inherit-local-cli") }),
	z.object({
		mode: z.literal("api-key"),
		envVar: z.string().default("ANTHROPIC_API_KEY")
	}),
	z.object({
		mode: z.literal("gateway"),
		baseUrl: z.string().url(),
		tokenEnvVar: z.string().default("ANTHROPIC_AUTH_TOKEN")
	})
]);
var CapsSchema = z.object({
	maxTurns: z.number().int().positive(),
	maxBudgetUsd: z.number()
});
var ConfigSchema = z.object({
	voice: z.object({
		listening: z.enum(["always", "push-to-talk"]).default("always"),
		speak: z.boolean().default(true),
		/** A macOS voice name for `say` (see `say -v ?`); the system voice when unset. */
		ttsVoice: z.string().optional(),
		whisperModel: z.string().optional()
	}).prefault({}),
	auth: AuthSchema.default({ mode: "inherit-local-cli" }),
	models: z.object({
		host: z.string().default("claude-haiku-5-5"),
		builder: z.string().default("claude-opus-5-5"),
		prep: z.string().default("claude-haiku-5-5"),
		grader: z.string().default("claude-sonnet-5-5")
	}).prefault({}),
	effort: z.object({
		builder: EffortSchema.default("high"),
		liveEdit: EffortSchema.default("medium")
	}).prefault({}),
	caps: z.object({
		build: CapsSchema.default({
			maxTurns: 60,
			maxBudgetUsd: 5
		}),
		liveEdit: CapsSchema.default({
			maxTurns: 12,
			maxBudgetUsd: 1
		}),
		meeting: z.object({
			softLimitUsd: z.number().default(1),
			warnAt: z.number().default(.8)
		}).prefault({})
	}).prefault({})
});
/** Root folder for projects. One git repo per project lives under it. */
function inloopHome() {
	return process.env.INLOOP_HOME ?? join(homedir(), "InTheLoop");
}
function loadConfig() {
	const file = join(inloopHome(), "config.json");
	const raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	return ConfigSchema.parse(raw);
}
// src/core/usage.ts
function billingMode(config) {
	return config.auth.mode === "inherit-local-cli" ? "subscription" : "api";
}
var usageFile = () => join(inloopHome(), ".inloop", "plan-usage.json");
/** Reads the SDK's rate_limit_event shape (its window details aren't in the published types). */
function planUsageFromEvent(info) {
	const i = info;
	const w = i?.unifiedWindows;
	const win = (x) => x?.utilization === void 0 ? void 0 : {
		utilization: x.utilization,
		...x.resetsAt && { resetsAt: x.resetsAt }
	};
	const fiveHour = win(w?.five_hour) ?? (i?.rateLimitType === "five_hour" ? win(i) : void 0);
	const week = win(w?.seven_day) ?? (i?.rateLimitType === "seven_day" ? win(i) : void 0);
	if (!fiveHour && !week) return void 0;
	return {
		...fiveHour && { fiveHour },
		...week && { week },
		...i.status && { status: i.status },
		at: (/* @__PURE__ */ new Date()).toISOString()
	};
}
function savePlanUsage(u) {
	mkdirSync(dirname(usageFile()), { recursive: true });
	writeFileSync(usageFile(), `${JSON.stringify(u, null, 2)}\n`);
}
function lastPlanUsage() {
	try {
		return existsSync(usageFile()) ? JSON.parse(readFileSync(usageFile(), "utf8")) : void 0;
	} catch {
		return;
	}
}
var pct = (u) => `${Math.round(u * 100)}%`;
function resets(at) {
	if (!at) return "";
	return ` (resets ${(/* @__PURE__ */ new Date(at * 1e3)).toLocaleString("en-US", {
		weekday: "short",
		hour: "numeric",
		minute: "2-digit"
	})})`;
}
function formatPlan(u) {
	if (!u) return "plan usage not reported yet";
	const parts = [];
	if (u.fiveHour) parts.push(`5-hour window ${pct(u.fiveHour.utilization)}${resets(u.fiveHour.resetsAt)}`);
	if (u.week) parts.push(`week ${pct(u.week.utilization)}${resets(u.week.resetsAt)}`);
	return parts.join(" · ");
}
// src/core/runtime/claude.ts
var MAX_RESULT_CHARS = 4e3;
/**
* Applied to every session. When a run uses the person's own Claude login, Claude Code otherwise
* attaches their claude.ai connectors (Gmail, Slack, Drive…), skills and plugins. That's private
* to them, irrelevant to the project, and measured at 65–100k extra context tokens per session
* (ADR-005).
*/
var ISOLATION_SETTINGS = {
	disableClaudeAiConnectors: true,
	syncClaudeAiSkills: false,
	syncClaudeAiPlugins: false
};
var ClaudeAgentRuntime = class {
	async run({ trace, prompt, options, meta, onMessage }) {
		trace.emit("run.start", {
			model: meta.model,
			...meta.effort && { effort: meta.effort },
			auth_mode: meta.authMode,
			sdk_version: SDK_VERSION,
			app_version: APP_VERSION,
			prompts: promptManifest(),
			...meta.projectHead && { project_head: meta.projectHead },
			options: snapshotOptions(options),
			...meta.inputs && { inputs: meta.inputs }
		});
		const started = Date.now();
		const mapper = new MessageMapper(trace);
		let last;
		let thrown;
		try {
			const settings = typeof options.settings === "string" ? options.settings : {
				...ISOLATION_SETTINGS,
				...options.settings
			};
			for await (const message of query({
				prompt,
				options: {
					...options,
					settings
				}
			})) {
				onMessage?.(message);
				mapper.map(message);
				if (message.type === "result") last = message;
			}
		} catch (err) {
			thrown = err instanceof Error ? err.message : String(err);
			if (!last) trace.emit("error", {
				message: thrown,
				where: "query"
			});
		}
		const outcome = last ? {
			subtype: last.subtype,
			isError: last.is_error,
			...last.subtype === "success" && { result: last.result },
			totalCostUsd: last.total_cost_usd,
			numTurns: last.num_turns,
			durationMs: Date.now() - started,
			sessionId: last.session_id,
			deniedToolUseIds: last.permission_denials.map((d) => d.tool_use_id),
			errors: last.subtype === "success" ? [] : last.errors
		} : {
			subtype: "error_exception",
			isError: true,
			totalCostUsd: 0,
			numTurns: 0,
			durationMs: Date.now() - started,
			deniedToolUseIds: [],
			errors: [thrown ?? "query ended without a result"]
		};
		trace.emit("run.end", {
			subtype: outcome.subtype,
			is_error: outcome.isError,
			num_turns: outcome.numTurns,
			total_cost_usd: outcome.totalCostUsd,
			duration_ms: outcome.durationMs,
			...last && { model_usage: last.modelUsage },
			permission_denials: outcome.deniedToolUseIds.length,
			...outcome.errors.length && { errors: outcome.errors },
			...outcome.result && { result: outcome.result.slice(0, MAX_RESULT_CHARS) }
		});
		return outcome;
	}
};
/** Turns SDK messages into trace events. Separate class so it can be unit tested on fixtures. */
var MessageMapper = class {
	trace;
	toolStarted = /* @__PURE__ */ new Map();
	lastText = "";
	reasonUses = 0;
	lastThinking = "";
	hookDenied = /* @__PURE__ */ new Set();
	constructor(trace) {
		this.trace = trace;
		trace.onEvent((e) => {
			if (e.type === "permission") {
				const d = e.data;
				if (d.decision === "deny" && d.tool_use_id) this.hookDenied.add(d.tool_use_id);
			}
		});
	}
	resetReason() {
		this.lastText = "";
		this.lastThinking = "";
		this.reasonUses = 0;
	}
	map(message) {
		if (message.type !== "stream_event") this.trace.emit("sdk.message", { message });
		switch (message.type) {
			case "system":
				if (message.subtype === "init") {
					this.trace.setSessionId(message.session_id);
					this.trace.emit("session.init", {
						session_id: message.session_id,
						model: message.model,
						claude_code_version: message.claude_code_version,
						api_key_source: message.apiKeySource,
						permission_mode: message.permissionMode,
						tools: message.tools,
						mcp_servers: message.mcp_servers.map((s) => ({
							name: s.name,
							status: s.status
						})),
						skills: message.skills
					});
				}
				return;
			case "assistant":
				for (const block of message.message.content) if (block.type === "text" && block.text.trim()) {
					this.lastText = block.text;
					this.reasonUses = 0;
					this.trace.emit("assistant.text", { text: block.text });
				} else if (block.type === "thinking" && block.thinking.trim()) this.lastThinking = block.thinking;
				else if (block.type === "tool_use") {
					this.toolStarted.set(block.id, Date.now());
					const input = block.input;
					const argReason = typeof input?.reason === "string" ? input.reason : void 0;
					const textReason = extractReason(this.lastText);
					const thinkingReason = textReason ? void 0 : firstSentences(this.lastThinking);
					const source = argReason ? "arg" : textReason ? this.reasonUses++ === 0 ? "preceding_text" : "shared" : thinkingReason ? "thinking" : "missing";
					const why = argReason ?? textReason ?? thinkingReason;
					this.trace.emit("tool.call", {
						tool_use_id: block.id,
						name: block.name,
						input: block.input,
						...why && { reason: why },
						reason_source: source
					});
				}
				return;
			case "user": {
				this.resetReason();
				const content = message.message.content;
				if (typeof content === "string") return;
				for (const block of content) {
					if (block.type !== "tool_result") continue;
					const startedAt = this.toolStarted.get(block.tool_use_id);
					this.trace.emit("tool.result", {
						tool_use_id: block.tool_use_id,
						is_error: Boolean(block.is_error),
						content: stringifyToolContent(block.content),
						...startedAt && { latency_ms: Date.now() - startedAt }
					});
				}
				return;
			}
			case "rate_limit_event": {
				const u = planUsageFromEvent(message.rate_limit_info);
				if (u) {
					savePlanUsage(u);
					this.trace.emit("usage.plan", {
						...u.fiveHour && { five_hour: u.fiveHour.utilization },
						...u.week && { week: u.week.utilization },
						...u.status && { status: u.status }
					});
				}
				return;
			}
			case "result": {
				this.resetReason();
				const u = message.usage;
				this.trace.emit("turn.end", {
					num_turns: message.num_turns,
					total_cost_usd: message.total_cost_usd,
					usage: {
						input_tokens: u.input_tokens,
						output_tokens: u.output_tokens,
						cache_read_input_tokens: u.cache_read_input_tokens,
						cache_creation_input_tokens: u.cache_creation_input_tokens
					}
				});
				for (const d of message.permission_denials) {
					if (this.hookDenied.has(d.tool_use_id)) continue;
					this.hookDenied.add(d.tool_use_id);
					this.trace.emit("permission", {
						tool: d.tool_name,
						tool_use_id: d.tool_use_id,
						decision: "deny",
						mechanism: "sdk",
						reason: "denied by SDK permission rules (deny rule or dontAsk)"
					});
				}
				return;
			}
		}
	}
};
/** Prefers an explicit `Reason:` line; otherwise the last line of the preceding text. */
function extractReason(text) {
	const t = text.trim();
	if (!t) return void 0;
	return (t.match(/^\s*reason:\s*(.+)$/im)?.[1] ?? t.split("\n").filter(Boolean).at(-1) ?? t).trim().slice(0, 300);
}
function firstSentences(text, max = 300) {
	const t = text.trim().replace(/\s+/g, " ");
	if (!t) return void 0;
	return (t.match(/^(.{20,}?[.!?])(\s|$)/)?.[1] ?? t).slice(0, max);
}
function stringifyToolContent(content) {
	if (typeof content === "string") return content.slice(0, MAX_RESULT_CHARS);
	if (!Array.isArray(content)) return "";
	return content.map((b) => b.type === "text" ? b.text ?? "" : `[${b.type ?? "block"}]`).join("\n").slice(0, MAX_RESULT_CHARS);
}
/** The serializable parts of the options, so a trace shows exactly how the agent was set up. */
function snapshotOptions(o) {
	const sp = o.systemPrompt;
	return {
		model: o.model,
		cwd: o.cwd,
		tools: o.tools,
		allowedTools: o.allowedTools,
		disallowedTools: o.disallowedTools,
		permissionMode: o.permissionMode,
		settingSources: o.settingSources,
		maxTurns: o.maxTurns,
		maxBudgetUsd: o.maxBudgetUsd,
		effort: o.effort,
		mcpServers: o.mcpServers ? Object.keys(o.mcpServers) : [],
		hooks: o.hooks ? Object.keys(o.hooks) : [],
		systemPrompt: typeof sp === "string" ? {
			type: "custom",
			chars: sp.length
		} : sp && !Array.isArray(sp) ? {
			type: sp.type,
			..."append" in sp && { appendChars: sp.append?.length ?? 0 }
		} : void 0
	};
}
// src/core/trace/events.ts
/**
* The trace schema: one JSON object per line in `runs/<run_id>.jsonl`.
*
* Everything downstream (`inloop trace`, evals, replay, the M4 viewer) reads these normalized
* events, never raw SDK messages, so a second agent runtime only has to emit the same shapes
* (ADR-001, ADR-004). Raw SDK messages are still kept as `sdk.message` events so replay can
* reconstruct exactly what happened.
*/
var ROLES = [
	"host",
	"builder",
	"live_edit",
	"prep",
	"doctor",
	"grader"
];
var PromptManifest = z.object({
	files: z.record(z.string(), z.string()),
	hash: z.string(),
	git_sha: z.string().optional(),
	dirty: z.boolean().optional()
});
var Usage = z.object({
	input_tokens: z.number(),
	output_tokens: z.number(),
	cache_read_input_tokens: z.number().optional(),
	cache_creation_input_tokens: z.number().optional()
});
var EVENT_DATA = {
	"run.start": z.object({
		model: z.string(),
		effort: z.string().optional(),
		auth_mode: z.string(),
		sdk_version: z.string(),
		app_version: z.string(),
		prompts: PromptManifest,
		project_head: z.string().optional(),
		options: z.record(z.string(), z.unknown()),
		/** What the run was asked to work from: task/feedback ids and their revision. */
		inputs: z.record(z.string(), z.unknown()).optional()
	}),
	"session.init": z.object({
		session_id: z.string(),
		model: z.string(),
		claude_code_version: z.string(),
		api_key_source: z.string(),
		permission_mode: z.string(),
		tools: z.array(z.string()),
		mcp_servers: z.array(z.object({
			name: z.string(),
			status: z.string()
		})),
		skills: z.array(z.string())
	}),
	/** Every message the app feeds into a session, with provenance. Replay feeds these back. */
	input: z.object({
		id: z.string(),
		source: z.enum([
			"user",
			"app",
			"builder",
			"transcript"
		]),
		text: z.string(),
		line_id: z.string().optional()
	}),
	"transcript.line": z.object({
		line_id: z.string(),
		speaker: z.string(),
		text: z.string()
	}),
	"sdk.message": z.object({ message: z.unknown() }),
	"assistant.text": z.object({ text: z.string() }),
	"tool.call": z.object({
		tool_use_id: z.string(),
		name: z.string(),
		input: z.unknown(),
		reason: z.string().optional(),
		/**
		* Custom tools carry `reason` as an argument. Built-in tools borrow the text just before the
		* call (`preceding_text`), share it with an earlier call in the same response (`shared`), or
		* fall back to the model's summarized thinking (`thinking`).
		*/
		reason_source: z.enum([
			"arg",
			"preceding_text",
			"shared",
			"thinking",
			"missing"
		])
	}),
	"tool.result": z.object({
		tool_use_id: z.string(),
		is_error: z.boolean(),
		content: z.string(),
		latency_ms: z.number().optional()
	}),
	hook: z.object({
		event: z.string(),
		tool_use_id: z.string().optional(),
		decision: z.string().optional(),
		reason: z.string().optional()
	}),
	permission: z.object({
		tool: z.string(),
		tool_use_id: z.string().optional(),
		decision: z.enum(["allow", "deny"]),
		mechanism: z.enum([
			"hook",
			"rule",
			"sdk"
		]),
		reason: z.string()
	}),
	"phase.transition": z.object({
		from: z.string(),
		to: z.string(),
		accepted: z.boolean(),
		missing: z.array(z.string()),
		reason: z.string(),
		forced: z.boolean().optional()
	}),
	"stage.show": z.object({
		item: z.unknown(),
		reason: z.string()
	}),
	"feedback.captured": z.object({
		feedback_id: z.string(),
		text: z.string(),
		line_id: z.string().optional(),
		target: z.string().optional()
	}),
	"task.status": z.object({
		task_id: z.string(),
		from: z.string().optional(),
		to: z.string()
	}),
	"plan.updated": z.object({
		revision: z.string(),
		summary: z.string()
	}),
	"question.queued": z.object({
		question_id: z.string(),
		text: z.string()
	}),
	"decision.recorded": z.object({
		decision_id: z.string(),
		question: z.string(),
		choice: z.string(),
		/** Who actually made the choice: always the user, captured by the app, never the model. */
		via: z.enum([
			"terminal",
			"click",
			"voice",
			"transcript"
		]),
		/** Transcript mode: the cited line, so the host's reading of it can be audited. */
		quote: z.string().optional()
	}),
	"confirmation.captured": z.object({
		/** What was confirmed: the next steps, or a meeting time. Replay matches on this. */
		purpose: z.enum(["next_steps", "booking"]).optional(),
		confirmed: z.boolean(),
		plan_revision: z.string(),
		via: z.string(),
		quote: z.string().optional()
	}),
	"memory.saved": z.object({
		memory_id: z.string(),
		text: z.string(),
		evidence: z.string()
	}),
	"builder.spawn": z.object({
		child_run_id: z.string(),
		kind: z.enum(["build", "live_edit"]),
		task_ids: z.array(z.string()),
		feedback_ids: z.array(z.string())
	}),
	"git.commit": z.object({
		sha: z.string(),
		message: z.string(),
		trailers: z.record(z.string(), z.string())
	}),
	"turn.end": z.object({
		num_turns: z.number(),
		/** Cumulative for the whole query() call. Never sum these. */
		total_cost_usd: z.number(),
		usage: Usage.optional()
	}),
	"meter.warning": z.object({
		kind: z.enum(["api_budget", "plan_window"]).optional(),
		total_cost_usd: z.number(),
		limit_usd: z.number(),
		utilization: z.number().optional()
	}),
	/** Subscription plan usage as reported by the SDK (5-hour and weekly windows, 0..1). */
	"usage.plan": z.object({
		five_hour: z.number().optional(),
		week: z.number().optional(),
		status: z.string().optional()
	}),
	contract_violation: z.object({
		rule: z.string(),
		detail: z.string()
	}),
	error: z.object({
		message: z.string(),
		where: z.string().optional()
	}),
	"run.end": z.object({
		subtype: z.string(),
		is_error: z.boolean(),
		num_turns: z.number(),
		total_cost_usd: z.number(),
		duration_ms: z.number(),
		model_usage: z.record(z.string(), z.unknown()).optional(),
		permission_denials: z.number(),
		errors: z.array(z.string()).optional(),
		result: z.string().optional()
	})
};
z.object({
	v: z.literal(1),
	seq: z.number().int().nonnegative(),
	ts: z.string(),
	run_id: z.string(),
	role: z.enum(ROLES),
	parent_run_id: z.string().optional(),
	meeting_id: z.string().optional(),
	session_id: z.string().optional(),
	type: z.string(),
	data: z.unknown()
});
// src/core/trace/writer.ts
/**
* Appends events to `<dir>/<run_id>.jsonl`, synchronously, so the file order is the event order
* and a crash loses at most the line being written.
*
* Invalid data is a harness bug. Under test it throws so the bug is caught; in normal runs the
* event is still written, with an `invalid` note, because losing trace data is worse than
* keeping imperfect data.
*/
var TraceWriter = class {
	ctx;
	path;
	seq = 0;
	sessionId;
	listeners = [];
	constructor(ctx) {
		this.ctx = ctx;
		mkdirSync(ctx.dir, { recursive: true });
		this.path = join(ctx.dir, `${ctx.runId}.jsonl`);
	}
	get runId() {
		return this.ctx.runId;
	}
	setSessionId(id) {
		this.sessionId = id;
	}
	onEvent(listener) {
		this.listeners.push(listener);
		return () => {
			this.listeners = this.listeners.filter((l) => l !== listener);
		};
	}
	emit(type, data) {
		const parsed = EVENT_DATA[type].safeParse(data);
		if (!parsed.success && process.env.VITEST) throw new Error(`invalid trace event ${type}: ${parsed.error.message}`);
		const event = {
			v: 1,
			seq: this.seq++,
			ts: (/* @__PURE__ */ new Date()).toISOString(),
			run_id: this.ctx.runId,
			role: this.ctx.role,
			...this.ctx.parentRunId && { parent_run_id: this.ctx.parentRunId },
			...this.ctx.meetingId && { meeting_id: this.ctx.meetingId },
			...this.sessionId && { session_id: this.sessionId },
			type,
			data,
			...!parsed.success && { invalid: parsed.error.message }
		};
		appendFileSync(this.path, `${JSON.stringify(event)}\n`);
		for (const l of this.listeners) l(event);
		return event;
	}
};
// src/core/builder/screenshot.ts
/**
* Screenshots run in the app process (headless Chromium via Playwright), not in the builder's
* shell, which it doesn't have. That keeps Playwright out of every project and makes every
* screenshot a traced tool call.
*/
var VIEWPORTS = {
	mobile: {
		width: 390,
		height: 844
	},
	desktop: {
		width: 1280,
		height: 800
	}
};
var MAX_SHOT_HEIGHT = 6e3;
var browser;
async function getBrowser() {
	if (!browser) browser = import("playwright").then(({ chromium }) => chromium.launch({ headless: true }));
	return browser;
}
async function closeBrowser() {
	if (browser) await (await browser).close();
	browser = void 0;
}
var TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css",
	".js": "text/javascript",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff2": "font/woff2"
};
function serveSite(siteDir, opts = {}) {
	const root = canonicalize(siteDir);
	const server = createServer((req, res) => {
		try {
			const rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
			if (opts.extras && rel.startsWith("/__inloop/") && opts.extras.handle(rel, req, res)) return;
			const target = canonicalize(join(root, rel.endsWith("/") ? `${rel}index.html` : rel));
			const inside = target.startsWith(root + sep);
			const dotfile = target.slice(root.length).split(sep).some((p) => p.startsWith("."));
			if (!inside || dotfile || !existsSync(target) || !statSync(target).isFile()) {
				res.writeHead(404).end();
				return;
			}
			const type = TYPES[extname(target)] ?? "application/octet-stream";
			res.writeHead(200, {
				"content-type": type,
				"cache-control": "no-store"
			});
			if (opts.extras && extname(target) === ".html") {
				const html = readFileSync(target, "utf8");
				res.end(html.includes("</body>") ? html.replace("</body>", `${opts.extras.inject}</body>`) : html + opts.extras.inject);
			} else res.end(readFileSync(target));
		} catch {
			res.writeHead(400).end();
		}
	});
	return new Promise((resolve) => {
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			resolve({
				origin: `http://127.0.0.1:${port}`,
				server
			});
		});
	});
}
async function screenshotSite(opts) {
	const page = opts.page ?? "index.html";
	const verdict = checkPath(opts.projectDir, join("site", page), "read");
	if (!verdict.ok) throw new Error(verdict.reason);
	mkdirSync(opts.outDir, { recursive: true });
	const b = await getBrowser();
	const { origin, server } = await serveSite(join(opts.projectDir, "site"));
	const shots = [];
	try {
		for (const viewport of opts.viewports ?? ["mobile", "desktop"]) {
			const context = await b.newContext({ viewport: VIEWPORTS[viewport] });
			await context.route("**/*", (route) => route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort());
			const p = await context.newPage();
			await p.goto(`${origin}/${page.split(sep).join("/")}`, { waitUntil: "load" });
			const path = join(opts.outDir, `${opts.label}-${viewport}.png`);
			const target = opts.selector ? p.locator(opts.selector).first() : void 0;
			const buffer = target ? await target.screenshot({
				path,
				timeout: 5e3
			}) : await p.screenshot({
				path,
				fullPage: true,
				clip: {
					x: 0,
					y: 0,
					width: VIEWPORTS[viewport].width,
					height: Math.min(await p.evaluate("document.documentElement.scrollHeight"), MAX_SHOT_HEIGHT)
				}
			});
			shots.push({
				viewport,
				path,
				base64: buffer.toString("base64")
			});
			await context.close();
		}
	} finally {
		server.close();
	}
	return shots;
}
// src/core/builder/builder-tools.ts
var reason$1 = z.string().min(3).describe("One line: why you are doing this, citing task/feedback ids");
var text = (t) => ({ content: [{
	type: "text",
	text: t
}] });
var fail$1 = (t) => ({
	content: [{
		type: "text",
		text: t
	}],
	isError: true
});
/** Files a builder commit may include: the site, plus plan/feedback/questions updated by tools. */
var COMMIT_PATHS = [
	"site",
	"plan.md",
	"feedback.md",
	"questions.md"
];
function builderServer(opts) {
	const { store, trace, state } = opts;
	const runId = trace.runId;
	let shotCount = 0;
	return createSdkMcpServer({
		name: "builder",
		version: "1.0.0",
		alwaysLoad: true,
		tools: [
			tool("screenshot_site", "Screenshot a page of the site (mobile and desktop by default) and return the images. Use after every visible change, and compare the result to the task and the feedback that caused it.", {
				page: z.string().optional().describe("Path under site/, default index.html"),
				selector: z.string().optional().describe("CSS selector to capture just one element"),
				viewport: z.enum([
					"mobile",
					"desktop",
					"both"
				]).optional(),
				reason: reason$1
			}, async (args) => {
				try {
					const viewports = !args.viewport || args.viewport === "both" ? ["mobile", "desktop"] : [args.viewport];
					const shots = await screenshotSite({
						projectDir: store.dir,
						...args.page && { page: args.page },
						...args.selector && { selector: args.selector },
						viewports,
						outDir: join(store.dir, "runs", runId, "shots"),
						label: String(++shotCount).padStart(2, "0")
					});
					return { content: [...shots.map((s) => ({
						type: "image",
						data: s.base64,
						mimeType: "image/png"
					})), {
						type: "text",
						text: `Captured ${shots.map((s) => s.viewport).join(" and ")}.`
					}] };
				} catch (err) {
					return fail$1(`Screenshot failed: ${err.message}`);
				}
			}),
			tool("read_feedback", "Read feedback items from meetings: the acceptance criteria for the tasks that link to them.", {
				ids: z.array(z.string()).optional().describe("Feedback ids; omit for all open feedback"),
				reason: reason$1
			}, async (args) => {
				const items = store.feedback().filter((f) => args.ids?.length ? args.ids.includes(f.id) : f.status === "todo");
				if (!items.length) return text("No matching feedback.");
				return text(items.map((f) => `${f.id} [${f.status}] ${f.text}${f.attrs.target ? ` (pointing at: ${f.attrs.target})` : ""}`).join("\n"));
			}),
			tool("mark_task", "Set a task’s status in plan.md. Mark it \"doing\" when you start, and \"done\" only after you’ve checked a screenshot. Use \"blocked\" with a note if you queued a question.", {
				task_id: z.string(),
				status: z.enum([
					"doing",
					"done",
					"blocked"
				]),
				note: z.string().optional(),
				reason: reason$1
			}, async (args) => {
				try {
					const task = store.setTaskStatus(args.task_id, args.status, args.note);
					state.statusChanges.push({
						taskId: args.task_id,
						to: args.status
					});
					if (args.status === "done") for (const fb of splitList(task.attrs.fb)) try {
						store.setFeedbackStatus(fb, "done", args.task_id);
					} catch {}
					return text(`${args.task_id} is now ${args.status}.`);
				} catch (err) {
					return fail$1(err.message);
				}
			}),
			tool("queue_question", "Ask the person something you can’t decide yourself. It goes on the next meeting’s agenda. Then move on to the next task instead of guessing.", {
				text: z.string().min(5),
				task_id: z.string().optional(),
				reason: reason$1
			}, async (args) => {
				const q = store.addQuestion(args.text, runId);
				state.questions.push(q.id);
				if (args.task_id) try {
					store.setTaskStatus(args.task_id, "blocked", `waiting on ${q.id}`);
					state.statusChanges.push({
						taskId: args.task_id,
						to: "blocked"
					});
				} catch {}
				return text(`Queued ${q.id} for the next meeting.`);
			}),
			tool("commit_task", "Commit your work on one task. This is the only way to commit: you have no shell or git. One commit per task. The app adds trailers linking the commit to the task, its feedback and this run.", {
				task_id: z.string(),
				message: z.string().min(5).describe("What changed and why, in one or two sentences"),
				reason: reason$1
			}, async (args) => {
				const task = findTask(store.readPlan(), args.task_id);
				if (!task) return fail$1(`No task ${args.task_id} in plan.md.`);
				const trailers = {
					"InLoop-Run": runId,
					"InLoop-Task": args.task_id,
					"InLoop-Feedback": splitList(task.attrs.fb).join(", ")
				};
				try {
					const sha = await commit(store.dir, args.message, trailers, COMMIT_PATHS);
					if (!sha) return fail$1("Nothing to commit: no changes under site/ since the last commit.");
					state.commits.push({
						sha,
						taskId: args.task_id
					});
					trace.emit("git.commit", {
						sha,
						message: args.message,
						trailers
					});
					return text(`Committed ${sha.slice(0, 8)} for ${args.task_id}.`);
				} catch (err) {
					return fail$1(`Commit failed: ${err.message}`);
				}
			})
		]
	});
}
// src/core/builder/queue.ts
/**
* One builder per project at a time. Inside a process, jobs chain on a promise. Across
* processes (two terminals, or the app plus the CLI), a lock file holds the pid of the owner and
* is reclaimed if that process is gone.
*/
var chains = /* @__PURE__ */ new Map();
function enqueue(projectDir, job) {
	const next = (chains.get(projectDir) ?? Promise.resolve()).catch(() => void 0).then(() => withLock(projectDir, job));
	chains.set(projectDir, next);
	return next;
}
var ProjectBusy = class extends Error {};
function alive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
async function withLock(projectDir, job) {
	const dir = join(projectDir, ".inloop");
	const lock = join(dir, "builder.lock");
	mkdirSync(dir, { recursive: true });
	let fd;
	try {
		fd = openSync(lock, "wx");
	} catch {
		const owner = Number(readFileSync(lock, "utf8"));
		if (owner && alive(owner) && owner !== process.pid) throw new ProjectBusy(`another builder (pid ${owner}) is already working on this project`);
		rmSync(lock, { force: true });
		fd = openSync(lock, "wx");
	}
	writeSync(fd, String(process.pid));
	closeSync(fd);
	try {
		return await job();
	} finally {
		rmSync(lock, { force: true });
	}
}
// src/core/builder/builder.ts
var BUILDER_TOOLS = [
	"Read",
	"Write",
	"Edit",
	"Glob",
	"Grep",
	"Skill"
];
var PROJECT_SKILLS = [
	"site-quality",
	"plan-format",
	"meeting-recap"
];
/** Queues a builder run for the project. Only one runs per project at a time. */
function runBuilder(store, config, job) {
	return enqueue(store.dir, () => execute(store, config, job));
}
async function execute(baseStore, config, job) {
	const runId = job.runId ?? timeId("run");
	const role = job.kind === "live_edit" ? "live_edit" : "builder";
	const trace = new TraceWriter({
		dir: join(baseStore.dir, "runs"),
		runId,
		role,
		...job.parentRunId && { parentRunId: job.parentRunId },
		...job.meetingId && { meetingId: job.meetingId }
	});
	if (job.onEvent) trace.onEvent(job.onEvent);
	const store = baseStore.withTrace(trace);
	const state = {
		commits: [],
		statusChanges: [],
		questions: []
	};
	const caps = job.kind === "live_edit" ? config.caps.liveEdit : config.caps.build;
	const effort = job.kind === "live_edit" ? config.effort.liveEdit : config.effort.builder;
	const root = canonicalize(store.dir);
	const startHead = await head(root);
	const contract = (lastMessage) => {
		if (state.commits.length || state.questions.length) return void 0;
		if (/^\s*NO_COMMIT:/m.test(lastMessage)) return void 0;
		return "You have not committed any work. Finish the current task and call commit_task, or explain why not in a line starting with NO_COMMIT:.";
	};
	const options = {
		model: config.models.builder,
		effort,
		cwd: root,
		systemPrompt: {
			type: "preset",
			preset: "claude_code",
			append: loadPrompt("builder.md")
		},
		settingSources: ["project"],
		skills: PROJECT_SKILLS,
		settings: {
			includeGitInstructions: false,
			attribution: {
				commit: "",
				pr: ""
			}
		},
		tools: BUILDER_TOOLS,
		allowedTools: [...BUILDER_TOOLS, "mcp__builder__*"],
		disallowedTools: denyRules(root),
		permissionMode: "dontAsk",
		mcpServers: { builder: builderServer({
			store,
			trace,
			state
		}) },
		hooks: {
			PreToolUse: [{ hooks: [guardHook({
				role,
				projectRoot: root,
				allowedTools: [...BUILDER_TOOLS, "mcp__builder__"],
				trace
			})] }],
			Stop: [{ hooks: [stopHook({
				trace,
				check: async (m) => contract(m)
			})] }]
		},
		maxTurns: caps.maxTurns,
		maxBudgetUsd: caps.maxBudgetUsd,
		env: authEnv(config.auth),
		...job.abortController && { abortController: job.abortController }
	};
	const plan = store.readPlan();
	const outcome = await new ClaudeAgentRuntime().run({
		trace,
		prompt: buildPrompt(job, plan),
		options,
		meta: {
			model: config.models.builder,
			effort,
			authMode: config.auth.mode,
			...startHead && { projectHead: startHead },
			inputs: {
				kind: job.kind,
				plan_revision: store.planRevision(),
				task_ids: job.taskIds ?? [],
				feedback_ids: job.feedbackIds ?? [],
				...job.instruction && { instruction: job.instruction }
			}
		}
	});
	const violations = [];
	if (contract(outcome.result ?? "")) violations.push("no commit, no question, and no NO_COMMIT reason");
	const after = store.readPlan();
	for (const c of state.commits) {
		const status = findTask(after, c.taskId)?.status;
		if (status !== "done" && status !== "blocked") violations.push(`${c.taskId} was committed but is ${status ?? "missing"}, not done or blocked`);
	}
	if (await hasChanges(root, ["site"])) violations.push("uncommitted changes left in site/");
	for (const v of violations) trace.emit("contract_violation", {
		rule: "builder-run",
		detail: v
	});
	return {
		runId,
		tracePath: trace.path,
		outcome,
		state,
		violations
	};
}
function buildPrompt(job, plan) {
	if (job.kind === "live_edit") return [
		"LIVE EDIT during a meeting. The person is waiting, so make the smallest change that does what they asked, then screenshot, mark the task done and commit it.",
		`Request: ${job.instruction ?? "(none given)"}`,
		job.taskIds?.length ? `Task: ${job.taskIds.join(", ")}` : "",
		job.feedbackIds?.length ? `Feedback: ${job.feedbackIds.join(", ")} (read it with read_feedback)` : "",
		"Do only this one change. End with a one-sentence summary of what changed, which the host will tell the person."
	].filter(Boolean).join("\n");
	const open = allTasks(plan).filter((t) => t.status === "todo" || t.status === "doing");
	const first = job.taskIds?.length ? job.taskIds.join(", ") : nextTask(plan)?.id;
	return [
		`Work through plan.md. There are ${open.length} open tasks.`,
		first ? `Start with ${first}.` : "There are no open tasks. Check the plan, and if nothing needs doing, end with NO_COMMIT:.",
		"Work task by task, following your instructions, until the open tasks are done or blocked or your budget runs low."
	].join(" ");
}
// src/core/meeting/agreement.ts
/**
* Cheap, explainable guards on what counts as the person agreeing. They exist because evals
* caught the host citing "I'm honestly not sure about the plan yet" as an OK and filing "Yes,
* that's exactly it." as feedback. They are heuristics, so records keep the quoted line for audit.
*/
var normalize = (t) => t.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, "\"");
/** Negative words that don't mean "no" in context. Removed before looking for hesitation. */
var POSITIVE_IDIOMS = /\b(no (changes|problem|worries|notes|complaints)( needed)?|not a problem|nothing to change)\b/g;
var HESITATION = /\b(not|no|nope|never|don't|do not|doesn't|can't|cannot|won't|isn't|aren't|wouldn't|shouldn't|unsure|maybe|perhaps|later|hmm|wait|hold on|let me think|think about it|sleep on it|check my calendar|get back to you)\b/;
var AGREEMENT = /\b(yes|yeah|yep|yup|sure|sounds (good|great|right)|works|exactly|perfect|great|ok|okay|agreed|deal|let's do it|that's (it|right|perfect)|go for it|fine|love it)\b/;
/**
* True when the line agrees: some clause affirms, and no clause hesitates or negates.
* "Yes, I can't attend then." and "That is not okay." are not agreement; "Yes, no changes
* needed." is.
*/
function readsAsAgreement(text) {
	const clauses = normalize(text).replace(POSITIVE_IDIOMS, " fine ").split(/[.;,!?]|\bbut\b|\bthough\b/).map((c) => c.trim()).filter(Boolean);
	if (clauses.some((c) => HESITATION.test(c))) return false;
	return clauses.some((c) => AGREEMENT.test(c));
}
var AGREEMENT_PHRASES = [
	"that's exactly it",
	"that's perfect",
	"that's right",
	"that's it",
	"exactly right",
	"sounds good",
	"sounds great",
	"works for me",
	"love it",
	"yes",
	"yeah",
	"yep",
	"yup",
	"okay",
	"ok",
	"sure",
	"exactly",
	"perfect",
	"great",
	"agreed"
];
/** True when the text is nothing but agreement ("Yes, exactly.", "Yes, that's perfect!"). */
function isBareAgreement(text) {
	let rest = ` ${normalize(text).replace(/[^a-z' ]/g, " ")} `;
	for (const p of AGREEMENT_PHRASES) rest = rest.replaceAll(` ${p} `, " ").replaceAll(` ${p} `, " ");
	return rest.trim() === "" && normalize(text).trim() !== "";
}
// src/core/meeting/phase.ts
/**
* The meeting state machine. Code owns the phases; the host can only *request* a transition
* (`advance_phase`), and this pure reducer decides. A rejected request comes back with exactly
* what's missing, which the host sees as the tool result.
*
*   opening → review ⇄ feedback → close ⇄ (back to feedback) → schedule → ended
*
* Nothing ends on a timer. The app can force `close` (e.g. the cost meter ran out), but even
* then the meeting only ends after next steps are confirmed and the next meeting is scheduled or
* explicitly declined.
*/
var PHASES = [
	"opening",
	"review",
	"feedback",
	"close",
	"schedule",
	"ended"
];
var NEXT = {
	opening: ["review", "feedback"],
	review: ["feedback", "close"],
	feedback: ["review", "close"],
	close: ["feedback", "schedule"],
	schedule: ["close", "ended"],
	ended: []
};
var initialFacts = (planRevision) => ({
	agendaShown: false,
	planUpdated: false,
	pendingEdits: 0,
	currentPlanRevision: planRevision,
	scheduled: false,
	scheduleDeclined: false
});
/** What has to be true to *enter* each phase. */
function requirements(to, f) {
	const missing = [];
	switch (to) {
		case "review":
		case "feedback":
			if (!f.agendaShown) missing.push("show the agenda or opening on stage first (show_on_stage)");
			break;
		case "close":
			if (f.pendingEdits > 0) missing.push(`wait for ${f.pendingEdits} live edit(s) to finish`);
			if (!f.planUpdated) missing.push("update the plan with what was agreed (update_plan)");
			break;
		case "schedule":
			if (!f.confirmation?.confirmed) missing.push("read the next steps back and get the person’s OK (request_confirmation)");
			else if (f.confirmation.planRevision !== f.currentPlanRevision) missing.push("the plan changed after the person confirmed it; confirm again (request_confirmation)");
			break;
		case "ended":
			missing.push(...requirements("schedule", f));
			if (f.pendingEdits > 0) missing.push(`wait for ${f.pendingEdits} live edit(s) to finish`);
			if (!f.scheduled && !f.scheduleDeclined) missing.push("schedule the next meeting, or record that the person declined (schedule_meeting)");
			break;
		case "opening": missing.push("a meeting cannot go back to opening");
	}
	return missing;
}
function canTransition(from, to, facts) {
	if (from === to) return {
		ok: false,
		missing: [`already in ${to}`]
	};
	if (!NEXT[from].includes(to)) return {
		ok: false,
		missing: [`can't go from ${from} to ${to}; next can be: ${NEXT[from].join(", ") || "nothing"}`]
	};
	const missing = requirements(to, facts);
	return missing.length ? {
		ok: false,
		missing
	} : { ok: true };
}
/** Unmet conditions for each phase reachable from here, shown to the host every turn. */
function blockers(from, facts) {
	const out = {};
	for (const to of NEXT[from]) {
		const missing = requirements(to, facts);
		if (missing.length) out[to] = missing;
	}
	return out;
}
// src/core/meeting/stage.ts
/**
* What can be on the stage. The stage is data, not a slide deck: the CLI renders these as text
* and opens the site in a browser, the Electron app (M3) renders them as UI with click-to-point,
* and an async email check-in could render them as an email. Slides are one option, never forced.
*/
var DecisionOption = z.object({
	id: z.string().describe("Short label the person can say or click, e.g. \"A\""),
	label: z.string(),
	detail: z.string().optional().describe("One-line tradeoff"),
	page: z.string().optional().describe("A site page that previews this option")
});
var StageItemSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("site"),
		page: z.string().optional().describe("Path under site/, default index.html"),
		selector: z.string().optional().describe("CSS selector to point at one element"),
		caption: z.string().optional()
	}),
	z.object({
		kind: z.literal("before_after"),
		page: z.string().optional(),
		before: z.string().describe("Commit sha or \"last-meeting\""),
		caption: z.string().optional()
	}),
	z.object({
		kind: z.literal("slide"),
		title: z.string(),
		bullets: z.array(z.string()).max(5)
	}),
	z.object({
		kind: z.literal("decision"),
		question: z.string(),
		options: z.array(DecisionOption).min(2).max(4)
	}),
	z.object({
		kind: z.literal("question"),
		question_id: z.string().optional(),
		text: z.string()
	}),
	z.object({
		kind: z.literal("text"),
		title: z.string().optional(),
		body: z.string()
	}),
	z.object({
		kind: z.literal("agenda"),
		items: z.array(z.string()).min(1).max(7)
	})
]);
// src/core/meeting/host-tools.ts
var reason = z.string().min(3).describe("One line: why, tied to what is on stage or what the person said");
var lineId = z.string().optional().describe("Transcript line id (e.g. \"L12\") where the person said this");
var ok = (t) => ({ content: [{
	type: "text",
	text: t
}] });
var fail = (t) => ({
	content: [{
		type: "text",
		text: t
	}],
	isError: true
});
var PlanOpSchema = z.discriminatedUnion("op", [
	z.object({
		op: z.literal("set_title"),
		title: z.string()
	}),
	z.object({
		op: z.literal("set_goal"),
		text: z.string().describe("The brief: who it’s for, what it must do, what done looks like")
	}),
	z.object({
		op: z.literal("add_phase"),
		title: z.string()
	}),
	z.object({
		op: z.literal("add_task"),
		phase: z.string(),
		text: z.string().describe("One concrete, checkable change"),
		feedback_ids: z.array(z.string()).optional()
	}),
	z.object({
		op: z.literal("edit_task"),
		task_id: z.string(),
		text: z.string()
	}),
	z.object({
		op: z.literal("drop_task"),
		task_id: z.string()
	})
]);
function hostServer(ctx) {
	const { store, trace, channel, state, meetingId } = ctx;
	const syncRevision = () => {
		state.facts.currentPlanRevision = store.planRevision();
	};
	return createSdkMcpServer({
		name: "host",
		version: "1.0.0",
		alwaysLoad: true,
		tools: [
			tool("show_on_stage", "Put something on the stage: the site (optionally pointing at one element), a before/after, an agenda, a decision with options, a question, a short slide, or text. Show before you talk about it.", {
				item: StageItemSchema,
				reason
			}, async (args) => {
				state.stage = args.item;
				state.facts.agendaShown = true;
				trace.emit("stage.show", {
					item: args.item,
					reason: args.reason
				});
				await channel.show(args.item);
				return ok("On stage.");
			}),
			tool("capture_feedback", "Record one piece of feedback from the person, in their words, tied to what was on stage. One call per distinct point.", {
				text: z.string().min(3),
				target: z.string().optional().describe("What it’s about: a CSS selector, page, or segment id"),
				line_id: lineId,
				reason
			}, async (args) => {
				if (isBareAgreement(args.text)) return fail("That is agreement, not feedback about the work. Use request_confirmation for a yes.");
				const target = args.target ?? (state.stage?.kind === "site" ? state.stage.selector ?? state.stage.page ?? "site" : void 0);
				return ok(`Captured ${store.addFeedback({
					text: args.text,
					meetingId,
					...target && { target },
					...args.line_id && { lineId: args.line_id }
				}).id}.`);
			}),
			tool("update_plan", "Change plan.md: set the title or goal, add phases, or add, edit or drop tasks. Link tasks to the feedback that caused them. Returns new task ids.", {
				ops: z.array(PlanOpSchema).min(1),
				summary: z.string().describe("What changed, in one line"),
				reason
			}, async (args) => {
				try {
					const { added, revision } = store.updatePlan(args.ops, args.summary);
					state.facts.planUpdated = true;
					syncRevision();
					return ok(`Plan updated (revision ${revision}).${added.length ? ` New tasks: ${added.join(", ")}.` : ""}`);
				} catch (err) {
					return fail(err.message);
				}
			}),
			tool("queue_question", "Save a question for later, when it can’t be answered now. It goes on the next agenda.", {
				text: z.string().min(5),
				reason
			}, async (args) => ok(`Queued ${store.addQuestion(args.text, meetingId).id}.`)),
			tool("answer_question", "Record the person’s answer to an open question (from questions.md).", {
				question_id: z.string(),
				answer: z.string(),
				line_id: lineId,
				reason
			}, async (args) => {
				try {
					store.answerQuestion(args.question_id, args.answer);
					return ok(`Recorded the answer to ${args.question_id}.`);
				} catch (err) {
					return fail(err.message);
				}
			}),
			tool("ask_decision", "Offer the person a choice (2–4 options, labeled A, B, …) and record what they pick. They can click or say it. Live, this waits for their answer. For a transcript, give line_id and option_id for where they chose.", {
				question: z.string(),
				options: z.array(z.object({
					id: z.string(),
					label: z.string(),
					detail: z.string().optional(),
					page: z.string().optional()
				})).min(2).max(4),
				line_id: lineId,
				option_id: z.string().optional().describe("Transcript mode only: the option the person chose"),
				reason
			}, async (args) => {
				const item = {
					kind: "decision",
					question: args.question,
					options: args.options
				};
				state.stage = item;
				trace.emit("stage.show", {
					item,
					reason: args.reason
				});
				await channel.show(item);
				const r = await channel.choose(args.question, args.options, {
					...args.line_id && { lineId: args.line_id },
					...args.option_id && { optionId: args.option_id }
				});
				if (!r.ok) return fail(`No decision recorded: ${r.error}`);
				const option = args.options.find((o) => o.id === r.optionId);
				const dec = store.addDecision({
					question: args.question,
					choice: `${option.id}: ${option.label}`,
					via: r.via,
					meetingId,
					...r.quote && { quote: r.quote },
					...args.line_id && { lineId: args.line_id }
				});
				return ok(`The person chose ${option.id} (${option.label}). Recorded as ${dec.id}.`);
			}),
			tool("request_live_edit", "Ask the builder to make a small change now, while you keep talking. Returns immediately with an edit id; you’ll get a \"[builder]\" message when it’s done. Never say it’s done before that message arrives.", {
				instruction: z.string().min(5).describe("Exactly what to change, and where"),
				feedback_ids: z.array(z.string()).min(1).describe("Capture the feedback first, then pass its id"),
				task_id: z.string().optional(),
				reason
			}, async (args) => {
				if (!ctx.requestLiveEdit) return fail("Live edits aren’t available in this mode. Add a task with update_plan instead.");
				return ok(`Queued ${ctx.requestLiveEdit({
					instruction: args.instruction,
					feedbackIds: args.feedback_ids,
					...args.task_id && { taskId: args.task_id }
				})}. Tell the person it's underway; I'll message you when it's done.`);
			}),
			tool("request_confirmation", "Read the next steps back and ask the person to confirm. The app captures their yes or no. Required before scheduling; any plan change after this invalidates it. For a transcript, give the line_id where they agreed.", {
				summary: z.string().describe("Decisions and next steps, exactly as you read them back"),
				line_id: lineId,
				reason
			}, async (args) => {
				syncRevision();
				const r = await channel.confirm(args.summary, args.line_id ? { lineId: args.line_id } : void 0);
				if (!r.ok) return fail(`Not confirmed: ${r.error}`);
				state.facts.confirmation = {
					confirmed: r.confirmed,
					planRevision: state.facts.currentPlanRevision
				};
				trace.emit("confirmation.captured", {
					purpose: "next_steps",
					confirmed: r.confirmed,
					plan_revision: state.facts.currentPlanRevision,
					via: r.via,
					...r.quote && { quote: r.quote }
				});
				return ok(r.confirmed ? "The person confirmed." : "The person did not confirm. Ask what to change.");
			}),
			tool("remember", "Save something about how this person likes to work, so future meetings adapt (for example \"keep meetings to 15 minutes\"). Use key and value only for a known preference (e.g. meeting.lengthMinutes). Tell the person what you saved.", {
				text: z.string(),
				evidence: z.string().describe("What they said that shows this"),
				key: z.string().optional(),
				value: z.string().optional(),
				reason
			}, async (args) => {
				return ok(`Saved ${store.addMemory({
					text: args.text,
					evidence: args.evidence,
					meetingId,
					...args.key && { key: args.key },
					...args.value && { value: args.value }
				}).id}.`);
			}),
			tool("schedule_meeting", "Book the next meeting once the person has agreed a time, or record that they declined. Propose a time first; the app asks the person to confirm it before booking. For a transcript, give the line_id where they agreed the time.", {
				when: z.string().optional().describe("ISO 8601 date-time with timezone, e.g. 2026-10-30T10:00:00-07:00"),
				agenda: z.array(z.string()).max(6).optional(),
				declined: z.boolean().optional(),
				line_id: lineId,
				reason
			}, async (args) => {
				if (args.declined) {
					state.facts.scheduleDeclined = true;
					return ok("Recorded: no next meeting booked.");
				}
				if (!args.when || Number.isNaN(Date.parse(args.when))) return fail("Give `when` as an ISO 8601 date-time, e.g. 2026-10-30T10:00:00-07:00.");
				if (Date.parse(args.when) < Date.now()) return fail(`${args.when} is in the past.`);
				const when = new Date(args.when).toLocaleString("en-US", {
					weekday: "long",
					month: "short",
					day: "numeric",
					hour: "numeric",
					minute: "2-digit"
				});
				const consent = await channel.confirm(`Book the next meeting for ${when}?`, args.line_id ? { lineId: args.line_id } : void 0);
				if (!consent.ok) return fail(`Not booked: ${consent.error}. Ask the person when suits them.`);
				trace.emit("confirmation.captured", {
					purpose: "booking",
					confirmed: consent.confirmed,
					plan_revision: store.planRevision(),
					via: consent.via,
					...consent.quote && { quote: consent.quote }
				});
				if (!consent.confirmed) return fail("The person said no to that time. Ask what suits them.");
				store.upsertMeeting({
					id: `mtg_next_${meetingId.slice(4)}`,
					mode: "live",
					status: "scheduled",
					scheduled_for: args.when,
					agenda: args.agenda ?? []
				});
				state.facts.scheduled = true;
				return ok(`Booked for ${args.when}. (Calendar invites come in a later version.)`);
			}),
			tool("advance_phase", `Move the meeting to another phase (${PHASES.join(", ")}). The app checks the conditions and tells you what's missing.`, {
				to: z.enum(PHASES),
				reason
			}, async (args) => {
				syncRevision();
				const from = state.phase;
				const r = canTransition(from, args.to, state.facts);
				trace.emit("phase.transition", {
					from,
					to: args.to,
					accepted: r.ok,
					missing: r.ok ? [] : r.missing,
					reason: args.reason
				});
				if (!r.ok) return fail(`Still in ${from}. Before ${args.to}: ${r.missing.join("; ")}.`);
				state.phase = args.to;
				return ok(args.to === "ended" ? "Meeting ended. Say a short goodbye." : `Now in ${args.to}.`);
			})
		]
	});
}
// src/core/meeting/inbox.ts
/**
* The single, ordered stream of messages into the host's session (Codex review #7). Every
* message has a source and an id and is traced as an `input` event. Replay (M2) feeds these
* same events back in.
*
* Only real user input is stamped `origin: human`. App and builder messages arrive as channel
* messages, so neither the model nor the harness can mistake "[builder] done" for something the
* person said.
*/
var Inbox = class {
	trace;
	queue = [];
	waiting;
	closed = false;
	constructor(trace) {
		this.trace = trace;
	}
	push(msg, prefix = "") {
		if (this.closed) throw new Error("inbox is closed");
		const id = timeId("msg");
		this.trace.emit("input", {
			id,
			source: msg.source,
			text: msg.text,
			...msg.lineId && { line_id: msg.lineId }
		});
		const sdk = {
			type: "user",
			message: {
				role: "user",
				content: `${prefix}${msg.source === "user" || msg.source === "transcript" ? "" : `[${msg.source}] `}${msg.text}`
			},
			parent_tool_use_id: null,
			origin: msg.source === "user" ? { kind: "human" } : {
				kind: "channel",
				server: "inloop"
			}
		};
		if (this.waiting) {
			const resolve = this.waiting;
			this.waiting = void 0;
			resolve({
				value: sdk,
				done: false
			});
		} else this.queue.push(sdk);
		return id;
	}
	close() {
		this.closed = true;
		if (this.waiting) {
			this.waiting({
				value: void 0,
				done: true
			});
			this.waiting = void 0;
		}
	}
	/** Messages pushed but not yet read by the session. */
	get pending() {
		return this.queue.length;
	}
	get isClosed() {
		return this.closed;
	}
	[Symbol.asyncIterator]() {
		return { next: () => {
			const value = this.queue.shift();
			if (value) return Promise.resolve({
				value,
				done: false
			});
			if (this.closed) return Promise.resolve({
				value: void 0,
				done: true
			});
			return new Promise((resolve) => {
				this.waiting = resolve;
			});
		} };
	}
};
// src/core/meeting/prepare.ts
/**
* Builds the presenter script before the host goes live. It's deterministic code, not a model
* call: it costs nothing, it's instant, and "why did the meeting open with X?" always has a
* plain answer. The host turns each `say` hint into its own short words, and the person picks
* where to dive in.
*
* It also decides `prepStatus`: if nothing was built since the last meeting (the Mac was off,
* or the budget ran out), the host offers to reschedule instead of presenting nothing.
*/
async function prepareMeeting(store, meetingId) {
	const last = store.lastHeldMeeting();
	if (!last) return onboardingScript(meetingId);
	const plan = store.readPlan();
	const lines = await commitsSince(store.dir, last.base_commit);
	const built = [];
	for (const line of lines) {
		const [sha, ...rest] = line.split(" ");
		const trailers = await trailersOf(store.dir, sha);
		if (trailers["InLoop-Run"]) built.push({
			sha,
			subject: rest.join(" "),
			...trailers["InLoop-Task"] && { taskId: trailers["InLoop-Task"] }
		});
	}
	const open = allTasks(plan).filter((t) => t.status === "todo" || t.status === "doing");
	const blocked = allTasks(plan).filter((t) => t.status === "blocked");
	const questions = store.questions().filter((q) => q.status === "todo");
	const prepStatus = built.length === 0 ? "nothing_new" : open.length ? "partial" : "ready";
	const segments = [];
	const agenda = [
		built.length ? `What changed (${built.length} update${built.length > 1 ? "s" : ""})` : "Status: nothing new was built",
		...questions.length ? [`${questions.length} question${questions.length > 1 ? "s" : ""} for you`] : [],
		"Your feedback",
		"Next steps and the next meeting"
	];
	segments.push({
		id: "opening",
		title: "Opening",
		say: prepStatus === "nothing_new" ? "Nothing new was built since last time, probably because the app wasn’t running. Offer to reschedule, or switch to a quick check-in." : `Since last time: ${built.length} change${built.length > 1 ? "s" : ""}. List them in one breath and ask where they want to start.`,
		stage: {
			kind: "agenda",
			items: agenda
		},
		prompt: "Where do you want to start?"
	});
	for (const b of built) {
		const task = b.taskId ? findTask(plan, b.taskId) : void 0;
		segments.push({
			id: `change-${b.sha.slice(0, 7)}`,
			title: task?.text ?? b.subject,
			say: `Show it and say what changed in one sentence: ${b.subject}`,
			stage: {
				kind: "site",
				caption: task?.text ?? b.subject
			},
			prompt: "Does this work for you?"
		});
	}
	for (const q of questions) segments.push({
		id: q.id,
		title: "Question",
		say: `Ask: ${q.text}`,
		stage: {
			kind: "question",
			question_id: q.id,
			text: q.text
		}
	});
	if (blocked.length) segments.push({
		id: "blocked",
		title: "Blocked",
		say: `${blocked.length} task(s) are blocked on your answers.`,
		stage: {
			kind: "text",
			title: "Blocked tasks",
			body: blocked.map((t) => `${t.id}: ${t.text}`).join("\n")
		}
	});
	segments.push({
		id: "next",
		title: "Next steps",
		say: `Next up: ${open.slice(0, 3).map((t) => t.text).join("; ") || "nothing planned; ask what’s next"}.`,
		stage: {
			kind: "slide",
			title: "Next up",
			bullets: open.slice(0, 3).map((t) => t.text)
		}
	});
	return {
		meetingId,
		kind: "regular",
		prepStatus,
		segments
	};
}
function onboardingScript(meetingId) {
	return {
		meetingId,
		kind: "onboarding",
		prepStatus: "ready",
		segments: [
			{
				id: "welcome",
				title: "Welcome",
				say: "Say in one sentence how this works: we meet, I build in between, and next time I show you what changed. Then ask what we’re building.",
				stage: {
					kind: "agenda",
					items: [
						"What are we building?",
						"Who is it for?",
						"What does done look like?",
						"First plan",
						"Next meeting"
					]
				},
				prompt: "What are we building?"
			},
			{
				id: "audience",
				title: "Who it’s for",
				say: "Ask who it’s for and what they need from it.",
				stage: {
					kind: "text",
					title: "Who is it for?",
					body: ""
				}
			},
			{
				id: "done",
				title: "What done looks like",
				say: "Ask what would make this a success, and what must be on it.",
				stage: {
					kind: "text",
					title: "What does done look like?",
					body: ""
				}
			},
			{
				id: "plan",
				title: "First plan",
				say: "Propose a short first phase (3–5 tasks) and write it with update_plan.",
				stage: {
					kind: "text",
					title: "First plan",
					body: ""
				}
			}
		]
	};
}
// src/core/meeting/session.ts
/** How long the session must stay quiet after a result before we treat the host as done. */
var SETTLE_MS = 400;
async function runMeeting(baseStore, config, channel, opts = {}) {
	const meetingId = timeId("mtg");
	const runId = timeId("run");
	const trace = new TraceWriter({
		dir: join(baseStore.dir, "runs"),
		runId,
		role: "host",
		meetingId
	});
	if (opts.onEvent) trace.onEvent(opts.onEvent);
	const store = baseStore.withTrace(trace);
	const root = canonicalize(store.dir);
	const baseCommit = await head(root);
	const startedAt = (/* @__PURE__ */ new Date()).toISOString();
	const script = await prepareMeeting(store, meetingId);
	store.write(`meetings/${meetingId}/script.json`, `${JSON.stringify(script, null, 2)}\n`);
	store.upsertMeeting({
		id: meetingId,
		mode: channel.mode,
		status: "in_progress",
		started_at: startedAt,
		agenda: script.segments.map((s) => s.title),
		prep_status: script.prepStatus,
		run_id: runId,
		...baseCommit && { base_commit: baseCommit }
	});
	const state = {
		phase: "opening",
		facts: initialFacts(store.planRevision()),
		liveEdits: /* @__PURE__ */ new Map()
	};
	const inbox = new Inbox(trace);
	const transcript = [];
	const liveEditRuns = [];
	const editPromises = [];
	let costSoFar = 0;
	let warned = false;
	let busy = false;
	let settleTimer;
	let idleWaiters = [];
	const markBusy = () => {
		busy = true;
		if (settleTimer) clearTimeout(settleTimer);
	};
	let stopped = false;
	const releaseIdle = () => {
		const waiters = idleWaiters;
		idleWaiters = [];
		for (const w of waiters) w();
	};
	const waitIdle = () => new Promise((resolve) => {
		if (!busy || stopped) resolve();
		else idleWaiters.push(resolve);
	});
	const editsInFlight = () => state.facts.pendingEdits > 0;
	/** Waits until no live edit is running and the host has answered every message, so nothing is
	* lost when the inbox closes. Edits started while draining are waited for too. */
	const drain = async () => {
		while (!stopped && (editsInFlight() || busy)) {
			await Promise.allSettled([...editPromises]);
			await waitIdle();
		}
	};
	const push = (msg, withContext = false) => {
		markBusy();
		inbox.push(msg, withContext ? `${stateBlock()}${contextBlock()}` : stateBlock());
	};
	const stateBlock = () => {
		const pending = [...state.liveEdits].filter(([, e]) => e.status === "queued").map(([id]) => id);
		const blocked = Object.entries(blockers(state.phase, state.facts)).map(([to, m]) => `  to ${to}: ${m.join("; ")}`).join("\n");
		return [
			"<meeting-state>",
			`now: ${(/* @__PURE__ */ new Date()).toString()}`,
			`phase: ${state.phase}`,
			`on stage: ${state.stage ? JSON.stringify(state.stage) : "nothing"}`,
			`live edits in progress: ${pending.join(", ") || "none"}`,
			blocked ? `not yet possible:\n${blocked}` : "all next phases are available",
			billingMode(config) === "subscription" ? `plan usage (account-wide, includes building): ${formatPlan(lastPlanUsage())}` : `est. spend this meeting: $${costSoFar.toFixed(2)} of a $${config.caps.meeting.softLimitUsd.toFixed(2)} soft limit`,
			"</meeting-state>\n\n"
		].join("\n");
	};
	const contextBlock = () => {
		const prefs = Object.entries(store.preferences()).map(([k, v]) => `- ${k}: ${v}`).join("\n");
		const memories = store.memories().map((m) => `- ${m.text}`).join("\n") || "(none yet)";
		const questions = store.questions().filter((q) => q.status === "todo");
		return [
			"<context>",
			`Meeting ${meetingId} (${script.kind}, ${channel.mode}). Prep status: ${script.prepStatus}.`,
			"",
			"## plan.md",
			store.read("plan.md").trim(),
			"",
			"## Open questions",
			questions.map((q) => `- ${q.id}: ${q.text}`).join("\n") || "(none)",
			"",
			"## Decisions so far",
			store.decisions().map((d) => `- ${d.text}`).join("\n") || "(none)",
			"",
			"## Preferences (defaults, adjusted by what we learned)",
			prefs,
			"",
			"## What I have learned about working with this person",
			memories,
			"",
			"## Presenter script (hints; say it in your own words, in whatever order they choose)",
			renderScript(script),
			"</context>\n\n"
		].join("\n");
	};
	const requestLiveEdit = opts.liveEdits ? ({ instruction, feedbackIds, taskId: givenTask }) => {
		const editId = timeId("edit");
		const taskId = givenTask ?? store.updatePlan([{
			op: "add_task",
			phase: "Live edits",
			text: instruction,
			feedback_ids: feedbackIds
		}], `live edit ${editId}`).added[0];
		state.facts.currentPlanRevision = store.planRevision();
		const childRunId = timeId("run");
		state.liveEdits.set(editId, {
			instruction,
			status: "queued"
		});
		state.facts.pendingEdits++;
		liveEditRuns.push(childRunId);
		trace.emit("builder.spawn", {
			child_run_id: childRunId,
			kind: "live_edit",
			task_ids: [taskId],
			feedback_ids: feedbackIds
		});
		channel.note(`Builder started ${editId}: ${instruction}`);
		const job = runBuilder(baseStore, config, {
			kind: "live_edit",
			runId: childRunId,
			parentRunId: runId,
			meetingId,
			instruction,
			feedbackIds,
			taskIds: [taskId]
		}).then((r) => {
			const done = r.state.commits.length > 0 && !r.outcome.isError;
			state.liveEdits.set(editId, {
				instruction,
				status: done ? "done" : "failed"
			});
			return done ? `${editId} done: committed ${r.state.commits.map((c) => c.sha.slice(0, 8)).join(", ")}. Builder says: ${r.outcome.result?.trim().slice(0, 400) ?? ""}` : `${editId} did not finish (${r.outcome.subtype}${r.violations.length ? `; ${r.violations.join("; ")}` : ""}). Nothing was committed.`;
		}).catch((err) => {
			state.liveEdits.set(editId, {
				instruction,
				status: "failed"
			});
			return `${editId} failed: ${err.message}`;
		}).then((summary) => {
			if (!givenTask && state.liveEdits.get(editId)?.status === "failed") {
				store.setTaskStatus(taskId, "dropped", `live edit ${editId} failed`);
				state.facts.currentPlanRevision = store.planRevision();
			}
			state.facts.pendingEdits--;
			channel.note(`[builder] ${summary}`);
			if (!inbox.isClosed) push({
				source: "builder",
				text: summary
			});
		});
		editPromises.push(job);
		return editId;
	} : void 0;
	const recordingChannel = withTranscript(channel, (text) => transcript.push(`Host: ${text}`));
	const ctx = {
		store,
		trace,
		channel: recordingChannel,
		meetingId,
		state,
		...requestLiveEdit && { requestLiveEdit }
	};
	const systemPrompt = loadPrompt("host.md") + (channel.kind === "transcript" ? loadPrompt("host-transcript.md") : "");
	const options = {
		model: config.models.host,
		systemPrompt,
		tools: [],
		settingSources: [],
		skills: [],
		mcpServers: { host: hostServer(ctx) },
		allowedTools: ["mcp__host__*"],
		permissionMode: "dontAsk",
		hooks: { PreToolUse: [{ hooks: [guardHook({
			role: "host",
			projectRoot: root,
			allowedTools: ["mcp__host__"],
			trace
		})] }] },
		env: authEnv(config.auth)
	};
	const onMessage = (m) => {
		opts.onMessage?.(m);
		if (m.type === "assistant" && m.parent_tool_use_id === null) {
			markBusy();
			const text = m.message.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
			if (text) recordingChannel.say(text);
		} else if (m.type === "result") {
			costSoFar = m.total_cost_usd;
			busy = inbox.pending > 0;
			if (busy) return;
			settleTimer = setTimeout(() => {
				if (!busy) releaseIdle();
			}, SETTLE_MS);
		} else if (m.type !== "system") markBusy();
	};
	const running = new ClaudeAgentRuntime().run({
		trace,
		prompt: inbox,
		options,
		meta: {
			model: config.models.host,
			authMode: config.auth.mode,
			...baseCommit && { projectHead: baseCommit },
			inputs: {
				meeting_id: meetingId,
				script_kind: script.kind,
				prep_status: script.prepStatus
			}
		},
		onMessage
	});
	const pump = (async () => {
		try {
			if (channel.kind === "transcript") {
				const turn = await channel.nextTurn();
				if (turn) push({
					source: "transcript",
					text: turn.text,
					lineId: turn.lineId
				}, true);
			} else push({
				source: "app",
				text: "The meeting has started and the person is here. Open the meeting."
			}, true);
			while (true) {
				await waitIdle();
				if (stopped || state.phase === "ended") break;
				const limit = config.caps.meeting.softLimitUsd;
				const window = lastPlanUsage()?.fiveHour?.utilization;
				const subscription = billingMode(config) === "subscription";
				const near = subscription ? (window ?? 0) >= config.caps.meeting.warnAt : costSoFar >= limit * config.caps.meeting.warnAt;
				const over = subscription ? (window ?? 0) >= .97 : costSoFar >= limit;
				if (!warned && near) {
					warned = true;
					trace.emit("meter.warning", {
						kind: subscription ? "plan_window" : "api_budget",
						total_cost_usd: costSoFar,
						limit_usd: limit,
						...window !== void 0 && { utilization: window }
					});
					if (subscription) {
						push({
							source: "app",
							text: `Heads-up: ${Math.round((window ?? 0) * 100)}% of the 5-hour plan window is used. Keep the rest of the meeting short.`
						});
						continue;
					}
				}
				if (over && !["close", "schedule"].includes(state.phase)) {
					trace.emit("phase.transition", {
						from: state.phase,
						to: "close",
						accepted: true,
						missing: [],
						reason: subscription ? "5-hour plan window nearly used up" : "meeting budget used up",
						forced: true
					});
					state.phase = "close";
					push({
						source: "app",
						text: subscription ? "The 5-hour plan window is almost used up, and the builder needs room to work after this. Wrap up now: recap, confirm, schedule." : "The meeting budget is used up. Wrap up now: recap, confirm, schedule."
					});
					continue;
				}
				if (channel.kind === "transcript") break;
				const turn = await channel.nextTurn();
				if (!turn || stopped) break;
				transcript.push(`[${turn.lineId}] You: ${turn.text}`);
				trace.emit("transcript.line", {
					line_id: turn.lineId,
					speaker: "person",
					text: turn.text
				});
				const pointing = turn.target ? ` (pointing at ${turn.target})` : "";
				push({
					source: "user",
					text: `${turn.text}${pointing}`,
					lineId: turn.lineId
				});
			}
			await drain();
		} finally {
			inbox.close();
		}
	})().catch((err) => {
		trace.emit("error", {
			message: err.message,
			where: "meeting pump"
		});
		inbox.close();
	});
	const outcome = await running;
	stopped = true;
	if (settleTimer) clearTimeout(settleTimer);
	releaseIdle();
	inbox.close();
	await Promise.race([pump, new Promise((r) => setTimeout(r, 2e3))]);
	const transcriptPath = writeTranscript(store, meetingId, channel, transcript);
	const rating = state.phase === "ended" ? await channel.rate() : null;
	if (rating && rating.score <= 2) saveEvalCandidate(store.dir, meetingId, runId, rating);
	const record = store.meetings().find((m) => m.id === meetingId);
	store.upsertMeeting({
		...record,
		status: "held",
		ended_at: (/* @__PURE__ */ new Date()).toISOString(),
		transcript: transcriptPath,
		...outcome.sessionId && { session_id: outcome.sessionId },
		...rating && { rating }
	});
	const feedbackCount = store.feedback().filter((f) => f.attrs.mtg === meetingId).length;
	const sha = await commit(root, `Meeting ${startedAt.slice(0, 10)}: ${feedbackCount} feedback item(s), ended in ${state.phase}`, {
		"InLoop-Meeting": meetingId,
		"InLoop-Run": runId
	});
	if (sha) trace.emit("git.commit", {
		sha,
		message: `Meeting ${meetingId}`,
		trailers: { "InLoop-Meeting": meetingId }
	});
	return {
		meetingId,
		runId,
		tracePath: trace.path,
		outcome,
		endedIn: state.phase,
		transcriptPath,
		...sha && { commit: sha },
		liveEditRuns
	};
}
/**
* Wraps a channel to record what the host says. Every method delegates with the *original*
* channel as `this`: a prototype-based wrapper made channels that keep state between calls (the
* app's pending choice) store it on the wrapper, so answers never arrived (Codex review, M3).
*/
function withTranscript(channel, onSay) {
	return {
		kind: channel.kind,
		mode: channel.mode,
		nextTurn: () => channel.nextTurn(),
		say: async (text) => {
			onSay(text);
			await channel.say(text);
		},
		show: (item) => channel.show(item),
		choose: (q, options, evidence) => channel.choose(q, options, evidence),
		confirm: (summary, evidence) => channel.confirm(summary, evidence),
		rate: () => channel.rate(),
		note: (text) => channel.note(text)
	};
}
function renderScript(script) {
	return script.segments.map((s) => `- [${s.id}] ${s.title}: ${s.say}${s.prompt ? ` Ask: "${s.prompt}"` : ""} (stage: ${s.stage.kind})`).join("\n");
}
function writeTranscript(store, meetingId, channel, lines) {
	const date = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
	let rel = `transcripts/${date}.md`;
	for (let n = 2; existsSync(store.path(rel)); n++) rel = `transcripts/${date}-${n}.md`;
	const body = channel.kind === "transcript" && "lines" in channel ? channel.lines.map((l) => `[${l.lineId}] ${l.speaker}: ${l.text}`).join("\n") : lines.join("\n");
	store.write(rel, `# Meeting ${meetingId}\n\n${body}\n`);
	return rel;
}
/** A bad rating is a candidate eval case for M2: the meeting, its trace, and the note. */
function saveEvalCandidate(projectDir, meetingId, runId, rating) {
	const dir = join(inloopHome(), ".inloop", "eval-candidates");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${meetingId}.json`), `${JSON.stringify({
		projectDir,
		meetingId,
		runId,
		rating
	}, null, 2)}\n`);
}
// src/core/preview/live.ts
/**
* The stage's live preview: the same contained site server the screenshots use, plus
* - live reload: the page reloads whenever site/ changes (builder edits, live edits);
* - point mode: click any element to point at it while you talk. The page posts the element's
*   CSS selector and text to the app window, which attaches it to your next turn;
* - highlight: the host can point at an element (`show_on_stage` with a selector).
*/
var LivePreview = class {
	projectDir;
	origin = "";
	server;
	clients = /* @__PURE__ */ new Set();
	watcher;
	constructor(projectDir) {
		this.projectDir = projectDir;
	}
	async start() {
		if (this.origin) return this.origin;
		const site = join(this.projectDir, "site");
		const { origin, server } = await serveSite(site, { extras: {
			inject: "<script src=\"/__inloop/client.js\"><\/script>",
			handle: (path, _req, res) => {
				if (path === "/__inloop/client.js") {
					res.writeHead(200, {
						"content-type": "text/javascript",
						"cache-control": "no-store"
					});
					res.end(CLIENT);
					return true;
				}
				if (path === "/__inloop/events") {
					res.writeHead(200, {
						"content-type": "text/event-stream",
						"cache-control": "no-store",
						connection: "keep-alive"
					});
					res.write(": connected\n\n");
					this.clients.add(res);
					res.on("close", () => this.clients.delete(res));
					return true;
				}
				return false;
			}
		} });
		this.server = server;
		this.origin = origin;
		let timer;
		this.watcher = watch(site, { ignoreInitial: true }).on("all", () => {
			clearTimeout(timer);
			timer = setTimeout(() => this.broadcast("reload"), 150);
		});
		return origin;
	}
	url(page = "index.html") {
		return `${this.origin}/${page.replace(/^\/+/, "")}`;
	}
	broadcast(event) {
		for (const c of this.clients) c.write(`event: ${event}\ndata: {}\n\n`);
	}
	async stop() {
		await this.watcher?.close();
		for (const c of this.clients) c.end();
		this.server?.close();
		this.origin = "";
	}
};
/** Runs inside the previewed page. Plain JS, no dependencies. */
var CLIENT = `(() => {
  const es = new EventSource('/__inloop/events');
  es.addEventListener('reload', () => location.reload());
  let pointing = false, hovered = null;
  const style = document.createElement('style');
  style.textContent = '.__inloop-hover{outline:2px dashed #d9662b!important;outline-offset:2px;cursor:crosshair!important}.__inloop-mark{outline:3px solid #d9662b!important;outline-offset:4px;transition:outline-color .3s}';
  document.head.appendChild(style);
  function selectorFor(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    while (el && el.nodeType === 1 && el !== document.body && parts.length < 4) {
      let part = el.tagName.toLowerCase();
      const cls = [...el.classList].filter(c => !c.startsWith('__inloop')).slice(0, 2);
      if (cls.length) part += '.' + cls.map(c => CSS.escape(c)).join('.');
      else if (el.parentElement) {
        const same = [...el.parentElement.children].filter(c => c.tagName === el.tagName);
        if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(el) + 1) + ')';
      }
      parts.unshift(part);
      if (el.id) break;
      el = el.parentElement;
    }
    return parts.join(' > ');
  }
  document.addEventListener('mouseover', e => {
    if (!pointing) return;
    hovered && hovered.classList.remove('__inloop-hover');
    hovered = e.target; hovered.classList.add('__inloop-hover');
  }, true);
  document.addEventListener('click', e => {
    if (!pointing) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.target;
    el.classList.remove('__inloop-hover');
    parent.postMessage({ type: 'inloop:pointed', selector: selectorFor(el), text: (el.innerText || el.alt || '').trim().slice(0, 120) }, '*');
  }, true);
  window.addEventListener('message', e => {
    const m = e.data || {};
    if (m.type === 'inloop:point-mode') {
      pointing = !!m.on;
      if (!pointing && hovered) hovered.classList.remove('__inloop-hover');
    }
    if (m.type === 'inloop:highlight') {
      document.querySelectorAll('.__inloop-mark').forEach(x => x.classList.remove('__inloop-mark'));
      const el = m.selector && document.querySelector(m.selector);
      if (el) { el.classList.add('__inloop-mark'); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    }
  });
})();`;
// src/core/project/scaffold.ts
var TEMPLATE = join(PACKAGE_ROOT, "templates", "project");
function projectDir(name, home = inloopHome()) {
	if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error("project names are lowercase letters, digits and dashes, e.g. \"bakery-site\"");
	return join(home, name);
}
function openProject(name, home = inloopHome()) {
	const dir = projectDir(name, home);
	if (!existsSync(join(dir, "plan.md"))) throw new Error(`no project "${name}" at ${dir}`);
	return new ProjectStore(dir);
}
/** Creates `<home>/<name>/` from the template as its own git repo, with one initial commit. */
async function createProject(name, home = inloopHome()) {
	const dir = projectDir(name, home);
	if (existsSync(dir)) throw new Error(`${dir} already exists`);
	mkdirSync(dir, { recursive: true });
	cpSync(TEMPLATE, dir, { recursive: true });
	renameSync(join(dir, "gitignore"), join(dir, ".gitignore"));
	const store = new ProjectStore(dir);
	store.write("plan.md", formatPlan$1({
		title: name,
		goal: "",
		phases: []
	}));
	store.write("feedback.md", "# Feedback\n");
	store.write("questions.md", "# Open questions\n");
	store.write("decisions.md", "# Decisions\n");
	store.write("memory.md", "# What I have learned about working with you\n");
	store.write("preferences.json", "{}\n");
	store.write("sessions.json", `${JSON.stringify({ meetings: [] }, null, 2)}\n`);
	mkdirSync(join(dir, "transcripts"), { recursive: true });
	mkdirSync(join(dir, "meetings"), { recursive: true });
	await gitInit(dir);
	await commit(dir, `Start project ${name}`, { "InLoop-Event": "project-created" });
	return store;
}
// src/core/voice/providers.ts
var run = promisify(execFile);
/** whisper.cpp hallucinates these on silence or noise. */
var NON_SPEECH = /^\s*(\[[^\]]*\]|\([^)]*\)|you\.?|thank you\.?|thanks for watching!?|\.+)?\s*$/i;
function cleanTranscript(raw) {
	const text = raw.replace(/\s+/g, " ").trim();
	return NON_SPEECH.test(text) ? "" : text;
}
function findWhisperModel(configured) {
	return [
		configured,
		join(inloopHome(), ".inloop", "models", "ggml-base.en.bin"),
		join(homedir(), "InTheLoop", ".inloop", "models", "ggml-base.en.bin")
	].filter((p) => Boolean(p)).find((p) => existsSync(p));
}
var WhisperCppSTT = class {
	model;
	bin;
	constructor(model, bin = "whisper-cli") {
		this.model = model;
		this.bin = bin;
	}
	async transcribe(wav) {
		const dir = mkdtempSync(join(tmpdir(), "inloop-stt-"));
		const file = join(dir, "utterance.wav");
		try {
			writeFileSync(file, wav);
			const { stdout } = await run(this.bin, [
				"-m",
				this.model,
				"-f",
				file,
				"-nt",
				"-np",
				"-l",
				"en"
			], { timeout: 3e4 });
			return cleanTranscript(stdout);
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true
			});
		}
	}
	/** The first run loads the model and compiles GPU kernels (~10s); later runs take ~0.4s. */
	async warmUp() {
		await this.transcribe(silentWav(.5)).catch(() => void 0);
	}
};
var MacSayTTS = class {
	voice;
	constructor(voice) {
		this.voice = voice;
	}
	/** Speaks sentence by sentence, so it can stop quickly and start before a long reply ends. */
	async speak(text, signal) {
		const sentences = text.replace(/[*_`#>]/g, "").split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
		for (const sentence of sentences) {
			if (signal?.aborted) return;
			await new Promise((resolve) => {
				const p = spawn("say", [...this.voice ? ["-v", this.voice] : [], sentence], { stdio: "ignore" });
				const stop = () => p.kill();
				signal?.addEventListener("abort", stop, { once: true });
				p.on("close", () => {
					signal?.removeEventListener("abort", stop);
					resolve();
				});
				p.on("error", () => resolve());
			});
		}
	}
};
/** A WAV header plus PCM16 samples. Used for warm-up and in tests. */
function encodeWav(samples, sampleRate = 16e3) {
	const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
	const h = Buffer.alloc(44);
	h.write("RIFF", 0);
	h.writeUInt32LE(36 + data.length, 4);
	h.write("WAVE", 8);
	h.write("fmt ", 12);
	h.writeUInt32LE(16, 16);
	h.writeUInt16LE(1, 20);
	h.writeUInt16LE(1, 22);
	h.writeUInt32LE(sampleRate, 24);
	h.writeUInt32LE(sampleRate * 2, 28);
	h.writeUInt16LE(2, 32);
	h.writeUInt16LE(16, 34);
	h.write("data", 36);
	h.writeUInt32LE(data.length, 40);
	return Buffer.concat([h, data]);
}
function silentWav(seconds) {
	return encodeWav(new Int16Array(Math.round(16e3 * seconds)));
}
// src/app/main/app-channel.ts
/**
* The meeting's Channel for the app window. Same contract as the terminal and transcript
* channels, so the meeting core is unchanged: turns come from typing or voice, choices and
* confirmations from a click or a spoken answer, and everything the host says is shown and
* spoken.
*/
var AppChannel = class {
	send;
	preview;
	tts;
	kind = "voice";
	mode = "live";
	turns = [];
	turnWaiter;
	pending;
	n = 0;
	left = false;
	speech;
	speaking = Promise.resolve();
	/** Bumped by stop/leave: queued speech from before then is dropped, not spoken. */
	speechGen = 0;
	constructor(send, preview, tts) {
		this.send = send;
		this.preview = preview;
		this.tts = tts;
	}
	/** A typed or spoken turn. If a choice or confirmation is open, it answers that instead. */
	userTurn(text, target) {
		const clean = text.trim();
		if (!clean || this.left) return;
		this.send({
			type: "you",
			text: clean,
			...target && { target }
		});
		if (this.pending) {
			const p = this.pending;
			this.pending = void 0;
			p.resolve({ said: clean });
			return;
		}
		const turn = {
			text: clean,
			lineId: `L${++this.n}`,
			...target && { target }
		};
		if (this.turns.length >= 20) return;
		this.presence("thinking");
		if (this.turnWaiter) {
			const w = this.turnWaiter;
			this.turnWaiter = void 0;
			w(turn);
		} else this.turns.push(turn);
	}
	answer(a) {
		if (this.pending?.ask.id !== a.id) return;
		const p = this.pending;
		this.pending = void 0;
		p.resolve(a);
	}
	leave() {
		this.left = true;
		this.stopSpeaking();
		this.turnWaiter?.(null);
		this.turnWaiter = void 0;
		this.pending?.resolve(null);
		this.pending = void 0;
	}
	stopSpeaking() {
		this.speechGen++;
		this.speech?.abort();
	}
	presence(p) {
		this.send({
			type: "presence",
			presence: p
		});
	}
	async nextTurn() {
		await this.speaking;
		if (this.left) return null;
		this.presence("listening");
		const queued = this.turns.shift();
		if (queued) return queued;
		return new Promise((resolve) => {
			this.turnWaiter = resolve;
		});
	}
	async say(text) {
		this.send({
			type: "host",
			text
		});
		if (!this.tts || this.left) return;
		const gen = this.speechGen;
		const prev = this.speaking;
		this.speaking = (async () => {
			await prev;
			if (this.left || gen !== this.speechGen) return;
			this.speech = new AbortController();
			this.presence("speaking");
			await this.tts.speak(text, this.speech.signal);
			this.presence(this.turnWaiter || this.pending ? "listening" : "thinking");
		})();
		await this.speaking;
	}
	async show(item) {
		if (item.kind === "site" || item.kind === "before_after") {
			await this.preview.start();
			this.send({
				type: "stage",
				item,
				url: this.preview.url(item.page)
			});
		} else this.send({
			type: "stage",
			item
		});
	}
	ask(ask) {
		this.send({
			type: "ask",
			ask
		});
		this.presence("listening");
		return new Promise((resolve) => {
			this.pending = {
				ask,
				resolve
			};
		});
	}
	async choose(question, options) {
		const id = `ask_${Date.now()}`;
		const r = await this.ask({
			id,
			kind: "choice",
			question,
			options
		});
		if (!r) return {
			ok: false,
			error: "the person left"
		};
		if ("said" in r) {
			const pick = matchOption(r.said, options);
			if (!pick) return {
				ok: false,
				error: `no option picked; the person said instead: "${r.said}"`
			};
			this.send({
				type: "answered",
				id,
				text: `Decided: ${pick.id}, ${pick.label}`
			});
			return {
				ok: true,
				via: "voice",
				optionId: pick.id
			};
		}
		if (r.kind !== "choice") return {
			ok: false,
			error: "unexpected answer"
		};
		const pick = options.find((o) => o.id === r.optionId);
		this.send({
			type: "answered",
			id,
			text: `Decided: ${r.optionId}, ${pick?.label ?? ""}`
		});
		return {
			ok: true,
			via: "click",
			optionId: r.optionId
		};
	}
	async confirm(summary) {
		const id = `ask_${Date.now()}`;
		const r = await this.ask({
			id,
			kind: "confirm",
			summary
		});
		if (!r) return {
			ok: false,
			error: "the person left"
		};
		if ("said" in r) {
			const yes = readsAsAgreement(r.said);
			const no = /\b(no|nope|not yet|wait|change)\b/i.test(r.said);
			if (!yes && !no) return {
				ok: false,
				error: `no clear yes or no; the person said: "${r.said}"`
			};
			this.send({
				type: "answered",
				id,
				text: yes ? "Confirmed" : "Not confirmed"
			});
			return {
				ok: true,
				via: "voice",
				confirmed: yes
			};
		}
		if (r.kind !== "confirm") return {
			ok: false,
			error: "unexpected answer"
		};
		this.send({
			type: "answered",
			id,
			text: r.yes ? "Confirmed" : "Not confirmed"
		});
		return {
			ok: true,
			via: "click",
			confirmed: r.yes
		};
	}
	async rate() {
		const id = `ask_${Date.now()}`;
		const r = await Promise.race([this.ask({
			id,
			kind: "rate"
		}), new Promise((resolve) => setTimeout(() => resolve(null), 12e4))]);
		this.pending = void 0;
		return r && !("said" in r) && r.kind === "rate" ? {
			score: r.score,
			note: r.note
		} : null;
	}
	note(text) {
		this.send({
			type: "note",
			text
		});
	}
};
/** "B", "option b", "b please", or the option's label ("the illustrated one"). */
function matchOption(said, options) {
	const s = said.toLowerCase();
	const byId = options.find((o) => new RegExp(`(^|\\b(option|choice|go with|pick|letter)\\s+)${o.id.toLowerCase()}\\b`).test(s) || s.trim().replace(/[.!]/g, "") === o.id.toLowerCase());
	if (byId) return byId;
	const byLabel = options.filter((o) => o.label.toLowerCase().split(/\W+/).some((w) => w.length > 4 && s.includes(w)));
	return byLabel.length === 1 ? byLabel[0] : void 0;
}
// src/app/main/index.ts
/**
* The Electron main process: owns the window, runs meetings and builds through the same core the
* CLI uses, and does voice (whisper.cpp in, `say` out). The builder works between meetings for as
* long as this app stays open.
*/
var win;
var channel;
var preview;
var stt;
var busy = false;
var send = (e) => win?.webContents.send("event", e);
function summary(name) {
	const store = openProject(name);
	const plan = store.readPlan();
	const tasks = allTasks(plan);
	const meetings = store.meetings();
	const held = meetings.filter((m) => m.status === "held").at(-1);
	const next = meetings.find((m) => m.status === "scheduled");
	return {
		name,
		title: plan.title || name,
		goal: /^_.*_$/.test(plan.goal.trim()) ? "" : plan.goal,
		openTasks: tasks.filter((t) => t.status === "todo" || t.status === "doing").length,
		doneTasks: tasks.filter((t) => t.status === "done").length,
		...held?.ended_at && { lastMeeting: held.ended_at },
		...next?.scheduled_for && { nextMeeting: next.scheduled_for }
	};
}
function listProjects() {
	const home = inloopHome();
	if (!existsSync(home)) return [];
	return readdirSync(home, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".") && existsSync(join(home, d.name, "plan.md"))).map((d) => summary(d.name));
}
function voiceSettings() {
	const v = loadConfig().voice;
	return {
		listening: v.listening,
		speak: v.speak,
		sttReady: Boolean(stt)
	};
}
function saveVoice(patch) {
	const file = join(inloopHome(), "config.json");
	const raw = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	raw.voice = {
		...raw.voice ?? {},
		...patch
	};
	writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
	return voiceSettings();
}
function usageEvent(estUsd) {
	const config = loadConfig();
	const u = lastPlanUsage();
	return {
		type: "usage",
		billing: billingMode(config),
		...u?.fiveHour && { fiveHour: u.fiveHour.utilization },
		...u?.week && { week: u.week.utilization },
		...estUsd !== void 0 && { estUsd }
	};
}
async function startMeeting(name) {
	if (busy) throw new Error("A meeting or build is already running.");
	busy = true;
	let config;
	let store;
	try {
		config = loadConfig();
		store = openProject(name);
		preview = new LivePreview(store.dir);
		await preview.start();
	} catch (err) {
		busy = false;
		await preview?.stop();
		throw err;
	}
	channel = new AppChannel(send, preview, config.voice.speak ? new MacSayTTS(config.voice.ttsVoice) : void 0);
	send({
		type: "stage",
		item: {
			kind: "site",
			caption: "The site as it stands"
		},
		url: preview.url()
	});
	send(usageEvent());
	const onEvent = (e) => {
		if (e.type === "phase.transition" && e.data.accepted) send({
			type: "phase",
			phase: e.data.to
		});
		else if (e.type === "usage.plan" || e.type === "turn.end") send(usageEvent(e.type === "turn.end" ? e.data.total_cost_usd : void 0));
	};
	(async () => {
		try {
			const m = await runMeeting(store, config, channel, {
				liveEdits: true,
				onEvent
			});
			send({
				type: "meeting-ended",
				meetingId: m.meetingId,
				endedIn: m.endedIn
			});
			channel = void 0;
			send({
				type: "build",
				status: "started",
				text: "Working through the plan until your next meeting."
			});
			const b = await runBuilder(store, config, {
				kind: "build",
				parentRunId: m.runId,
				meetingId: m.meetingId,
				onEvent: (e) => {
					if (e.type === "git.commit") send({
						type: "build",
						status: "progress",
						text: e.data.message.split("\n")[0] ?? ""
					});
					else if (e.type === "question.queued") send({
						type: "build",
						status: "progress",
						text: `Question for next time: ${e.data.text}`
					});
					else if (e.type === "usage.plan") send(usageEvent());
				}
			});
			await closeBrowser();
			send({
				type: "build",
				status: b.outcome.isError ? "failed" : "done",
				text: `${b.state.commits.length} change${b.state.commits.length === 1 ? "" : "s"} committed, ${b.state.questions.length} question${b.state.questions.length === 1 ? "" : "s"} for next time.`
			});
			send(usageEvent());
		} catch (err) {
			send({
				type: "error",
				message: err.message
			});
		} finally {
			busy = false;
			await preview?.stop();
		}
	})();
}
/** Only the app's own page may use IPC, never a page that somehow ended up in the window. */
function trusted(e) {
	const url = e.senderFrame?.url ?? "";
	return e.sender === win?.webContents && e.senderFrame === win?.webContents.mainFrame && isAppUrl(url);
}
function isAppUrl(url) {
	const dev = process.env.ELECTRON_RENDERER_URL;
	return dev ? url.startsWith(dev) : url.startsWith(pathToFileURL(join(import.meta.dirname, "../renderer/")).href);
}
/** Permission checks pass only an origin; for the packaged app's file:// page that's just "file:///". */
function isAppOrigin(origin) {
	const dev = process.env.ELECTRON_RENDERER_URL;
	return dev ? origin === new URL(dev).origin : /^file:\/\/\/?$/.test(origin);
}
var MAX_AUDIO_BYTES = 2e6;
var MAX_TEXT = 2e3;
var str = (v, max) => typeof v === "string" ? v.slice(0, max) : void 0;
var transcribing = Promise.resolve();
function handle(channelName, fn) {
	ipcMain.handle(channelName, (e, ...args) => {
		if (!trusted(e)) throw new Error("untrusted sender");
		return fn(...args);
	});
}
function registerIpc() {
	handle("projects:list", () => listProjects());
	handle("projects:create", async (name) => {
		const n = str(name, 63) ?? "";
		await createProject(n);
		return summary(n);
	});
	handle("voice:get", () => voiceSettings());
	handle("voice:set", (patch) => {
		const p = patch ?? {};
		return saveVoice({
			...p.listening === "always" || p.listening === "push-to-talk" ? { listening: p.listening } : {},
			...typeof p.speak === "boolean" ? { speak: p.speak } : {}
		});
	});
	handle("meeting:start", (name) => startMeeting(str(name, 63) ?? ""));
	handle("meeting:say", (text, target) => channel?.userTurn(str(text, MAX_TEXT) ?? "", str(target, 200)));
	handle("meeting:audio", async (wav, target) => {
		if (!stt) throw new Error("Speech recognition is not set up. Run `inloop doctor --install`.");
		if (!(wav instanceof ArrayBuffer) || wav.byteLength > MAX_AUDIO_BYTES) throw new Error("audio too long");
		const job = transcribing.then(() => stt.transcribe(Buffer.from(wav)));
		transcribing = job.catch(() => void 0);
		const text = await job;
		if (text) channel?.userTurn(text, str(target, 200));
		return text;
	});
	handle("meeting:answer", (a) => channel?.answer(a));
	handle("meeting:leave", () => channel?.leave());
	handle("tts:stop", () => channel?.stopSpeaking());
	handle("test:fake-mic", () => {
		const f = process.env.INLOOP_FAKE_MIC;
		if (!f || !existsSync(f)) return null;
		const b = readFileSync(f);
		return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
	});
}
function createWindow() {
	win = new BrowserWindow({
		width: 1440,
		height: 900,
		minWidth: 1024,
		minHeight: 680,
		titleBarStyle: "hiddenInset",
		backgroundColor: "#E6E9E4",
		webPreferences: {
			preload: join(import.meta.dirname, "../preload/index.cjs"),
			contextIsolation: true,
			autoplayPolicy: "no-user-gesture-required",
			nodeIntegration: false,
			sandbox: false
		}
	});
	win.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:\/\//i.test(url)) shell.openExternal(url);
		return { action: "deny" };
	});
	const guard = (e, url) => {
		if (!isAppUrl(url)) e.preventDefault();
	};
	win.webContents.on("will-navigate", (e) => guard(e, e.url));
	win.webContents.on("will-redirect", (e) => guard(e, e.url));
	if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL);
	else win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
}
app.whenReady().then(async () => {
	if (process.platform === "darwin" && !process.env.INLOOP_FAKE_MIC) await systemPreferences.askForMediaAccess("microphone").catch(() => false);
	session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
		const media = details;
		const audioOnly = (media.mediaTypes ?? []).every((t) => t === "audio");
		cb(permission === "media" && audioOnly && wc === win?.webContents && isAppUrl(media.requestingUrl ?? ""));
	});
	session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => permission === "media" && wc === win?.webContents && isAppOrigin(origin));
	const model = findWhisperModel(loadConfig().voice.whisperModel);
	if (model) {
		stt = new WhisperCppSTT(model);
		stt.warmUp();
	}
	registerIpc();
	createWindow();
});
app.on("window-all-closed", () => {
	channel?.leave();
	app.quit();
});
export {};
