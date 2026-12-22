import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema } from '../src/core/config.js';
import { loadPrepared, prepareMeeting } from '../src/core/meeting/prepare.js';
import { type PlanDraft, writeMeetingPlan } from '../src/core/meeting/presenter.js';
import type { MeetingScript } from '../src/core/meeting/stage.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { ProjectStore } from '../src/core/project/store.js';
import { tmp } from './helpers.js';

/**
 * A long build gets a meeting plan (#315), and when none is saved the run says why. The planner's
 * submissions are played here through the real tool, so its schema is tested along with
 * `checkDraft`: the two once disagreed, and a build of 13 changes had no plan that passed both.
 */
const planner = vi.hoisted(() => ({ submits: [] as unknown[], answers: [] as string[] }));

vi.mock('@anthropic-ai/claude-agent-sdk', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@anthropic-ai/claude-agent-sdk')>();
  return { ...orig, query: ({ options }: { options: Options }) => play(options) };
});

async function* play(options: Options): AsyncGenerator<SDKMessage> {
  const prep = options.mcpServers?.prep as unknown as {
    instance: { connect(t: InMemoryTransport): Promise<void> };
  };
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await prep.instance.connect(theirs);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(mine);
  for (const [i, plan] of planner.submits.entries()) {
    const id = `t${i}`;
    let text: string;
    let isError: boolean;
    try {
      const r = await client.callTool({ name: 'submit_meeting_plan', arguments: { plan } });
      text = (r.content as { text: string }[])[0]!.text;
      isError = Boolean(r.isError);
    } catch (err) {
      text = (err as Error).message;
      isError = true;
    }
    planner.answers.push(text);
    yield {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }],
      },
    } as unknown as SDKMessage;
  }
  await client.close();
  yield {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'done',
    total_cost_usd: 0,
    num_turns: 1,
    session_id: 's',
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0,
    },
    permission_denials: [],
    modelUsage: {},
  } as unknown as SDKMessage;
}

async function built(changes: number, questions: number): Promise<ProjectStore> {
  const store = await createProject('field', tmp());
  store.upsertMeeting({
    id: 'mtg_a',
    mode: 'live',
    status: 'held',
    agenda: [],
    ended_at: new Date(Date.now() - 86_400_000).toISOString(),
  });
  for (let i = 1; i <= changes; i++) {
    store.write('site/index.html', `<h1>Version ${i}</h1>`);
    await commit(store.dir, `Change ${i}`, { 'InLoop-Run': 'run_b' }, ['site']);
  }
  for (let i = 1; i <= questions; i++) store.addQuestion(`Question number ${i}?`, 'run_b');
  return store;
}

/** A plan with every prepared segment, and words for each. */
const full = (base: MeetingScript): PlanDraft => ({
  story: 'Show what was built, then settle the questions.',
  segments: base.segments.map((s) => ({
    id: s.id,
    section: 'The meeting',
    title: s.title.slice(0, 60),
    script: 'Here is this part, in a few words.',
    use: s.id,
  })),
});

const decision = (id: string): PlanDraft['segments'][number] => ({
  id,
  section: 'Your call',
  title: 'Pick one',
  script: 'There are two ways to go here.',
  stage: {
    kind: 'decision',
    question: 'Which one?',
    options: [
      { id: 'A', label: 'This' },
      { id: 'B', label: 'That' },
    ],
  },
  branches: {
    A: { say: 'This it is.', note: 'Do this' },
    B: { say: 'That it is.', note: 'Do that' },
  },
});

const config = ConfigSchema.parse({});
beforeEach(() => {
  planner.submits = [];
  planner.answers = [];
});

describe('planning the meeting after a long build', () => {
  it('saves a plan for 13 changes and 4 questions, with room for decisions', async () => {
    const store = await built(13, 4);
    const base = await prepareMeeting(store, 'mtg_next', { fresh: true });
    expect(base.segments).toHaveLength(19);
    const plan = full(base);
    plan.segments.splice(-1, 0, decision('pick-one'), decision('pick-two'));
    planner.submits = [plan];
    const r = await writeMeetingPlan(store, config);
    expect(r.errors).toEqual([]);
    // Saved, read back and used by the next Join.
    expect((await loadPrepared(store))?.script.segments).toHaveLength(21);
    expect((await prepareMeeting(store, 'mtg_b')).author).toBe('model');
  });

  it('lets the planner fix missing words and submit again', async () => {
    const store = await built(13, 4);
    const plan = full(await prepareMeeting(store, 'mtg_next', { fresh: true }));
    const wordless = structuredClone(plan);
    for (const s of wordless.segments) if (s.id.startsWith('q_')) delete s.script;
    planner.submits = [wordless, plan];
    const r = await writeMeetingPlan(store, config);
    expect(planner.answers[0]).toMatch(/^Not saved:.*give `script`/s);
    expect(r.script?.segments).toHaveLength(19);
    expect(r.errors).toEqual([]);
  });

  it('reports the last refusal, not an earlier one, when the schema refused it', async () => {
    const store = await built(1, 1);
    const plan = full(await prepareMeeting(store, 'mtg_next', { fresh: true }));
    const dropped = { ...plan, segments: plan.segments.filter((s) => !s.id.startsWith('q_')) };
    const long = structuredClone(plan);
    for (let i = 0; long.segments.length < 25; i++) long.segments.push(decision(`more-${i}`));
    planner.submits = [dropped, long];
    const r = await writeMeetingPlan(store, config);
    expect(r.script).toBeUndefined();
    expect(r.errors.join('\n')).toMatch(/24/);
    expect(r.errors.join('\n')).not.toMatch(/is missing/);
  });

  it('joins on the fixed script, with every change and question, when no plan was saved', async () => {
    const store = await built(13, 4);
    const r = await writeMeetingPlan(store, config);
    expect(r.errors).toEqual(['no plan was submitted']);
    const script = await prepareMeeting(store, 'mtg_b');
    expect(script.author).toBe('code');
    expect(script.segments.filter((s) => s.id.startsWith('change-'))).toHaveLength(13);
    expect(script.segments.filter((s) => s.stage.kind === 'question')).toHaveLength(4);
  });
});
