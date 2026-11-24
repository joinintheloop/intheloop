import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { heroFor, statusLine } from '../src/app/renderer/src/home-logic.js';
import type { ProjectSummary } from '../src/app/shared/ipc.js';
import { createProject } from '../src/core/project/scaffold.js';
import { limitResetAt, planUsageFromEvent } from '../src/core/usage.js';
import { BuildLedger } from '../src/service/build-ledger.js';
import { InLoopService, stoppedText } from '../src/service/service.js';
import { tmp } from './helpers.js';

/** B6: a build the plan's usage limit stopped says when it goes on, and tries again then. */
const NOW = Date.parse('2026-11-23T20:00:00Z');
const at = (h: number) => (NOW + h * 3_600_000) / 1000;

describe('when the limit lifts', () => {
  it("is the used-up window's reset, the later one when both are", () => {
    const u = { at: '', fiveHour: { utilization: 1, resetsAt: at(2) }, week: { utilization: 0.4 } };
    expect(limitResetAt(u, NOW)).toBe(NOW + 2 * 3_600_000);
    const both = {
      at: '',
      fiveHour: { utilization: 1, resetsAt: at(2) },
      week: { utilization: 0.99, resetsAt: at(50) },
    };
    expect(limitResetAt(both, NOW)).toBe(NOW + 50 * 3_600_000);
  });

  it('is the fullest window when the plan refused with neither reported full', () => {
    const u = {
      at: '',
      status: 'rejected',
      fiveHour: { utilization: 0.7, resetsAt: at(1) },
      week: { utilization: 0.9, resetsAt: at(30) },
    };
    expect(limitResetAt(u, NOW)).toBe(NOW + 30 * 3_600_000);
  });

  it("waits for the limit the plan said refused, a model's own weekly one too", () => {
    const u = planUsageFromEvent({
      status: 'rejected',
      rateLimitType: 'seven_day_opus',
      resetsAt: at(30),
    });
    expect(u?.refused).toEqual({ type: 'seven_day_opus', resetsAt: at(30) });
    expect(limitResetAt(u, NOW)).toBe(NOW + 30 * 3_600_000);
    // An allowed report with no utilization is still nothing to keep.
    expect(planUsageFromEvent({ status: 'allowed', resetsAt: at(1) })).toBeUndefined();
  });

  it('is unknown with no report, nothing used up, a reset gone by, or one over a week off', () => {
    expect(limitResetAt(undefined, NOW)).toBeUndefined();
    expect(
      limitResetAt({ at: '', fiveHour: { utilization: 0.5, resetsAt: at(2) } }, NOW),
    ).toBeUndefined();
    expect(
      limitResetAt({ at: '', fiveHour: { utilization: 1, resetsAt: at(-1) } }, NOW),
    ).toBeUndefined();
    expect(
      limitResetAt({ at: '', week: { utilization: 1, resetsAt: at(24 * 9) } }, NOW),
    ).toBeUndefined();
  });

  it('is said in the build line, and only for a limit', () => {
    const soon = Date.now() + 2 * 3_600_000;
    expect(stoppedText('rate_limit: usage limit reached', 3, soon)).toMatch(
      /^Claude reached its usage limit and stopped after 3 changes\. It tries again (today|tomorrow) at .+, when the limit resets\.$/,
    );
    expect(stoppedText('rate_limit: usage limit reached', 3)).toMatch(/Try again in a little/);
  });
});

describe('the ledger', () => {
  it('keeps when to try again across a restart, and forgets it once a build starts', () => {
    const home = tmp('inloop-limit-ledger-');
    const a = new BuildLedger(home);
    a.set('crumb', 'failed', 'Claude reached its usage limit…', NOW + 3_600_000);
    a.set('garden', 'failed', 'The build stopped after 2 changes.');
    const b = new BuildLedger(home);
    expect(b.retries()).toEqual([{ project: 'crumb', at: NOW + 3_600_000 }]);
    expect(b.last('crumb')?.retryAt).toBe(new Date(NOW + 3_600_000).toISOString());
    b.set('crumb', 'building');
    expect(b.retries()).toEqual([]);
  });
});

describe('Home', () => {
  const base = {
    name: 'crumb',
    title: 'Crumb',
    goal: '',
    status: 'waiting',
    changes: 0,
    openTasks: 3,
    openQuestions: 0,
  } as unknown as ProjectSummary;

  it('says it is waiting for the limit, with the time, and offers no Try again that would fail', () => {
    const text =
      'Claude reached its usage limit and stopped after 0 changes. It tries again today at 3:00 PM, when the limit resets.';
    const p = {
      ...base,
      lastBuild: {
        status: 'failed',
        text,
        retryAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
    } as ProjectSummary;
    const hero = heroFor(p);
    expect(hero.chip.text).toBe('Waiting for the limit');
    expect(hero.story).toBe(text);
    expect(hero.retry).toBeFalsy();
    expect(statusLine(p).text).toBe('Waiting for the usage limit');
  });

  it('offers Try again once that time is well past', () => {
    const p = {
      ...base,
      lastBuild: {
        status: 'failed',
        text: 'Claude reached its usage limit…',
        retryAt: new Date(Date.now() - 3_600_000).toISOString(),
      },
    } as ProjectSummary;
    expect(heroFor(p).chip.text).toBe('Build stopped');
    expect(heroFor(p).retry).toBe(true);
  });
});

describe('the service', () => {
  const saved = process.env.INLOOP_HOME;
  let home: string;
  let svc: InLoopService;
  beforeAll(async () => {
    home = tmp('inloop-limit-svc-');
    process.env.INLOOP_HOME = home;
    await createProject('crumb', home, { title: 'Crumb' });
    svc = new InLoopService({ emit: () => {}, allowPromote: false, noSpeech: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  afterAll(() => {
    svc.shutdown();
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  const spyBuild = () =>
    vi
      .spyOn(svc as unknown as { buildInBackground: () => void }, 'buildInBackground')
      .mockImplementation(() => {});

  it('tries again a minute after the reset, after a restart too', async () => {
    vi.useFakeTimers();
    const resetAt = Date.now() + 10 * 60_000;
    new BuildLedger(home).set('crumb', 'failed', 'Claude reached its usage limit…', resetAt);
    const build = spyBuild();
    expect(svc.scheduleLimitRetries()).toEqual(['crumb']);
    vi.advanceTimersByTime(10 * 60_000 + 59_000);
    expect(build).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    // The half-done change is dropped first (git), then the build starts.
    vi.useRealTimers();
    await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(build).toHaveBeenCalledWith('crumb', expect.anything(), expect.anything());
  });

  it("doesn't, when the build was started some other way first", () => {
    vi.useFakeTimers();
    const resetAt = Date.now() + 60_000;
    new BuildLedger(home).set('crumb', 'failed', 'Claude reached its usage limit…', resetAt);
    const build = spyBuild();
    svc.scheduleLimitRetries();
    // Try again, or a meeting's build, rewrote the ledger in the meantime.
    new BuildLedger(home).set('crumb', 'done');
    (svc as unknown as { ledger: undefined }).ledger = undefined;
    vi.advanceTimersByTime(5 * 60_000);
    expect(build).not.toHaveBeenCalled();
  });
});
