import { describe, expect, it } from 'vitest';
import {
  cleanLogin,
  joinFrom,
  PAUSED_LINE,
  sharedShow,
  sharedSideLine,
  sharedState,
  sharingEntries,
  withLine,
  workPaths,
} from '../src/app/renderer/src/sharing-logic.js';
import type { SharedLoopView, SharedPerson } from '../src/app/shared/ipc.js';

const person = (name: string, you = false): SharedPerson => ({
  id: name.toLowerCase(),
  name,
  appearance: { style: 'initial', color: 'rose' },
  github: name.toLowerCase(),
  ...(you && { you }),
});
const jack = person('Jack', true);
const sam = person('Sam');

const view = (extra: Partial<SharedLoopView> = {}): SharedLoopView => ({
  repo: 'jack/crumb',
  owner: true,
  members: [jack, sam],
  sync: { state: 'ok' },
  ...extra,
});

describe('shared loops are a beta, off by default', () => {
  it('offers no way in (Share, Join, sign-in) while the beta is off', () => {
    expect(sharingEntries(false, true)).toEqual({ share: false, join: false });
    expect(sharingEntries(true, false)).toEqual({ share: false, join: false });
    expect(sharingEntries(true, true)).toEqual({ share: true, join: true });
  });

  it('shows a loop that was shared only as one quiet line while it is off', () => {
    const shared = view({
      building: { person: sam, mac: 'Sam’s MacBook Air', since: '', quiet: true },
      elsewhere: {
        id: 'abc',
        person: sam,
        mac: 'Sam’s MacBook Air',
        finished: true,
        headline: 'Sam’s Mac finished the work from Tuesday’s meeting',
        summary: '3 pages changed',
        built: [],
        decisions: [],
        work: [],
        counts: { pages: 3, work: 3, decisions: 0, feedback: 0, plan: false },
        at: '',
      },
    });
    const off = sharedShow({ shared }, false);
    expect(off).toEqual({ kind: 'paused', line: PAUSED_LINE });
    // No card, no catch-up, no takeover: the paused shape carries none of them.
    expect(off).not.toHaveProperty('elsewhere');
    expect(off).not.toHaveProperty('takeover');
  });

  it('treats a sync the service paused the same way, even with the beta on', () => {
    expect(sharedShow({ shared: view({ sync: { state: 'paused' } }) }, true).kind).toBe('paused');
  });

  it('shows nothing for a loop that was never shared', () => {
    expect(sharedShow({}, true)).toEqual({ kind: 'none' });
    expect(sharedSideLine({}, true)).toBeUndefined();
  });
});

describe('what a shared loop says', () => {
  it('names the people it is shared with, leaving out the person at this Mac', () => {
    expect(withLine(view())).toBe('Shared with Sam');
    expect(withLine(view({ members: [jack, sam, person('Ana')] }))).toBe('Shared with Sam and Ana');
    expect(withLine(view({ members: [jack, sam, person('Ana'), person('Bo')] }))).toBe(
      'Shared with Sam and 2 others',
    );
    expect(withLine(view({ members: [jack], invited: ['sam'] }))).toBe('Invited @sam');
  });

  it('says what the other Mac is doing, most pressing first', () => {
    const building = { person: sam, mac: 'Sam’s MacBook Air', since: '' };
    expect(sharedState(view({ meeting: { person: sam, since: '' } }))?.text).toBe(
      'Sam is in a meeting on this loop now',
    );
    expect(sharedState(view({ building }))?.text).toBe('Sam’s Mac is building');
    expect(sharedState(view({ building, queued: true }))?.text).toBe(
      'Your meeting’s work starts when Sam’s Mac is done',
    );
    expect(sharedState(view({ building: { ...building, quiet: true } }))?.tone).toBe('warn');
    expect(sharedState(view())).toBeUndefined();
    expect(sharedState(view({ sync: { state: 'offline' } }))?.tone).toBe('quiet');
  });

  it('asks about a takeover only when the building Mac went quiet', () => {
    const building = { person: sam, mac: 'Sam’s MacBook Air', since: '' };
    const live = sharedShow({ shared: view({ building }) }, true);
    expect(live.kind === 'live' && live.takeover).toBeFalsy();
    const quiet = sharedShow({ shared: view({ building: { ...building, quiet: true } }) }, true);
    expect(quiet.kind === 'live' && quiet.takeover?.person.name).toBe('Sam');
  });
});

describe('typing and pasting', () => {
  it('takes a GitHub username with or without @, and refuses what GitHub would', () => {
    expect(cleanLogin(' @sam-lee ')).toBe('sam-lee');
    expect(cleanLogin('sam lee')).toBeNull();
    expect(cleanLogin('-sam')).toBeNull();
    expect(cleanLogin('sam--lee')).toBeNull();
  });

  it('reads a pasted invite as a repo or a link', () => {
    expect(joinFrom('sam/crumb')).toEqual({ repo: 'sam/crumb' });
    expect(joinFrom('sam/crumb.git')).toEqual({ repo: 'sam/crumb' });
    expect(joinFrom('https://github.com/sam/crumb')).toEqual({
      link: 'https://github.com/sam/crumb',
    });
    expect(joinFrom('hello there')).toBeNull();
    expect(joinFrom('')).toBeNull();
  });

  it('names new work the way the Work view does', () => {
    expect(workPaths(['site/index.html', 'party.slides.md'])).toEqual([
      'index.html',
      'party.slides.md',
    ]);
  });
});
