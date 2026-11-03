import { describe, expect, it } from 'vitest';
import { parseTranscript, RecordedTranscript } from '../src/core/meeting/channels.js';
import { Inbox } from '../src/core/meeting/inbox.js';
import {
  blockers,
  canTransition,
  confirmationBlocker,
  initialFacts,
  type MeetingFacts,
} from '../src/core/meeting/phase.js';
import { prepareMeeting } from '../src/core/meeting/prepare.js';
import { commit } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { eventsOf, readTrace } from '../src/core/trace/reader.js';
import { testTrace, tmp } from './helpers.js';

const facts = (over: Partial<MeetingFacts> = {}): MeetingFacts => ({
  ...initialFacts('rev1'),
  ...over,
});

describe('phase machine', () => {
  it('requires the agenda before leaving opening', () => {
    expect(canTransition('opening', 'review', facts())).toMatchObject({ ok: false });
    expect(canTransition('opening', 'review', facts({ agendaShown: true }))).toEqual({ ok: true });
    expect(canTransition('opening', 'feedback', facts({ agendaShown: true }))).toEqual({
      ok: true,
    });
  });

  it('rejects skipping phases and going back to opening', () => {
    const r = canTransition('opening', 'schedule', facts({ agendaShown: true }));
    expect(r.ok).toBe(false);
    expect(canTransition('feedback', 'opening', facts()).ok).toBe(false);
    expect(canTransition('ended', 'close', facts()).ok).toBe(false);
  });

  it('close needs an updated plan and no live edits in flight', () => {
    const r = canTransition('feedback', 'close', facts({ pendingEdits: 1 }));
    expect(!r.ok && r.missing).toHaveLength(2);
    expect(canTransition('feedback', 'close', facts({ planUpdated: true })).ok).toBe(true);
  });

  it('schedule needs a confirmation for the current plan revision', () => {
    expect(canTransition('close', 'schedule', facts()).ok).toBe(false);
    const stale = facts({ confirmation: { confirmed: true, planRevision: 'rev0' } });
    const r = canTransition('close', 'schedule', stale);
    expect(!r.ok && r.missing[0]).toMatch(/plan changed/);
    expect(
      canTransition(
        'close',
        'schedule',
        facts({ confirmation: { confirmed: true, planRevision: 'rev1' } }),
      ).ok,
    ).toBe(true);
    expect(
      canTransition(
        'close',
        'schedule',
        facts({ confirmation: { confirmed: false, planRevision: 'rev1' } }),
      ).ok,
    ).toBe(false);
  });

  it('asks for the close’s confirmation only in close, so one yes is never spent twice', () => {
    expect(confirmationBlocker('close')).toBeUndefined();
    for (const p of ['opening', 'review', 'feedback', 'schedule'] as const)
      expect(confirmationBlocker(p)).toMatch(/update_plan.*close/);
    expect(confirmationBlocker('opening')).toMatch(/through review or feedback/);
  });

  it('ended needs a booking or an explicit decline, and a still-valid confirmation', () => {
    const ok = { confirmation: { confirmed: true, planRevision: 'rev1' } };
    expect(canTransition('schedule', 'ended', facts(ok)).ok).toBe(false);
    expect(canTransition('schedule', 'ended', facts({ ...ok, scheduled: true })).ok).toBe(true);
    expect(canTransition('schedule', 'ended', facts({ ...ok, scheduleDeclined: true })).ok).toBe(
      true,
    );
    // Codex review: plan edited after entering schedule, or an edit still running.
    expect(
      canTransition(
        'schedule',
        'ended',
        facts({ scheduled: true, confirmation: { confirmed: true, planRevision: 'rev0' } }),
      ).ok,
    ).toBe(false);
    expect(
      canTransition('schedule', 'ended', facts({ ...ok, scheduled: true, pendingEdits: 1 })).ok,
    ).toBe(false);
  });

  it('can go back from close to feedback', () => {
    expect(canTransition('close', 'feedback', facts({ agendaShown: true })).ok).toBe(true);
  });

  it('lists blockers for the host every turn', () => {
    expect(Object.keys(blockers('opening', facts()))).toEqual(['review', 'feedback']);
    expect(blockers('opening', facts({ agendaShown: true }))).toEqual({});
  });
});

describe('recorded transcript', () => {
  const md = `# Onboarding\n\n**Maya:** I run a bakery.\nIt's called Crumb.\nHost: Option A or B?\nMaya: B please.\n`;
  it('parses speakers, continuation lines and who is the person', () => {
    expect(parseTranscript(md)).toEqual([
      { lineId: 'L1', speaker: 'Maya', text: "I run a bakery. It's called Crumb.", isPerson: true },
      { lineId: 'L2', speaker: 'Host', text: 'Option A or B?', isPerson: false },
      { lineId: 'L3', speaker: 'Maya', text: 'B please.', isPerson: true },
    ]);
  });

  it('records a choice only when it cites a line the person said', async () => {
    const t = new RecordedTranscript(md);
    const options = [
      { id: 'A', label: 'Photo' },
      { id: 'B', label: 'Illustration' },
    ];
    expect(await t.choose('Hero?', options)).toMatchObject({ ok: false });
    expect(await t.choose('Hero?', options, { lineId: 'L2', optionId: 'B' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not the person/),
    });
    expect(await t.choose('Hero?', options, { lineId: 'L3', optionId: 'C' })).toMatchObject({
      ok: false,
    });
    expect(await t.choose('Hero?', options, { lineId: 'L3', optionId: 'B' })).toEqual({
      ok: true,
      via: 'transcript',
      optionId: 'B',
      quote: 'L3 Maya: B please.',
    });
    expect(await t.confirm('next steps', { lineId: 'L9' })).toMatchObject({ ok: false });
  });

  it('delivers the transcript once, with line ids', async () => {
    const t = new RecordedTranscript(md);
    expect((await t.nextTurn())?.text).toContain('[L3] Maya: B please.');
    expect(await t.nextTurn()).toBeNull();
  });
});

describe('transcript agreement guard', () => {
  it('accepts clear agreement and rejects hesitation cited as agreement', async () => {
    const { readsAsAgreement } = await import('../src/core/meeting/channels.js');
    expect(readsAsAgreement("Yes, that's exactly it.")).toBe(true);
    expect(readsAsAgreement('Thursday morning works, say 10am')).toBe(true);
    expect(
      readsAsAgreement("I'm honestly not sure about the plan yet. I want to sleep on it."),
    ).toBe(false);
    expect(readsAsAgreement("I'll have to check my calendar and get back to you.")).toBe(false);
    expect(readsAsAgreement('The hours look right.')).toBe(false);
    // Codex review (M2): clause-level negation, and positive idioms.
    expect(readsAsAgreement('That is not okay.')).toBe(false);
    expect(readsAsAgreement("Yes, I can't attend then.")).toBe(false);
    expect(readsAsAgreement('Yes, no changes needed.')).toBe(true);
    expect(readsAsAgreement('Yes, that’s exactly it.')).toBe(true);
    const t = new RecordedTranscript(
      "Maya: I'm not sure about the plan yet.\nMaya: Yes, let's do it.",
    );
    expect(await t.confirm('plan', { lineId: 'L1' })).toMatchObject({ ok: false });
    expect(await t.confirm('plan', { lineId: 'L2' })).toMatchObject({ ok: true, confirmed: true });
  });
});

describe('inbox', () => {
  it('stamps only user input as human and traces every message', async () => {
    const trace = testTrace('host');
    const inbox = new Inbox(trace);
    inbox.push({ source: 'user', text: 'hi', lineId: 'L1' });
    inbox.push({ source: 'builder', text: 'edit_1 done' });
    inbox.close();
    const msgs = [];
    for await (const m of inbox) msgs.push(m);
    expect(msgs.map((m) => m.origin)).toEqual([
      { kind: 'human' },
      { kind: 'channel', server: 'inloop' },
    ]);
    expect(msgs[1]?.message.content).toBe('[builder] edit_1 done');
    expect(eventsOf(readTrace(trace.path), 'input').map((i) => i.source)).toEqual([
      'user',
      'builder',
    ]);
  });
});

describe('prepare meeting', () => {
  it('scripts an onboarding for a new project', async () => {
    const store = await createProject('prep1', tmp());
    const script = await prepareMeeting(store, 'mtg_1');
    expect(script.kind).toBe('onboarding');
    // The kickoff opens on the loop charter (ADR-055).
    expect(script.segments[0]?.stage.kind).toBe('charter');
  });

  it('says plainly when nothing was built, so the host can offer to reschedule', async () => {
    const store = await createProject('prep2', tmp());
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: (await import('../src/core/project/git.js').then((g) => g.head(store.dir)))!,
    });
    const script = await prepareMeeting(store, 'mtg_b');
    expect(script.prepStatus).toBe('nothing_new');
    expect(script.segments[0]?.say).toMatch(/reschedule/);
  });

  it('doesn’t blame the app when the last meeting only just ended', async () => {
    // The owner rejoined five seconds after a dropped phone meeting (Nov 1) and heard "probably
    // because the app wasn't running".
    const store = await createProject('prep2b', tmp());
    const { head } = await import('../src/core/project/git.js');
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      ended_at: new Date(Date.now() - 12 * 60_000).toISOString(),
      base_commit: (await head(store.dir))!,
    });
    const say = (await prepareMeeting(store, 'mtg_b')).segments[0]?.say;
    expect(say).toMatch(/ended 12 minutes ago/);
    expect(say).not.toMatch(/wasn’t running/);
  });

  it('presents builder commits since the last meeting', async () => {
    const store = await createProject('prep3', tmp());
    const { head } = await import('../src/core/project/git.js');
    const base = (await head(store.dir))!;
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: base,
    });
    const { added } = store.updatePlan(
      [
        { op: 'add_task', phase: 'Draft', text: 'Hero' },
        { op: 'add_task', phase: 'Draft', text: 'Menu' },
      ],
      'x',
    );
    store.write('site/index.html', '<h1>Crumb</h1>');
    await commit(store.dir, 'Add hero', { 'InLoop-Run': 'run_x', 'InLoop-Task': added[0]! }, [
      'site',
      'plan.md',
    ]);
    const script = await prepareMeeting(store, 'mtg_b');
    expect(script.prepStatus).toBe('partial');
    expect(script.segments.map((s) => s.title)).toContain('Hero');
  });
});

describe('feedback guard', () => {
  it('treats bare agreement as not-feedback, in any common form', async () => {
    const { isBareAgreement } = await import('../src/core/meeting/agreement.js');
    for (const t of [
      "Yes, that's exactly it.",
      'Exactly.',
      'Yes, exactly.',
      'Yes, that’s perfect!',
      'Sounds good, yep',
    ]) {
      expect(isBareAgreement(t), t).toBe(true);
    }
    for (const t of [
      'Yes, but make the headline bigger',
      'The headline is too long',
      'Perfect hours, wrong address',
    ]) {
      expect(isBareAgreement(t), t).toBe(false);
    }
  });
});

describe('channel wrapper', () => {
  it('keeps state on the real channel, so answers reach a pending choice', async () => {
    const { withTranscript } = await import('../src/core/meeting/session.js');
    class Stateful {
      readonly kind = 'voice' as const;
      readonly mode = 'live' as const;
      pending: ((id: string) => void) | undefined;
      async nextTurn() {
        return null;
      }
      async say() {}
      async show() {}
      choose() {
        return new Promise<{ ok: true; via: 'click'; optionId: string }>((resolve) => {
          this.pending = (id) => resolve({ ok: true, via: 'click', optionId: id });
        });
      }
      async confirm() {
        return { ok: false as const, error: 'n/a' };
      }
      async rate() {
        return null;
      }
      note() {}
    }
    const real = new Stateful();
    const said: string[] = [];
    const wrapped = withTranscript(real, (t) => said.push(t));
    const answer = wrapped.choose('A or B?', [
      { id: 'A', label: 'a' },
      { id: 'B', label: 'b' },
    ]);
    expect(real.pending).toBeTypeOf('function');
    real.pending!('B');
    await expect(answer).resolves.toMatchObject({ optionId: 'B' });
    await wrapped.say('hello');
    expect(said).toEqual(['hello']);
  });
});
