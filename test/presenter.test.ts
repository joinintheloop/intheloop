import { describe, expect, it } from 'vitest';
import {
  inputsKey,
  loadPrepared,
  PREPARED_FILE,
  prepareMeeting,
} from '../src/core/meeting/prepare.js';
import { checkDraft, type PlanDraft } from '../src/core/meeting/presenter.js';
import { renderScript } from '../src/core/meeting/session.js';
import type { MeetingScript } from '../src/core/meeting/stage.js';
import { commit, head } from '../src/core/project/git.js';
import { createProject } from '../src/core/project/scaffold.js';
import { tmp } from './helpers.js';

const base: MeetingScript = {
  meetingId: 'mtg_next',
  kind: 'regular',
  prepStatus: 'ready',
  author: 'code',
  segments: [
    { id: 'opening', title: 'Opening', say: 'x', stage: { kind: 'agenda', items: ['a'] } },
    {
      id: 'change-abc1234',
      title: 'Bigger name',
      say: 'x',
      stage: { kind: 'before_after', before: 'abc1234^', after: 'abc1234' },
    },
    { id: 'q_1', title: 'Question', say: 'x', stage: { kind: 'question', text: 'Logo file?' } },
    {
      id: 'next',
      title: 'Next steps',
      say: 'x',
      stage: { kind: 'slide', title: 'Next', bullets: [] },
    },
  ],
};

const words = 'The name is bigger now, as you asked.';
const good = (): PlanDraft => ({
  story: 'Show the bigger name, then settle the logo.',
  segments: [
    { id: 'opening', section: 'Start', title: 'Welcome back', script: words, use: 'opening' },
    {
      id: 'change-abc1234',
      section: 'What changed',
      title: 'Bigger name',
      script: words,
      use: 'change-abc1234',
    },
    {
      id: 'logo',
      section: 'Your call',
      title: 'Your logo',
      script: 'Do you have the logo as a file?',
      use: 'q_1',
    },
    {
      id: 'hero-style',
      section: 'Your call',
      title: 'Hero style',
      script: 'Two ways to go with the hero.',
      stage: {
        kind: 'decision',
        question: 'Which hero?',
        options: [
          { id: 'A', label: 'Photo' },
          { id: 'B', label: 'Big type' },
        ],
      },
      branches: {
        A: { say: 'A photo it is.', ask: 'Do you have one?', note: 'Hero uses a photo' },
        B: { say: 'Big type it is.', next: 'next', note: 'Hero is type only' },
      },
    },
    {
      id: 'next',
      section: 'Next',
      title: 'Next steps',
      script: 'Here is what I do next.',
      use: 'next',
    },
  ],
});

describe('checking a drafted meeting plan', () => {
  it('accepts a plan that covers every change and question, with every branch planned', () => {
    const r = checkDraft(base, good());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.script.author).toBe('model');
    const hero = r.script.segments.find((s) => s.id === 'hero-style')!;
    expect(Object.keys(hero.branches!)).toEqual(['A', 'B']);
    // Reused stages come from the prepared script, so before/afters show real commits.
    expect(r.script.segments[1]!.stage).toEqual(base.segments[1]!.stage);
  });

  it('rejects a plan that drops a change or a question', () => {
    const d = good();
    d.segments = d.segments.filter((s) => s.use !== 'change-abc1234' && s.use !== 'q_1');
    const r = checkDraft(base, d);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/change-abc1234.*missing/);
    expect(r.errors.join('\n')).toMatch(/q_1.*missing/);
  });

  it('takes an open question asked as a decision under its own id', () => {
    const d = good();
    const [hero] = d.segments.splice(3, 1);
    // A card about something else would close the logo question with an answer to another one.
    d.segments[2] = { ...hero!, id: 'q_1' };
    const other = checkDraft(base, d);
    expect(other.ok ? '' : other.errors.join('\n')).toMatch(/q_1: that open question asks "Logo/);
    if (hero!.stage?.kind !== 'decision') throw new Error('not a decision');
    d.segments[2] = {
      ...hero!,
      id: 'q_1',
      stage: {
        ...hero!.stage,
        question: 'Do you have your logo, or should I set the name in type?',
      },
    };
    const r = checkDraft(base, d);
    if (!r.ok) throw new Error(r.errors.join('\n'));
    expect(r.script.segments.find((s) => s.id === 'q_1')?.stage.kind).toBe('decision');
  });

  describe('changes shown together', () => {
    const many: MeetingScript = {
      ...base,
      segments: [
        {
          ...base.segments[0]!,
          stage: {
            kind: 'changes',
            items: [
              { segment: 'change-abc1234', title: 'Bigger name', sha: 'abc1234' },
              { segment: 'change-0000001', title: 'Fix 1', sha: '0000001' },
            ],
          },
        },
        base.segments[1]!,
        ...Array.from({ length: 13 }, (_, i) => {
          const sha = String(i + 1).padStart(7, '0');
          return {
            id: `change-${sha}`,
            title: `Fix ${i + 1}`,
            built: `Fixed part ${i + 1}.`,
            say: 'x',
            stage: { kind: 'before_after' as const, before: `${sha}^`, after: sha },
          };
        }),
        ...base.segments.slice(2),
      ],
    };
    const fixes = many.segments.map((s) => s.id).filter((id) => id.startsWith('change-0'));

    it('lets a build of more changes than a plan has room for still have a plan', () => {
      const d = good();
      d.segments[1]!.also = fixes;
      const r = checkDraft(many, d);
      if (!r.ok) throw new Error(r.errors.join('\n'));
      // The overview's card for a grouped change opens the segment that covers it.
      const top = r.script.segments[0]!.stage;
      expect(top.kind === 'changes' && top.items.map((i) => i.segment)).toEqual([
        'change-abc1234',
        'change-abc1234',
      ]);
      // Shown live, so all of them are there; the before/after would be only the first.
      expect(r.script.segments[1]!.stage).toMatchObject({ kind: 'site', page: 'index.html' });
      // The host can speak to each one.
      expect(r.script.segments[1]!.say).toContain('Fixed part 13.');
      // The prepared script isn't changed by it.
      const was = many.segments[0]!.stage;
      expect(was.kind === 'changes' && was.items[1]!.segment).toBe('change-0000001');
    });

    it('keeps a group to one page, so what it lists is on screen', () => {
      const d = good();
      d.segments[1]!.also = fixes;
      const two = structuredClone(many);
      const last = two.segments.find((s) => s.id === fixes[12])!;
      if (last.stage.kind === 'before_after') last.stage.page = 'prices.html';
      const r = checkDraft(two, d);
      expect(r.ok ? '' : r.errors.join('\n')).toMatch(/change-0000013" is on another page/);
    });

    it('says which change a group left out, lists twice or made up', () => {
      const d = good();
      d.segments[1]!.also = [...fixes.slice(1), fixes[1]!, 'change-fffffff'];
      d.segments[2]!.also = [fixes[2]!];
      const r = checkDraft(many, d);
      const said = r.ok ? '' : r.errors.join('\n');
      expect(said).toMatch(/change-0000001.*missing/);
      expect(said).toMatch(/change-0000002" is already covered/);
      expect(said).toMatch(/change-fffffff", which isn't a prepared change/);
      expect(said).toMatch(/logo: .also. goes with/);
    });
  });

  it('rejects a decision with an unplanned option or a branch to nowhere', () => {
    const d = good();
    const hero = d.segments[3]!;
    hero.branches = { A: { say: 'ok', next: 'nowhere', note: 'n/a' } };
    const r = checkDraft(base, d);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/option B/);
    expect(r.errors.join('\n')).toMatch(/"nowhere"/);
  });

  it('rejects before/afters of commits that were never built', () => {
    const d = good();
    d.segments.splice(2, 0, {
      id: 'fake',
      section: 'What changed',
      title: 'Imagined change',
      script: 'Look at this.',
      stage: { kind: 'before_after', before: 'deadbeef^', after: 'deadbeef' },
    });
    const r = checkDraft(base, d);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/reusing its prepared change segment/);
  });

  it('shows a page change live when asked, so beats can point at what changed', () => {
    const d = good();
    d.segments[1] = {
      id: 'change-abc1234',
      section: 'What changed',
      title: 'Bigger name',
      use: 'change-abc1234',
      live: true,
      beats: [{ id: 'name', say: 'The name is twice the size now.', at: 'name' }],
    };
    const r = checkDraft(base, d, { 'index.html': ['name', 'order'] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The change's own page, live, still tied to its commit for "Why this changed".
    expect(r.script.segments[1]!.stage).toEqual({
      kind: 'site',
      page: 'index.html',
      change: 'abc1234',
    });
    // Its anchors are checked on that page like any other.
    d.segments[1]!.beats = [{ id: 'logo', say: 'Here is the logo.', at: 'logo' }];
    const bad = checkDraft(base, d, { 'index.html': ['name', 'order'] });
    expect(!bad.ok && bad.errors.join('\n')).toMatch(/no anchor "logo" on index.html/);
  });

  it('keeps `live` to page changes', () => {
    const d = good();
    d.segments[2] = { ...d.segments[2]!, live: true };
    d.segments.push({
      id: 'tour',
      section: 'What changed',
      title: 'The page',
      script: 'Here is the page.',
      live: true,
      stage: { kind: 'site' },
    });
    const r = checkDraft(base, d);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('\n')).toMatch(/logo: `live` is for a page change/);
    expect(r.errors.join('\n')).toMatch(/tour: `live` goes with `use`/);
  });

  it('needs the opening first', () => {
    const d = good();
    d.segments.push(d.segments.shift()!);
    const r = checkDraft(base, d);
    expect(r.ok).toBe(false);
  });
});

describe('plans that would mislead the meeting (Codex review)', () => {
  const errorsOf = (d: PlanDraft) => {
    const r = checkDraft(withOverview, d);
    return r.ok ? '' : r.errors.join('\n');
  };
  const withOverview: MeetingScript = {
    ...base,
    segments: [
      {
        ...base.segments[0]!,
        stage: {
          kind: 'changes',
          items: [{ segment: 'change-abc1234', title: 'Bigger name', sha: 'abc1234' }],
        },
      },
      ...base.segments.slice(1),
    ],
  };

  it('rejects two options with the same id', () => {
    const d = good();
    const hero = d.segments[3]!;
    if (hero.stage?.kind === 'decision') hero.stage.options[1]!.id = 'A';
    expect(errorsOf(d)).toMatch(/each option needs its own id/);
  });

  it('rejects a change id that shows something else', () => {
    const d = good();
    d.segments[1] = {
      id: 'change-abc1234',
      section: 'What changed',
      title: 'Not really',
      script: 'Something unrelated here.',
      stage: { kind: 'slide', title: 'Other', bullets: [] },
    };
    expect(errorsOf(d)).toMatch(/belongs to a prepared segment/);
  });

  it('rejects an overview pointing at a commit that is not a prepared change', () => {
    const d = good();
    d.segments[0] = {
      ...d.segments[0]!,
      use: undefined,
      stage: {
        kind: 'changes',
        items: [{ segment: 'next', title: 'Fake', sha: 'deadbee' }],
      },
    };
    expect(errorsOf(d)).toMatch(/isn't a prepared change/);
  });

  it('rejects renaming a change the reused overview still links to', () => {
    const d = good();
    d.segments[1] = { ...d.segments[1]!, id: 'the-update' };
    expect(errorsOf(d)).toMatch(/links to "change-abc1234"/);
  });
});

describe('the host sees the plan', () => {
  it('renders sections, words and each branch', () => {
    const r = checkDraft(base, good());
    if (!r.ok) throw new Error(r.errors.join('; '));
    const text = renderScript(r.script);
    expect(text).toContain('How this meeting should go: Show the bigger name');
    expect(text).toContain('### Your call');
    expect(text).toContain('if B: say "Big type it is.", then show_segment("next")');
    expect(text).toContain('For the plan: Hero uses a photo');
  });
});

describe('the prepared plan', () => {
  it('is used for the meeting while the project is unchanged, and dropped once it changes', async () => {
    const store = await createProject('prep1', tmp());
    store.upsertMeeting({
      id: 'mtg_a',
      mode: 'live',
      status: 'held',
      agenda: [],
      base_commit: (await head(store.dir))!,
    });
    store.write('site/index.html', '<h1>Bigger</h1>');
    await commit(store.dir, 'Bigger name', { 'InLoop-Run': 'run_b' }, ['site']);
    const script: MeetingScript = { ...base, author: 'model', story: 'A story' };
    store.write(
      PREPARED_FILE,
      JSON.stringify({
        head: await head(store.dir),
        planRevision: store.planRevision(),
        inputs: inputsKey(store),
        preparedAt: new Date().toISOString(),
        runId: 'run_p',
        script,
      }),
    );
    expect(await loadPrepared(store)).toBeDefined();
    const used = await prepareMeeting(store, 'mtg_b');
    expect(used.author).toBe('model');
    expect(used.meetingId).toBe('mtg_b');
    expect((await prepareMeeting(store, 'mtg_b', { fresh: true })).author).toBe('code');

    // A new question isn't in the plan, so the plan is stale.
    store.addQuestion('Do you want a newsletter signup?', 'run_x');
    expect(await loadPrepared(store)).toBeUndefined();
    store.write(
      PREPARED_FILE,
      JSON.stringify({ ...JSON.parse(store.read(PREPARED_FILE)), inputs: inputsKey(store) }),
    );
    expect(await loadPrepared(store)).toBeDefined();

    store.write('site/index.html', '<h1>Even bigger</h1>');
    await commit(store.dir, 'Even bigger', { 'InLoop-Run': 'run_c' }, ['site']);
    expect(await loadPrepared(store)).toBeUndefined();
    expect((await prepareMeeting(store, 'mtg_c')).author).toBe('code');
  });
});
