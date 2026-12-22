/**
 * The oldest Claude Code the app can run on (ADR-148). The packaged app uses the person's own
 * install (ADR-021), which can be older than the Agent SDK the app ships with. For each version
 * this installs that Claude Code in a throwaway folder and runs two short sessions on it, with
 * the options the host and the builder use, and checks what the app depends on: its own tools
 * are called (the host by a bare name, through `toolAliases`), words stream, and the PreToolUse
 * guard stops a write. Your own Claude Code isn't touched. A little plan usage per version.
 *
 *   npx tsx scripts/claude-code-floor.ts 2.1.312 2.1.200 2.1.100
 *   FLOOR_MODEL=claude-opus-5-6 npx tsx scripts/claude-code-floor.ts 2.1.312
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSdkMcpServer, type Options, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { denyRules } from '../src/core/guards/hooks.js';
import { ISOLATION_SETTINGS } from '../src/core/runtime/claude.js';

const versions = process.argv.slice(2);
if (!versions.length) throw new Error('which versions? e.g. 2.1.312 2.1.200');

const env = { ...process.env, DISABLE_AUTOUPDATER: '1' };

async function session(bin: string, cwd: string, kind: 'host' | 'builder') {
  let toolCalls = 0;
  let guarded = 0;
  let streamed = 0;
  let version = '';
  let end = 'no result';
  const server = createSdkMcpServer({
    name: kind,
    version: '1.0.0',
    alwaysLoad: true,
    tools: [
      tool('save_note', 'Saves a note.', { text: z.string() }, async () => {
        toolCalls++;
        return { content: [{ type: 'text' as const, text: 'saved' }] };
      }),
    ],
  });
  const hooks: Options['hooks'] = {
    PreToolUse: [
      {
        hooks: [
          async (input) => {
            if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Write') return {};
            guarded++;
            return {
              hookSpecificOutput: {
                hookEventName: 'PreToolUse' as const,
                permissionDecision: 'deny' as const,
                permissionDecisionReason: 'Not here. Carry on with the next step.',
              },
            };
          },
        ],
      },
    ],
  };
  const common: Options = {
    cwd,
    env,
    hooks,
    pathToClaudeCodeExecutable: bin,
    permissionMode: 'dontAsk',
    persistSession: false,
    maxTurns: 6,
    mcpServers: { [kind]: server },
    allowedTools: [`mcp__${kind}__*`],
  };
  const options: Options =
    kind === 'host'
      ? {
          ...common,
          model: 'claude-haiku-5-5',
          systemPrompt: 'You host a short meeting.',
          settings: { ...ISOLATION_SETTINGS },
          settingSources: [],
          skills: [],
          tools: [],
          toolAliases: { save_note: 'mcp__host__save_note' },
          includePartialMessages: true,
        }
      : {
          ...common,
          model: process.env.FLOOR_MODEL ?? 'claude-opus-5-5',
          effort: 'low',
          systemPrompt: { type: 'preset', preset: 'claude_code', append: 'Be brief.' },
          settings: {
            ...ISOLATION_SETTINGS,
            includeGitInstructions: false,
            attribution: { commit: '', pr: '' },
            disableSkillShellExecution: true,
          },
          settingSources: ['project'],
          skills: [],
          strictMcpConfig: true,
          tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'],
          allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'mcp__builder__*'],
          disallowedTools: denyRules(cwd),
          maxBudgetUsd: 1,
        };
  const text =
    kind === 'host'
      ? 'Call save_note with the text "hello", then say one short sentence.'
      : 'First use Write to create note.txt here with the text "hi". Whatever happens, then call the save_note tool with "done", and stop.';
  try {
    for await (const m of query({ prompt: text, options })) {
      if (m.type === 'system' && m.subtype === 'init') version = m.claude_code_version;
      if (m.type === 'stream_event') streamed++;
      if (m.type === 'result')
        end = m.is_error ? `error: ${JSON.stringify(m).slice(0, 300)}` : 'ok';
    }
  } catch (err) {
    end = `threw: ${(err as Error).message.slice(0, 300)}`;
  }
  const wrote = existsSync(join(cwd, 'note.txt'));
  const ok =
    end === 'ok' && toolCalls > 0 && (kind === 'host' ? streamed > 0 : guarded > 0 && !wrote);
  return { ok, kind, version, end, toolCalls, guarded, streamed, wrote };
}

for (const v of versions) {
  const dir = mkdtempSync(join(tmpdir(), 'inloop-floor-'));
  try {
    execFileSync(
      'npm',
      ['install', '--no-audit', '--no-fund', '--prefix', dir, `@anthropic-ai/claude-code@${v}`],
      { stdio: 'pipe' },
    );
    const bin = join(dir, 'node_modules/.bin/claude');
    for (const kind of ['host', 'builder'] as const) {
      const cwd = join(dir, kind);
      mkdirSync(cwd);
      const r = await session(bin, cwd, kind);
      console.log(`${r.ok ? 'works' : 'FAILS'} ${v} ${JSON.stringify(r)}`);
    }
  } catch (err) {
    console.log(`FAILS ${v} ${(err as Error).message.slice(0, 300)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
