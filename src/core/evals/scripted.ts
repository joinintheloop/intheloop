import type { Captured, Channel, UserTurn } from '../meeting/channels.js';
import type { DecisionOptionT } from '../meeting/stage.js';

/**
 * A scripted person for live-meeting evals. Like a real person, they wait for live edits to land
 * before speaking again, answer choices and confirmations from their own lists, and leave when
 * their lines run out. Anything they weren't scripted to say, they don't say: a host that books a
 * meeting nobody agreed to gets caught.
 */
export class ScriptedPerson implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  readonly said: string[] = [];
  private pending = 0;
  private waiters: (() => void)[] = [];
  private n = 0;

  constructor(
    private turns: string[],
    private choices: string[] = [],
    private confirmations: boolean[] = [],
  ) {}

  async nextTurn(): Promise<UserTurn | null> {
    while (this.pending > 0) await new Promise<void>((r) => this.waiters.push(r));
    const raw = this.turns.shift();
    if (raw === undefined) return null;
    const lineId = `L${++this.n}`;
    const p = raw.match(/^\/point\s+(.+?)\s*\|\s*(.+)$/);
    return p ? { text: p[2]!, lineId, target: p[1]! } : { text: raw, lineId };
  }

  async say(text: string): Promise<void> {
    this.said.push(text);
  }

  async show(): Promise<void> {}

  async choose(_q: string, options: DecisionOptionT[]): Promise<Captured<{ optionId: string }>> {
    const c = this.choices.shift();
    const o = options.find((x) => x.id.toLowerCase() === c?.toLowerCase());
    return o
      ? { ok: true, via: 'terminal', optionId: o.id }
      : { ok: false, error: c ? `the person said instead: "${c}"` : 'the person did not choose' };
  }

  async confirm(): Promise<Captured<{ confirmed: boolean }>> {
    const c = this.confirmations.shift();
    return c === undefined
      ? { ok: false, error: 'the person gave no answer' }
      : { ok: true, via: 'terminal', confirmed: c };
  }

  async rate(): Promise<null> {
    return null;
  }

  note(t: string): void {
    if (t.startsWith('Builder started')) this.pending++;
    if (t.startsWith('[builder]')) {
      this.pending--;
      for (const w of this.waiters.splice(0)) w();
    }
  }
}
