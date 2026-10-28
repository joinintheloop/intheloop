# 001: Claude Agent SDK as the harness, behind a thin runtime seam; CLI before Electron

- **Status:** accepted
- **Date:** 2026-10-28

## Context
In the Loop needs two kinds of agent. The **host** talks in meetings and only uses custom tools. The **builder** edits a project on disk. The spec names `@anthropic-ai/claude-agent-sdk`, which gives us Claude Code's agent loop, file tools, hooks, permissions, skills and in-process MCP tools as a library (v0.3.312 at the time of writing).

The SDK is Claude-only. It can route through Bedrock, Vertex or an `ANTHROPIC_BASE_URL` gateway, but not to other vendors' models. Users have asked whether other providers (ChatGPT, API-key models) could be supported later.

The spec also puts the Electron shell in M3, after a CLI core loop in M1.

## Options
1. **Agent SDK used directly everywhere.** The fastest path, but SDK message types would leak into traces, evals and UI, and a second provider would mean a rewrite.
2. **A provider-agnostic agent framework** (write our own loop over several model APIs). Maximum flexibility, but we'd rebuild file tools, permissions, hooks and skills that the SDK already gets right, and two weeks doesn't allow that.
3. **Agent SDK behind a thin seam.** Roles are built as SDK options, but everything downstream reads our own normalized trace events. An `AgentRuntime` interface marks the boundary, with one implementation.

## Choice
Option 3. Also: build the core loop as a headless library with a CLI first, then add Electron.

## Why
- The SDK's tools, hooks and permission system are most of what makes a builder safe and capable. Rebuilding them would eat the timeline and produce something worse.
- Traces, evals and the trace viewer only see normalized events (`src/core/trace/events.ts`), so a second runtime (for example the OpenAI Codex SDK as an alternative builder) can be added without touching them. The seam stays thin on purpose: one interface, one implementation, no speculative abstraction.
- CLI first means the harness (tools, guards, state machine, tracing) gets tested and evaluated before any UI exists. Electron then becomes a new `Channel` and renderer over the same core, rather than the place where logic lives.

Revisit if the SDK stops being able to express a role we need, or when a second runtime is actually added.
