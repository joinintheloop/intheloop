import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { authEnv } from './auth.js';
import { type Config, inloopHome } from './config.js';
import { timeId } from './ids.js';
import { ClaudeAgentRuntime, type RunOutcome } from './runtime/claude.js';
import { eventsOf, readTrace } from './trace/reader.js';
import { TraceWriter } from './trace/writer.js';

export interface DoctorReport {
  runId: string;
  tracePath: string;
  outcome: RunOutcome;
  apiKeySource?: string;
  claudeCodeVersion?: string;
  model?: string;
  chromium: { installed: boolean; path?: string };
}

/**
 * A one-turn call with no tools: proves auth, the SDK and tracing all work, and writes the first
 * real trace file. App-level runs (not tied to a project) live in `<home>/.inloop/runs/`.
 */
export async function runDoctor(config: Config): Promise<DoctorReport> {
  const runId = timeId('run');
  const trace = new TraceWriter({
    dir: join(inloopHome(), '.inloop', 'runs'),
    runId,
    role: 'doctor',
  });
  const model = config.models.host;

  const outcome = await new ClaudeAgentRuntime().run({
    trace,
    prompt: 'Reply with exactly one word: ready',
    options: {
      model,
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: 1,
      env: authEnv(config.auth),
    },
    meta: { model, authMode: config.auth.mode },
  });

  const init = eventsOf(readTrace(trace.path), 'session.init')[0];
  return {
    runId,
    tracePath: trace.path,
    outcome,
    ...(init && {
      apiKeySource: init.api_key_source,
      claudeCodeVersion: init.claude_code_version,
      model: init.model,
    }),
    chromium: await chromiumStatus(),
  };
}

export async function chromiumStatus(): Promise<{ installed: boolean; path?: string }> {
  try {
    const { chromium } = await import('playwright');
    const path = chromium.executablePath();
    return { installed: existsSync(path), path };
  } catch {
    return { installed: false };
  }
}
