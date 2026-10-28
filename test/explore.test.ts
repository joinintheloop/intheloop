import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listRuns, loadRun, timeline, why } from '../src/core/trace/explore.js';
import { TraceWriter } from '../src/core/trace/writer.js';
import { tmp } from './helpers.js';

const PROMPTS = { files: {}, hash: 'abc' };
const start = (w: TraceWriter, model: string) =>
  w.emit('run.start', {
    model,
    auth_mode: 'test',
    sdk_version: '0',
    app_version: '0',
    prompts: PROMPTS,
    options: {},
  });
const end = (w: TraceWriter, cost = 0.01) =>
  w.emit('run.end', {
    subtype: 'success',
    is_error: false,
    num_turns: 3,
    total_cost_usd: cost,
    duration_ms: 1000,
    permission_denials: 0,
  });

/** A meeting where the person asks for a bigger name, and the live edit that does it. */
function project(): string {
  const dir = tmp('inloop-explore-');
  const runs = join(dir, 'runs');
  const host = new TraceWriter({
    dir: runs,
    runId: 'run_01aaaaaaaaaaaa',
    role: 'host',
    meetingId: 'mtg_1',
  });
  start(host, 'haiku');
  host.emit('transcript.line', { line_id: 'L1', speaker: 'person', text: 'Make the name bigger.' });
  host.emit('input', { id: 'm1', source: 'user', text: 'Make the name bigger.', line_id: 'L1' });
  host.emit('tool.call', {
    tool_use_id: 't1',
    name: 'mcp__host__advance_phase',
    input: { to: 'close' },
    reason: 'wrap up',
    reason_source: 'arg',
  });
  host.emit('phase.transition', {
    from: 'review',
    to: 'close',
    accepted: false,
    missing: ['update_plan'],
    reason: 'wrap up',
  });
  host.emit('tool.result', { tool_use_id: 't1', is_error: true, content: 'Still in review.' });
  host.emit('feedback.captured', {
    feedback_id: 'fb_abcdef',
    text: 'The name should be bigger',
    line_id: 'L1',
  });
  host.emit('builder.spawn', {
    child_run_id: 'run_01bbbbbbbbbbbb',
    kind: 'live_edit',
    task_ids: ['task_xyzabc'],
    feedback_ids: ['fb_abcdef'],
  });
  end(host);

  const edit = new TraceWriter({
    dir: runs,
    runId: 'run_01bbbbbbbbbbbb',
    role: 'live_edit',
    parentRunId: 'run_01aaaaaaaaaaaa',
    meetingId: 'mtg_1',
  });
  start(edit, 'opus');
  edit.emit('tool.call', {
    tool_use_id: 'e0',
    name: 'Bash',
    input: { command: 'ls' },
    reason_source: 'missing',
  });
  edit.emit('permission', {
    tool: 'Bash',
    tool_use_id: 'e0',
    decision: 'deny',
    mechanism: 'hook',
    reason: 'no shell',
  });
  edit.emit('tool.result', { tool_use_id: 'e0', is_error: true, content: 'denied' });
  edit.emit('tool.call', {
    tool_use_id: 'e1',
    name: 'Edit',
    input: { file_path: join(dir, 'site/styles.css') },
    reason: 'fb_abcdef wants it bigger',
    reason_source: 'preceding_text',
  });
  edit.emit('tool.result', { tool_use_id: 'e1', is_error: false, content: 'ok' });
  edit.emit('git.commit', {
    sha: 'deadbeef00112233445566778899aabbccddeeff',
    message: 'Make the name bigger',
    trailers: {
      'InLoop-Run': 'run_01bbbbbbbbbbbb',
      'InLoop-Task': 'task_xyzabc',
      'InLoop-Feedback': 'fb_abcdef',
    },
  });
  end(edit, 0.2);
  return dir;
}

describe('trace explorer', () => {
  it('groups a live edit under the meeting that started it', () => {
    const groups = listRuns(project());
    expect(groups).toHaveLength(1);
    expect(groups[0]!.run.role).toBe('host');
    expect(groups[0]!.children.map((c) => c.runId)).toEqual(['run_01bbbbbbbbbbbb']);
    expect(groups[0]!.children[0]!.title).toBe('Make the name bigger');
  });

  it('counts a refused phase change as the state machine working, not an error', () => {
    const [g] = listRuns(project());
    expect(g!.run.flags.errors).toBe(0);
    expect(g!.run.flags.rejectedPhases).toBe(1);
  });

  it('merges a tool call with its result and denial', () => {
    const dir = project();
    const items = timeline(loadRun(dir, 'run_01bbbbbbbbbbbb'));
    const bash = items.find((i) => i.tool?.name === 'Bash')!;
    expect(bash.flags).toEqual(expect.arrayContaining(['denial', 'missing-reason']));
    expect(bash.flags).not.toContain('error');
    expect(bash.tool?.denied).toBe('no shell');
    const edit = items.find((i) => i.tool?.name === 'Edit')!;
    expect(edit.tool?.result?.content).toBe('ok');
    expect(edit.refs).not.toContain('task_id');
  });

  it('explains a commit back to the words that asked for it', async () => {
    const dir = project();
    const w = await why(dir, 'deadbeef');
    expect(w.commits).toHaveLength(1);
    const c = w.commits[0]!;
    expect(c.feedback[0]?.said).toEqual({
      text: 'Make the name bigger.',
      lineId: 'L1',
      match: 'explicit',
    });
    expect(c.spawnedBy).toEqual({ runId: 'run_01aaaaaaaaaaaa', role: 'host', kind: 'live_edit' });
    expect(c.steps.map((s) => s.tool)).toEqual(['Bash', 'Edit']);
    expect(c.steps[0]!.denied).toBe('no shell');
    expect(c.steps[1]!.target).toBe('site/styles.css');
  });

  it('follows feedback forward to its commits', async () => {
    const w = await why(project(), 'fb_abcdef');
    expect(w.commits.map((c) => c.sha.slice(0, 8))).toEqual(['deadbeef']);
    expect(w.feedback?.text).toBe('The name should be bigger');
  });

  it('finds the cited line inside a recorded transcript, not its first line', async () => {
    const dir = tmp('inloop-explore-');
    const w = new TraceWriter({
      dir: join(dir, 'runs'),
      runId: 'run_01cccccccccccc',
      role: 'host',
    });
    start(w, 'haiku');
    w.emit('input', {
      id: 'm1',
      source: 'transcript',
      line_id: 'L1',
      text: '[L1] Host: What are we building?\n[L2] Maya: A bakery site.\n[L3] Maya: Hours at the top.',
    });
    w.emit('feedback.captured', {
      feedback_id: 'fb_hhhhhh',
      text: 'Hours at the top',
      line_id: 'L3',
    });
    end(w);
    const fb = (await why(dir, 'fb_hhhhhh')).feedback;
    expect(fb?.said).toEqual({ text: 'Hours at the top.', lineId: 'L3', match: 'explicit' });
  });

  it('sees events written after run.end (the cache keys on file size)', () => {
    const dir = project();
    expect(listRuns(dir)[0]!.run.flags.violations).toBe(0);
    const host = new TraceWriter({
      dir: join(dir, 'runs'),
      runId: 'run_01aaaaaaaaaaaa',
      role: 'host',
    });
    host.emit('contract_violation', { rule: 'late', detail: 'written after the end' });
    expect(listRuns(dir)[0]!.run.flags.violations).toBe(1);
  });

  it('reads a run that is still being written', () => {
    const dir = project();
    appendFileSync(join(dir, 'runs', 'run_01bbbbbbbbbbbb.jsonl'), '{"v":1,"seq":');
    expect(listRuns(dir)[0]!.children).toHaveLength(1);
  });

  it('only loads run ids, never paths', () => {
    expect(() => loadRun(project(), '../../etc/passwd')).toThrow(/not a run id/);
  });
});
