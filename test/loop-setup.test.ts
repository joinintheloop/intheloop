import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScriptedPerson } from '../src/core/evals/scripted.js';
import { type HostContext, hostTools, type MeetingState } from '../src/core/meeting/host-tools.js';
import { initialFacts } from '../src/core/meeting/phase.js';
import { MeetingPosition } from '../src/core/meeting/position.js';
import { KICKOFF_HELLO, onboardingScript, prepareMeeting } from '../src/core/meeting/prepare.js';
import { StageItemSchema } from '../src/core/meeting/stage.js';
import {
  CHARTER_CAPS,
  CHARTER_FIELDS,
  charterForPrompt,
  flatPart,
  formatCharter,
  mergeCharter,
  parseCharter,
} from '../src/core/project/charter.js';
import { getLoop, KICKOFF_SEGMENTS, listLoops } from '../src/core/project/loops.js';
import {
  describeDrop,
  dropsFor,
  dropTarget,
  inboxDir,
  saveToInbox,
} from '../src/core/project/moodboard-inbox-shim.js';
import {
  INVOLVES,
  ROLE_INFO,
  ROLE_QUESTION,
  ROLES,
  resolveRole,
  roleForMode,
  roleGuidance,
  roleOptions,
  STEPS,
  stepOptions,
} from '../src/core/project/roles.js';
import { createProject } from '../src/core/project/scaffold.js';
import { MANAGED_FILES } from '../src/core/project/store.js';
import { readTrace } from '../src/core/trace/reader.js';
import { testTrace, tmp } from './helpers.js';

// ADR-055: roles over modes, the loop charter, templates and the general kickoff.

describe('roles', () => {
  it('maps every role to a mode, a step size and what the person decides', () => {
    for (const r of ROLES) {
      const info = ROLE_INFO[r];
      expect(info.line.length, r).toBeGreaterThan(30);
      // The question says each role as the card shows it: the person's side ("the board").
      expect(ROLE_QUESTION.toLowerCase()).toContain(info.you.title.toLowerCase());
      expect(info.you.line.length, r).toBeLessThanOrEqual(64);
      // The card's four lines, short enough to read at a glance.
      for (const line of [info.card.claude, info.card.you, info.card.checks, info.card.goodFor])
        expect(line.length, `${r}: ${line}`).toBeLessThanOrEqual(64);
      expect(info.say, r).toContain(
        r === 'collaborator' ? 'collaborator' : r === 'board' ? 'advisory panel' : r,
      );
      // Every role, step and involvement has its own guidance in prompts/roles.md.
      const g = roleGuidance({ role: r, step: info.step, involve: info.involve });
      expect(g).toContain(`Role: ${info.label}`);
      expect(g.split('\n').length, r).toBe(6);
    }
    for (const step of STEPS)
      expect(roleGuidance({ role: 'employee', step, involve: 'taste' })).toMatch(
        /Between meetings:/,
      );
    expect(ROLE_INFO.intern).toMatchObject({ mode: 'report', step: 'small', involve: 'approve' });
    expect(ROLE_INFO.board.mode).toBe('advise');
    expect(ROLE_INFO.manager.mode).toBe('coach');
    // You're the board (ADR-077): big chunks, a finished first version, the person decides taste.
    expect(ROLE_INFO.ceo).toMatchObject({
      mode: 'report',
      step: 'v1',
      involve: 'taste',
      rhythm: 1,
    });
    expect(resolveRole({ role: 'ceo' })).toEqual({
      role: 'ceo',
      step: 'v1',
      involve: 'taste',
      source: 'set',
    });
    expect(roleGuidance({ role: 'ceo', step: 'v1', involve: 'taste' })).toMatch(/the board/i);
  });

  it('gives an older project with only a mode that mode’s role', () => {
    expect(roleForMode('report')).toBe('employee');
    expect(roleForMode('pair')).toBe('collaborator');
    expect(roleForMode('coach')).toBe('manager');
    expect(roleForMode('advise')).toBe('board');
    expect(resolveRole({ mode: 'coach' })).toEqual({
      role: 'manager',
      step: 'small',
      involve: 'everything',
      source: 'mode',
    });
  });

  it('resolves the person’s choice, then the loop, then the app', () => {
    expect(resolveRole({})).toMatchObject({ role: 'employee', step: 'day', source: 'default' });
    // A loop's step size applies while the role is the loop's…
    expect(resolveRole({}, { role: 'employee', step: 'v1' })).toMatchObject({
      role: 'employee',
      step: 'v1',
      source: 'loop',
    });
    // …not once the person picked their own role, which brings its own step size.
    expect(resolveRole({ role: 'intern' }, { role: 'employee', step: 'v1' })).toMatchObject({
      role: 'intern',
      step: 'small',
      source: 'set',
    });
    // A step size the person set holds whatever the role.
    expect(resolveRole({ role: 'intern', step: 'v1' })).toMatchObject({ step: 'v1' });
    // Hand-edited nonsense is ignored.
    expect(resolveRole({ role: 'cfo', step: 'huge', involve: 'all' })).toMatchObject({
      role: 'employee',
      step: 'day',
      involve: 'taste',
    });
  });

  it('runs the cards from the least work for the person to the most', () => {
    expect(roleOptions('intern').map((o) => o.id)).toEqual([
      'ceo',
      'employee',
      'intern',
      'collaborator',
      'board',
      'manager',
    ]);
    expect(roleOptions()[0]?.label).toBe('The board');
    expect(stepOptions('v1')[0]?.id).toBe('v1');
    expect(roleOptions().length).toBe(6);
    // Only the suggestion is marked, so the card can say "Suggested"; and it survives the schema.
    expect(
      roleOptions('intern')
        .filter((o) => 'recommended' in o)
        .map((o) => o.id),
    ).toEqual(['intern']);
    expect(roleOptions().some((o) => 'recommended' in o)).toBe(false);
    const parsed = StageItemSchema.parse({
      kind: 'decision',
      question: 'q',
      options: roleOptions('collaborator'),
    });
    expect(parsed.kind === 'decision' && parsed.options[0]).toMatchObject({
      id: 'ceo',
      label: 'The board',
    });
    expect(
      parsed.kind === 'decision' && parsed.options.find((o) => o.id === 'collaborator'),
    ).toMatchObject({ label: 'A partner', recommended: true });
    // The decision card can hold all five.
    expect(() =>
      StageItemSchema.parse({ kind: 'decision', question: 'q', options: roleOptions() }),
    ).not.toThrow();
  });
});

describe('the new-loop gallery (ADR-055, Oct 31)', () => {
  it('gives every shipped template a one-line promise and what you have after meeting one', () => {
    for (const l of listLoops({ personal: join(tmp(), 'none') })) {
      if (l.id === 'open') continue;
      expect(l.card?.promise, l.id).toBeTruthy();
      expect(l.card?.after, l.id).toBeTruthy();
      // Short enough to show whole on the card at 1180 (two lines), never cut with an ellipsis.
      expect(l.card!.promise!.length, l.id).toBeLessThanOrEqual(52);
      expect(l.card!.after!.length, l.id).toBeLessThanOrEqual(48);
    }
  });

  it('says a worded pick by its label, and a lettered one with its letter', async () => {
    const { decidedText } = await import('../src/service/app-channel.js');
    expect(decidedText({ id: 'collaborator', label: 'A coworker' })).toBe('Decided: A coworker');
    expect(decidedText({ id: 'B', label: 'The drawn emblem' })).toBe(
      'Decided: B, The drawn emblem',
    );
  });
});

describe('role in a project', () => {
  it('keeps an older project with only a mode working, and a role sets its mode', async () => {
    const home = tmp();
    const store = await createProject('old', home);
    store.write('project.json', JSON.stringify({ loop: 'open', mode: 'pair' }));
    expect(store.role()).toMatchObject({ role: 'collaborator', source: 'mode' });
    expect(store.mode()).toEqual({ mode: 'pair', source: 'set' });

    const trace = testTrace('host', home);
    const s = store.withTrace(trace);
    const { from, to } = s.setRole({ role: 'intern', quote: 'small steps please', lineId: 'L2' });
    expect(from.role).toBe('collaborator');
    expect(to).toMatchObject({ role: 'intern', step: 'small', involve: 'approve', source: 'set' });
    expect(s.mode().mode).toBe('report');
    const json = JSON.parse(readFileSync(s.path('project.json'), 'utf8'));
    expect(json).toEqual({ loop: 'open', mode: 'report', role: 'intern' });

    s.setRole({ step: 'v1', quote: 'go all the way' });
    expect(s.role()).toMatchObject({ role: 'intern', step: 'v1' });
    // A new role brings its own step size unless the person said one in the same breath.
    s.setRole({ role: 'employee', quote: 'just do it' });
    expect(s.role()).toMatchObject({ role: 'employee', step: 'day', involve: 'taste' });

    const events = readTrace(trace.path);
    expect(events.filter((e) => e.type === 'role.set')).toHaveLength(3);
    // The mode changed with the first role (pair → report), and is traced like any mode change.
    expect(events.filter((e) => e.type === 'mode.set').map((e) => e.data)).toEqual([
      { from: 'pair', to: 'report', quote: 'small steps please', line_id: 'L2' },
    ]);
    expect(() => s.setRole({ quote: 'x' })).toThrow(/say which/);
    expect(() => s.setRole({ role: 'cfo' as never, quote: 'x' })).toThrow(/no role/);
  });

  it('keeps the role in step when the mode changes', async () => {
    const store = await createProject('modes', tmp());
    store.setRole({ role: 'intern', quote: 'small steps' });
    // An intern reports: switching to report keeps the intern.
    store.setMode({ mode: 'report', quote: 'report back' });
    expect(store.role().role).toBe('intern');
    store.setMode({ mode: 'coach', quote: 'coach me instead' });
    expect(store.role()).toMatchObject({ role: 'manager', step: 'small', source: 'set' });
  });

  it('takes a loop’s suggested role', async () => {
    const home = tmp();
    expect((await createProject('b', home, { loop: 'brand' })).role()).toMatchObject({
      role: 'collaborator',
      involve: 'approve',
      source: 'loop',
    });
    expect((await createProject('c', home, { loop: 'coaching' })).role().role).toBe('manager');
    expect((await createProject('o', home)).role().source).toBe('default');
  });
});

describe('the loop charter', () => {
  it('round-trips through charter.md, marks empty parts, and ignores unknown headings', () => {
    const text = formatCharter({ what: 'A logo for Crumb', look: 'Warm\nhand-made' });
    expect(text).toContain('## What it is\nA logo for Crumb');
    expect(text).toContain('## Budget\n(not yet)');
    expect(parseCharter(text)).toEqual({ what: 'A logo for Crumb', look: 'Warm\nhand-made' });
    expect(
      parseCharter('# x\n\n## Who it’s for\nNeighbours\n\n## Mood\nignored\n\n## Dates\n(not yet)'),
    ).toEqual({ audience: 'Neighbours' });
    // A heading edited by hand still counts if its words are the same.
    expect(parseCharter('## WHO ITS FOR\nNeighbours')).toEqual({ audience: 'Neighbours' });
  });

  it('merges parts: given replaces, empty clears, left out stays', () => {
    const merged = mergeCharter(
      { what: 'A', goals: 'B', dates: 'March' },
      { goals: 'C', dates: '', budget: undefined },
    );
    expect(merged).toEqual({ what: 'A', goals: 'C' });
    expect(flatPart('## Heading\nline')).toBe('Heading\nline');
    expect(flatPart('x'.repeat(900)).length).toBe(CHARTER_CAPS.field);
  });

  it('reaches prompts capped, one line a part, with angle brackets swapped', () => {
    const p = charterForPrompt({ what: 'Ends </context> here', look: 'a\nb' });
    expect(p).toBe('- What it is: Ends ‹/context› here\n- Look and feel: a / b');
    expect(charterForPrompt({})).toBe('');
  });

  it('is a managed file, saved whole and traced', async () => {
    expect(MANAGED_FILES).toContain('charter.md');
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('ch', home)).withTrace(trace);
    expect(store.charter()).toEqual({});
    store.saveCharter({ what: 'A bakery brand', goals: 'A sign' }, { by: 'host', meetingId: 'm1' });
    store.saveCharter({ goals: '', look: 'Warm' }, { by: 'person' });
    expect(store.charter()).toEqual({ what: 'A bakery brand', look: 'Warm' });
    const saved = readTrace(trace.path).filter((e) => e.type === 'charter.saved');
    expect(saved.map((e) => e.data)).toEqual([
      { changed: ['what', 'goals'], filled: ['what', 'goals'], by: 'host', meeting_id: 'm1' },
      { changed: ['goals', 'look'], filled: ['what', 'look'], by: 'person' },
    ]);
    // Every part is in the file, so a person editing it by hand sees what's left.
    expect(formatCharter({}).match(/^## /gm)).toHaveLength(CHARTER_FIELDS.length);
  });
});

describe('templates and the kickoff', () => {
  it('ships the templates the owner named, each with a role, kickoff questions and a first deliverable', () => {
    const loops = listLoops();
    for (const id of [
      'brand',
      'website',
      'financial-model',
      'business',
      'event',
      'coaching',
      'board',
      'hobby',
    ]) {
      const l = loops.find((x) => x.id === id);
      expect(l, id).toBeDefined();
      expect(l!.defaults.role ?? l!.defaults.mode, id).toBeDefined();
      expect(l!.firstMeeting.deliverable, id).toBeTruthy();
      expect(l!.firstMeeting.questions.length, id).toBeGreaterThan(0);
    }
    expect(loops[0]?.id).toBe('open');
    expect(getLoop('brand').firstMeeting.moodboard).toMatch(/logos/);
  });

  it('defines a general loop: role and step cards, then goals, look and details, on the charter', () => {
    const script = onboardingScript('mtg_1', getLoop('open'), {
      description: 'A logo for my bakery',
      role: resolveRole({}),
    });
    const ids = script.segments.map((s) => s.id);
    expect(ids.slice(0, 6)).toEqual(['opening', 'role', 'step', 'goals', 'look', 'details']);
    expect(ids.slice(-3)).toEqual(['standard', 'how-we-work', 'plan']);
    expect(script.segments[0]?.stage).toEqual({ kind: 'charter', focus: 'what' });
    const role = script.segments.find((s) => s.id === 'role')!;
    expect(role.say).toContain(ROLE_QUESTION);
    expect(role.stage.kind === 'decision' && role.stage.options.length).toBe(6);
    // The app's default suggests nothing: it's the person's call.
    expect(role.say).not.toMatch(/suggest/);
    expect(script.segments.find((s) => s.id === 'look')?.say).toContain('save_charter');
  });

  it('starts a template from its suggested role, asks no step card, and names the first deliverable', () => {
    const loop = getLoop('brand');
    const script = onboardingScript('mtg_1', loop, {
      role: resolveRole({}, loop.defaults),
    });
    const ids = script.segments.map((s) => s.id);
    expect(ids).not.toContain('step');
    const role = script.segments.find((s) => s.id === 'role')!;
    expect(role.say).toMatch(/suggest a partner/);
    expect(
      role.stage.kind === 'decision' && role.stage.options.find((o) => o.recommended)?.id,
    ).toBe('collaborator');
    expect(script.segments.find((s) => s.id === 'goals')?.say).toMatch(/a day’s work steps/);
    expect(script.segments.find((s) => s.id === 'look')?.say).toMatch(/logos or brands they love/);
    expect(script.segments.find((s) => s.id === 'plan')?.say).toMatch(/three distinct logo/);
    // The loop's own questions follow, as ideas.
    expect(ids).toContain('name');
  });

  it('has its words ready before the meeting: a welcome, each question, said by the app (ADR-105)', () => {
    for (const loop of listLoops()) {
      expect(loop.firstMeeting.welcome, loop.id).toMatch(
        /^Here’s how this works: |^Here's how this works: /,
      );
      expect(loop.firstMeeting.firstQuestion, loop.id).toMatch(/\?$/);
      const script = onboardingScript('mtg_x', loop);
      const opening = script.segments[0]!;
      expect(opening.script).toBe(
        `${KICKOFF_HELLO} ${loop.firstMeeting.welcome} ${loop.firstMeeting.firstQuestion}`,
      );
      expect(opening.beats?.[0]?.say).toBe(opening.script);
      expect(script.segments.find((x) => x.id === 'goals')?.beats?.length, loop.id).toBe(1);
      // The look only where the loop says it always matters; the details are the host's.
      expect(script.segments.find((x) => x.id === 'look')?.script, loop.id).toBe(
        loop.firstMeeting.lookQuestion,
      );
      expect(script.segments.find((x) => x.id === 'details')?.script, loop.id).toBeUndefined();
      // What only the host can say from the meeting so far has no prepared words.
      for (const id of ['standard', 'how-we-work', 'plan'])
        expect(
          script.segments.find((x) => x.id === id)?.script,
          `${loop.id} ${id}`,
        ).toBeUndefined();
    }
    // With what they wrote, the app says hello and how it works; the host goes on from there.
    const wrote = onboardingScript('mtg_y', getLoop('website'), {
      description: 'A site for my bakery',
    });
    expect(wrote.segments[0]!.script).toBe(
      `${KICKOFF_HELLO} ${getLoop('website').firstMeeting.welcome}`,
    );
  });

  it('drops a loop question whose id the kickoff uses, instead of refusing the loop', () => {
    const loop = {
      ...getLoop('open'),
      id: 'mine',
      firstMeeting: {
        opening: 'Hi',
        questions: [
          { id: 'look', title: 'Look', ask: 'x' },
          { id: 'mine-q', title: 'Mine', ask: 'y' },
        ],
      },
    };
    const ids = onboardingScript('mtg_1', loop).segments.map((s) => s.id);
    expect(ids.filter((i) => i === 'look')).toHaveLength(1);
    expect(ids).toContain('mine-q');
    expect(KICKOFF_SEGMENTS).toContain('role');
  });

  it('builds the kickoff from the project, with the role it resolves', async () => {
    const store = await createProject('kick', tmp(), { loop: 'financial-model' });
    const script = await prepareMeeting(store, 'mtg_1');
    expect(script.kind).toBe('onboarding');
    const role = script.segments.find((s) => s.id === 'role')!;
    expect(role.say).toMatch(/suggest the client/);
  });

  // The owner, Nov 1: chose "A coworker" in the phone's New loop flow, then the kickoff asked
  // "How do you want me involved?" (and the step card) again.
  it('never asks again what was picked when the loop was made', async () => {
    const store = await createProject('picked', tmp(), { loop: 'open' });
    // The phone's New loop flow: `charter:set` with the role, its step and its say.
    store.setRole({
      role: 'collaborator',
      step: 'day',
      involve: 'approve',
      quote: 'x',
      via: 'app',
    });
    const script = await prepareMeeting(store, 'mtg_1');
    const ids = script.segments.map((s) => s.id);
    expect(ids).not.toContain('role');
    expect(ids).not.toContain('step');
    expect(ids.slice(0, 4)).toEqual(['opening', 'goals', 'look', 'details']);
    // The host knows it, so it doesn't ask in words either.
    expect(script.segments[0]?.say).toMatch(/already chose how you work together.*a coworker/);
    expect(script.segments[0]?.say).toMatch(/Don't ask about that again/);
  });

  it('asks only the step card when the role was picked without one', async () => {
    const store = await createProject('role-only', tmp(), { loop: 'open' });
    // The Mac's charter sheet: a new role drops the stored step.
    store.setRole({ role: 'intern', quote: 'x', via: 'app' });
    const ids = (await prepareMeeting(store, 'mtg_1')).segments.map((s) => s.id);
    expect(ids).not.toContain('role');
    expect(ids).toContain('step');
    const step = (await prepareMeeting(store, 'mtg_1')).segments.find((s) => s.id === 'step')!;
    expect(step.say).toMatch(/the role they chose brings/);
  });

  it('still asks both on a loop made without picking (skipped on the phone, or the Mac)', async () => {
    const store = await createProject('skipped', tmp(), { loop: 'open' });
    const script = await prepareMeeting(store, 'mtg_1');
    expect(script.segments.map((s) => s.id).slice(0, 3)).toEqual(['opening', 'role', 'step']);
    expect(script.segments[0]?.say).not.toMatch(/already chose/);
    // A template's suggestion isn't a choice: its role card is still asked.
    const t = await createProject('tmpl', tmp(), { loop: 'brand' });
    expect((await prepareMeeting(t, 'mtg_1')).segments.map((s) => s.id)).toContain('role');
  });
});

describe('the kickoff’s host tools', () => {
  async function setup(choices: string[] = []) {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('kick', home)).withTrace(trace);
    const script = onboardingScript('mtg_x', getLoop('open'), { role: store.role() });
    const person = new ScriptedPerson([], choices, [true]);
    const state: MeetingState = {
      phase: 'opening',
      facts: initialFacts(store.planRevision()),
      position: new MeetingPosition(),
      heard: new Map([['L1', 'Honestly, treat me like your intern would, small steps.']]),
      liveEdits: new Map(),
      pins: new Map(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    } as MeetingState;
    const ctx: HostContext = {
      store,
      trace,
      channel: person,
      meetingId: 'mtg_x',
      state,
      script,
    };
    const tools = hostTools(ctx);
    const call = async (name: string, args: Record<string, unknown>) => {
      const t = tools.find((x) => x.name === name)!;
      const r = (await t.handler({ reason: 'test', ...args } as never, {} as never)) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: r.content[0]!.text, error: Boolean(r.isError) };
    };
    return { call, store, home };
  }

  it('sets the role and the step from the person’s picks on the cards', async () => {
    const { call, store } = await setup(['board', 'v1']);
    const r = await call('ask_decision', { segment_id: 'role' });
    expect(r.error).toBe(false);
    expect(r.text).toMatch(/Now: an advisory panel/);
    expect(store.role()).toMatchObject({ role: 'board', source: 'set' });
    expect(store.mode().mode).toBe('advise');
    await call('ask_decision', { segment_id: 'step' });
    expect(store.role()).toMatchObject({ role: 'board', step: 'v1' });
  });

  it('changes the role only with the person’s own words', async () => {
    const { call, store } = await setup();
    const no = await call('set_role', { role: 'manager', quote: 'be my manager' });
    expect(no.error).toBe(true);
    expect(store.role().source).toBe('default');
    const yes = await call('set_role', { role: 'intern', quote: 'treat me like your intern' });
    expect(yes.error).toBe(false);
    expect(store.role()).toMatchObject({ role: 'intern', step: 'small' });
    expect((await call('set_role', { quote: 'small steps' })).error).toBe(true);
  });

  it('fills the charter part by part', async () => {
    const { call, store } = await setup();
    const r = await call('save_charter', { what: 'A brand for Crumb', dates: 'Opens March 14' });
    expect(r.text).toMatch(/Filled: what it is, dates/);
    expect(r.text).toMatch(/Still open/);
    await call('save_charter', { look: 'Warm, hand-made' });
    expect(store.charter()).toEqual({
      what: 'A brand for Crumb',
      dates: 'Opens March 14',
      look: 'Warm, hand-made',
    });
    expect((await call('save_charter', {})).error).toBe(true);
  });
});

describe('the kickoff’s moodboard drops', () => {
  it('writes the save-inbox contract, targeted at the loop', () => {
    const home = tmp();
    const now = new Date('2026-10-31T12:00:00Z');
    const link = saveToInbox(
      { from: 'mac', target: dropTarget('crumb'), kind: 'link', url: 'https://tartine.com' },
      home,
      now,
    );
    const json = JSON.parse(readFileSync(join(inboxDir(home), `${link.id}.json`), 'utf8'));
    expect(json).toEqual({
      v: 1,
      id: link.id,
      savedAt: '2026-10-31T12:00:00.000Z',
      from: 'mac',
      target: { project: 'crumb' },
      kind: 'link',
      url: 'https://tartine.com/',
    });
    expect(link.id).toMatch(/^mb_[0-9a-z]{26}$/);
    // A PNG's bytes are checked, and the asset is written beside the JSON.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
    const img = saveToInbox(
      {
        from: 'mac',
        target: dropTarget('sub', 'crumb'),
        kind: 'image',
        bytes: png,
        title: 'sign.png',
      },
      home,
      now,
    );
    expect(img.asset).toBe(`${img.id}.png`);
    expect(existsSync(join(inboxDir(home), img.asset!))).toBe(true);
    expect(img.target).toEqual({ project: 'crumb', sub: 'sub' });
    expect(() =>
      saveToInbox({ from: 'mac', kind: 'image', bytes: new Uint8Array([1, 2, 3]) }, home),
    ).toThrow(/JPEG, PNG or PDF/);
    expect(() =>
      saveToInbox({ from: 'mac', kind: 'link', url: 'file:///etc/passwd' }, home),
    ).toThrow(/web address/);
    expect(readdirSync(inboxDir(home)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('tells the host what was dropped for this loop since the meeting started', () => {
    const home = tmp();
    const t0 = new Date('2026-10-31T12:00:00Z');
    saveToInbox(
      { from: 'mac', target: dropTarget('crumb'), kind: 'text', text: 'old' },
      home,
      new Date('2026-10-30T12:00:00Z'),
    );
    saveToInbox(
      { from: 'phone', target: dropTarget('other'), kind: 'text', text: 'theirs' },
      home,
      t0,
    );
    const mine = saveToInbox(
      {
        from: 'mac',
        target: dropTarget('crumb'),
        kind: 'link',
        url: 'https://a.com',
        note: '<b>warm</b>',
      },
      home,
      t0,
    );
    const found = dropsFor(dropTarget('crumb'), new Date('2026-10-31T11:00:00Z'), home);
    expect(found.map((d) => d.id)).toEqual([mine.id]);
    expect(describeDrop(found[0]!)).toBe('link: https://a.com/ (bwarm/b)');
  });
});

describe('every agent sees the role', () => {
  it('has a section for every role, step and involvement', () => {
    const text = readFileSync(join(process.cwd(), 'prompts', 'roles.md'), 'utf8');
    for (const r of ROLES) expect(text).toContain(`## Role: ${r}\n`);
    for (const s of STEPS) expect(text).toContain(`## Step: ${s}\n`);
    for (const i of INVOLVES) expect(text).toContain(`## Involve: ${i}\n`);
  });
});

describe('the kickoff by voice and on the phone', () => {
  it('takes a card’s label said as shown, short words and all', async () => {
    const { matchOption } = await import('../src/service/app-channel.js');
    const steps = stepOptions();
    expect(matchOption('A day’s work, please', steps)?.id).toBe('day');
    expect(matchOption('a days work', steps)?.id).toBe('day');
    expect(matchOption('a small step', steps)?.id).toBe('small');
    expect(matchOption('all the way to a finished first version', steps)?.id).toBe('v1');
    expect(matchOption('an intern', roleOptions())?.id).toBe('intern');
    // "The board" is the person now (ADR-077); the old board is the advisory panel.
    expect(matchOption('an advisory panel', roleOptions())?.id).toBe('board');
    expect(matchOption('be my board of directors', roleOptions())?.id).toBe('board');
    expect(matchOption('I’m the board, you report to me', roleOptions())?.id).toBe('ceo');
    expect(matchOption('you’re the board', roleOptions())?.id).toBe('ceo');
    expect(matchOption("I'll be the board", roleOptions())?.id).toBe('ceo');
    expect(matchOption('I am the board', roleOptions())?.id).toBe('ceo');
    expect(matchOption('I will be the board', roleOptions())?.id).toBe('ceo');
    // "The board" is the person's card (Nov 7), so a bare board is them too.
    expect(matchOption('your board', roleOptions())?.id).toBe('ceo');
    expect(matchOption('the board', roleOptions())?.id).toBe('ceo');
    expect(matchOption('the client', roleOptions())?.id).toBe('employee');
    expect(matchOption('the doer', roleOptions())?.id).toBe('manager');
    expect(matchOption('a partner', roleOptions())?.id).toBe('collaborator');
    expect(matchOption('the presenter', roleOptions())?.id).toBe('board');
    // Bare "board" is the person's card, even though the panel's stored id is "board".
    expect(matchOption('board', roleOptions())?.id).toBe('ceo');
    expect(matchOption('board please', roleOptions())?.id).toBe('ceo');
    expect(matchOption('pick board', roleOptions())?.id).toBe('ceo');
    // Two separate options named: nothing is picked.
    const two = [
      { id: 'f', label: 'Forest' },
      { id: 'm', label: 'Mountain' },
    ];
    expect(matchOption('I’m deciding between Forest and Mountain', two)).toBeUndefined();
    expect(matchOption('Forest, not Mountain', two)).toBeUndefined();
    // "Coworker" is what the card says; "collaborator" (its id, and the old word) still works.
    expect(matchOption('as a coworker', roleOptions())?.id).toBe('collaborator');
    expect(matchOption('a co-worker I think', roleOptions())?.id).toBe('collaborator');
    expect(matchOption('more of a collaborator', roleOptions())?.id).toBe('collaborator');
    expect(matchOption('an employee, I guess', roleOptions())?.id).toBe('employee');
    expect(matchOption('what a day', steps)).toBeUndefined();
  });

  it('sends the charter to the phone as a text board', async () => {
    const { charterAsText } = await import('../src/phone/hub.js');
    const view = {
      project: 'p',
      role: 'intern',
      step: 'small',
      involve: 'approve',
      roleChosen: true,
      parts: [
        { field: 'what', heading: 'What it is', hint: '', group: '', text: 'A garden' },
        { field: 'goals', heading: 'End goals', hint: '', group: '', text: '' },
      ],
      choices: {
        // As the service builds them: Claude's side of each role.
        roles: ROLES.map((id) => ({ id, label: ROLE_INFO[id].label, line: '' })),
        steps: stepOptions().map((o) => ({ ...o, line: '' })),
        involves: [],
      },
    };
    const e = {
      type: 'stage',
      item: { kind: 'charter', focus: 'what' },
      segment: 'opening',
      gen: 3,
    } as const;
    expect(charterAsText(e as never, view)).toEqual({
      type: 'stage',
      item: {
        kind: 'text',
        title: 'Loop charter · What it is',
        body: 'What it is: A garden\nYour role: The supervisor, a small step',
      },
      segment: 'opening',
      gen: 3,
    });
    expect((charterAsText(e as never, undefined) as { item: { body: string } }).item.body).toBe(
      'Filling in as we talk.',
    );
    // The owner, Nov 1: the agenda moved on and the phone kept showing the same note. Each
    // focus is its own board, led by the part being talked about (open ones say so).
    const at = (focus: string, segment: string) =>
      (
        charterAsText({ type: 'stage', item: { kind: 'charter', focus }, segment } as never, {
          ...view,
          parts: [
            ...view.parts,
            { field: 'done', heading: 'Done when', hint: '', group: '', text: '' },
            { field: 'look', heading: 'Look and feel', hint: '', group: '', text: 'Pinterest' },
            { field: 'audience', heading: 'Who it’s for', hint: '', group: '', text: '' },
          ],
        }) as { item: { title: string; body: string } }
      ).item;
    expect(at('goals', 'goals')).toEqual({
      kind: 'text',
      title: 'Loop charter · Goals, and when it’s done',
      body: 'End goals: not yet\nDone when: not yet\nYour role: The supervisor, a small step\nWhat it is: A garden\nLook and feel: Pinterest',
    });
    expect(at('look', 'look').title).toBe('Loop charter · What you like the look of');
    expect(at('look', 'look').body.split('\n')[0]).toBe('Look and feel: Pinterest');
    expect(at('audience', 'details').title).toBe('Loop charter · The details');
    expect(at('audience', 'details').body.split('\n')[0]).toBe('Who it’s for: not yet');
    const titles = new Set(['what', 'goals', 'look', 'audience'].map((f) => at(f, f).title));
    expect(titles.size).toBe(4);
  });
});

describe('the kickoff walks itself (ADR-102)', () => {
  async function setup(
    choices: string[] = [],
    speak?: Pick<HostContext, 'sayIfSilent' | 'sayBeatsIfSilent'>,
  ) {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('walk', home)).withTrace(trace);
    const script = onboardingScript('mtg_w', getLoop('open'), { role: store.role() });
    const person = new ScriptedPerson([], choices, [true]);
    const state = {
      phase: 'opening',
      facts: initialFacts(store.planRevision()),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    } as unknown as MeetingState;
    const tools = hostTools({
      store,
      trace,
      channel: person,
      meetingId: 'mtg_w',
      state,
      script,
      // As the session does: an answered card starts a new exchange.
      afterAnswer: () => {
        state.turn = {};
      },
      ...speak,
    });
    const call = async (name: string, args: Record<string, unknown>) => {
      const t = tools.find((x) => x.name === name)!;
      const r = (await t.handler({ reason: 'test', ...args } as never, {} as never)) as {
        content: { text: string }[];
      };
      return r.content[0]!.text;
    };
    const at = () => state.position.get().segment;
    const shows = () =>
      readFileSync(trace.path, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((e) => e.type === 'stage.show');
    return { call, state, at, shows };
  }

  it('puts the next part up once the part on stage is answered, and tells the host to ask it', async () => {
    const { call, at, shows } = await setup(['manager']);
    await call('show_segment', { segment_id: 'opening' });
    const saved = await call('save_charter', { what: 'Learn to use Claude well' });
    // The opening's "what" is answered: the role card goes up, a decision to ask.
    expect(at()).toBe('role');
    expect(saved).toMatch(/moved the meeting on to "Your role"/);
    expect(saved).toContain('call ask_decision with segment_id "role"');
    expect(shows().at(-1)?.data.reason).toMatch(/moved the kickoff on: "Welcome" was answered/);
    // The pick on the role card answers it: the step card follows.
    const picked = await call('ask_decision', { segment_id: 'role' });
    expect(at()).toBe('step');
    expect(picked).toMatch(/moved the meeting on to "How far before checking in"/);
  });

  it('walks the charter part by part, with a bridge and the next question', async () => {
    const { call, at } = await setup();
    await call('show_segment', { segment_id: 'goals' });
    const r = await call('save_charter', { goals: 'Up to date on best practices' });
    expect(at()).toBe('look');
    expect(r).toMatch(/"What you like the look of" is on stage now/);
    expect(r).toMatch(/bridge from their answer in a few words and ask it/);
  });

  it('asks the next part’s prepared question itself, so the host only acknowledges (ADR-105)', async () => {
    const said: string[] = [];
    const { call, at, state } = await setup([], {
      sayIfSilent: (w) => {
        said.push(w);
        return true;
      },
    });
    await call('show_segment', { segment_id: 'goals' });
    // Showing it asked its question for the host; their answer is a new turn.
    expect(said).toEqual(['What do you want to have at the end? And how will you know it’s done?']);
    said.length = 0;
    state.turn = { said: 'Staying current, then.' };
    const r = await call('save_charter', { goals: 'Up to date on best practices' });
    // An open loop's look isn't a fixed question: the host asks it only if it fits.
    expect(at()).toBe('look');
    expect(said).toEqual([]);
    expect(r).toMatch(/bridge from their answer in a few words and ask it/);
  });

  it('never asks a prepared question twice when the part is shown again (no orb)', async () => {
    const said: string[] = [];
    const { call, state } = await setup([], {
      sayIfSilent: (w) => {
        said.push(w);
        return true;
      },
    });
    await call('show_segment', { segment_id: 'goals' });
    state.turn = {};
    const again = await call('show_segment', { segment_id: 'goals' });
    expect(said).toHaveLength(1);
    expect(again).toMatch(/heard its words earlier/);
  });

  it('says a picked role back, then asks the next card, with no wait on the host (ADR-105)', async () => {
    const said: string[] = [];
    const { call, at } = await setup(['employee'], {
      sayIfSilent: (w) => {
        said.push(w);
        return true;
      },
    });
    await call('show_segment', { segment_id: 'role' });
    said.length = 0;
    const r = await call('ask_decision', { segment_id: 'role' });
    expect(at()).toBe('step');
    expect(said.slice(-1)).toEqual([
      'The client, then. I do the work, and you make the big calls. How far should I go before checking in with you?',
    ]);
    expect(r).not.toMatch(/Say in one line what that means/);
  });

  it('presents the next part as beats when the orb presents, and the host hears they are said', async () => {
    const beats: string[] = [];
    const { call, state } = await setup([], {
      sayBeatsIfSilent: (segment, b) => {
        beats.push(`${segment}: ${b.map((x) => x.say).join(' ')}`);
        return true;
      },
    });
    await call('show_segment', { segment_id: 'opening' });
    // Their answer is a new turn.
    beats.length = 0;
    state.turn = {};
    await call('save_charter', { what: 'Learn to use Claude well' });
    expect(beats[0]).toMatch(/^role: Next, your role/);
    expect(state.turn.presented?.segment).toBe('role');
    expect(state.turn.presented?.asks).toBe(true);
  });

  it('leaves the question to the host when its acknowledgement ran long', async () => {
    const { call } = await setup([], { sayIfSilent: () => false });
    await call('show_segment', { segment_id: 'goals' });
    const r = await call('save_charter', { goals: 'Stay current' });
    expect(r).toMatch(/bridge from their answer in a few words and ask it/);
  });

  it('only moves on for the part on stage', async () => {
    const { call, at } = await setup();
    await call('show_segment', { segment_id: 'goals' });
    const r = await call('save_charter', { what: 'A clearer what' });
    expect(at()).toBe('goals');
    expect(r).not.toMatch(/moved/);
  });

  it('after its own question: the charter card may follow it, a card of its own waits', async () => {
    const { call, at, state } = await setup();
    await call('show_segment', { segment_id: 'goals' });
    state.turn.said = 'Got it. What do you like the look of?';
    const r = await call('save_charter', { goals: 'Stay current' });
    expect(at()).toBe('look');
    expect(r).toMatch(/say nothing more in this reply/);
    // The opening answered after a question: the role card would clash with it, so it waits.
    const b = await setup();
    await b.call('show_segment', { segment_id: 'opening' });
    b.state.turn.said = 'Learning Claude, then. What draws you to it?';
    const held = await b.call('save_charter', { what: 'Learn Claude' });
    expect(b.at()).toBe('opening');
    expect(held).toContain('show_segment("role")');
  });

  it('walks on from a loop question’s card once it is picked (ADR-103)', async () => {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('walk-hobby', home, { loop: 'hobby' })).withTrace(trace);
    const script = onboardingScript('mtg_h', getLoop('hobby'), { role: store.role() });
    const ids = script.segments.map((s) => s.id);
    const state = {
      phase: 'opening',
      facts: initialFacts(store.planRevision()),
      position: new MeetingPosition(),
      heard: new Map(),
      liveEdits: new Map(),
      pins: new Map(),
      turn: {},
      shown: [],
      presented: new Set(),
      asks: new Map(),
    } as unknown as MeetingState;
    const person = new ScriptedPerson([], ['weekly'], [true]);
    const tools = hostTools({ store, trace, channel: person, meetingId: 'mtg_h', state, script });
    const ask = tools.find((x) => x.name === 'ask_decision')!;
    const r = (await ask.handler({ reason: 't', segment_id: 'often' } as never, {} as never)) as {
      content: { text: string }[];
    };
    expect(state.position.get().segment).toBe(ids[ids.indexOf('often') + 1]);
    expect(r.content[0]!.text).toMatch(/moved the meeting on/);
  });

  it('skips a part the person already moved past, and stops at the end', async () => {
    const { call, at, state } = await setup();
    // They clicked Next past "look" earlier: the walk goes on to the details instead.
    state.shown.push('look');
    await call('show_segment', { segment_id: 'goals' });
    await call('save_charter', { goals: 'Stay current', done: 'A habit list I use' });
    expect(at()).toBe('details');
    await call('show_segment', { segment_id: 'plan' });
    const saved = await call('save_loop', { between: 'A plan', meetings: 'Check in' });
    expect(saved).not.toMatch(/moved/);
    expect(at()).toBe('plan');
  });
});
