import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface, type Interface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { stageShots } from '../core/meeting/changes.js';
import type { Captured, Channel, UserTurn } from '../core/meeting/channels.js';
import { explainerText } from '../core/meeting/explainer.js';
import type { DecisionOptionT, StageItem } from '../core/meeting/stage.js';
import { CHARTER_FIELDS, CHARTER_PARTS } from '../core/project/charter.js';
import { roleSummary } from '../core/project/roles.js';
import { ProjectStore } from '../core/project/store.js';
import { color } from './render.js';

/**
 * A meeting in the terminal. Type to talk. `/point <selector> | <what you want>` ties feedback to an
 * element (the CLI stand-in for clicking the stage in M3), and `/bye` leaves. With `voice`, host
 * replies are also spoken through macOS `say`.
 *
 * Input is buffered line by line, so the same code works interactively and with piped input
 * (handy for scripted demos and smoke tests).
 */
export class TerminalChannel implements Channel {
  readonly kind = 'terminal' as const;
  readonly mode = 'live' as const;
  private rl: Interface;
  private lines: string[] = [];
  // FIFO: if two reads overlap (a choice prompt during a turn), each gets its own line.
  private waiting: ((line: string | null) => void)[] = [];
  private closed = false;
  private turn = 0;
  private opened = new Set<string>();

  constructor(
    private projectDir: string,
    private opts: { voice?: boolean; openBrowser?: boolean } = {},
  ) {
    this.rl = createInterface({ input: process.stdin, terminal: process.stdin.isTTY });
    this.rl.on('line', (line) => {
      const w = this.waiting.shift();
      if (w) w(line);
      else this.lines.push(line);
    });
    this.rl.on('close', () => {
      this.closed = true;
      for (const w of this.waiting.splice(0)) w(null);
    });
  }

  private readLine(prompt: string): Promise<string | null> {
    process.stdout.write(prompt);
    const next = this.lines.shift();
    if (next !== undefined) {
      if (!process.stdin.isTTY) process.stdout.write(`${next}\n`);
      return Promise.resolve(next);
    }
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.waiting.push((line) => {
        if (line !== null && !process.stdin.isTTY) process.stdout.write(`${line}\n`);
        resolve(line);
      });
    });
  }

  async nextTurn(): Promise<UserTurn | null> {
    while (true) {
      const raw = await this.readLine(color.bold('\nyou › '));
      if (raw === null) return null;
      const line = raw.trim();
      if (!line) continue;
      if (/^\/(bye|quit|exit)$/.test(line)) return null;
      // `/rate 2 the host talked too much`: a quick harness rating mid-meeting, kept for the
      // end-of-meeting rating (the CLI stand-in for the rating hotkey).
      const rate = line.match(/^\/rate\s+([1-5])\s*(.*)$/);
      if (rate) {
        this.pendingRating = { score: Number(rate[1]), note: rate[2] ?? '' };
        console.log(color.dim(`   rating noted: ${rate[1]}/5`));
        continue;
      }
      const lineId = `L${++this.turn}`;
      // `/point .hero h1 | make it bigger`: selectors can contain spaces, so `|` separates them.
      const point =
        line.match(/^\/point\s+(.+?)\s*\|\s*(.+)$/) ?? line.match(/^\/point\s+(\S+)\s+(.+)$/);
      if (point) return { text: point[2]!, lineId, target: point[1]!.trim() };
      return { text: line, lineId };
    }
  }

  async say(text: string): Promise<void> {
    console.log(`\n${color.green('host ›')} ${text}`);
    if (this.opts.voice) {
      await new Promise<void>((resolve) => {
        // Strip markdown so `say` doesn't read asterisks aloud.
        const p = spawn('say', [text.replace(/[*_`#>]/g, '')], { stdio: 'ignore' });
        p.on('close', () => resolve());
        p.on('error', () => resolve());
      });
    }
  }

  async show(item: StageItem): Promise<void> {
    const tag = color.dim('[stage]');
    switch (item.kind) {
      case 'agenda':
        console.log(
          `${tag} ${color.bold('Agenda')}\n${item.items.map((a, i) => `   ${i + 1}. ${a}`).join('\n')}`,
        );
        break;
      case 'site': {
        const page = item.page ?? 'index.html';
        const where = item.selector ? ` → ${item.selector}` : '';
        console.log(`${tag} site/${page}${where}${item.caption ? `: ${item.caption}` : ''}`);
        this.openPage(page);
        break;
      }
      case 'before_after': {
        console.log(
          `${tag} ${color.bold('Before and after')}${item.caption ? `: ${item.caption}` : ''}`,
        );
        const shots = await stageShots(this.projectDir, item).catch(
          () => ({}) as Record<string, string>,
        );
        for (const [k, path] of Object.entries(shots)) console.log(`   ${k}: ${path}`);
        if (!Object.keys(shots).length) this.openPage(item.page ?? 'index.html');
        break;
      }
      case 'changes':
        console.log(`${tag} ${color.bold(`Since last time: ${item.items.length} change(s)`)}`);
        for (const c of item.items) console.log(`   • ${c.title} ${color.dim(c.sha.slice(0, 7))}`);
        break;
      case 'slide':
        console.log(
          `${tag} ${color.bold(item.title)}\n${item.bullets.map((b) => `   • ${b}`).join('\n')}`,
        );
        break;
      case 'decision':
        console.log(`${tag} ${color.bold(item.question)}`);
        for (const o of item.options) {
          console.log(
            `   ${color.bold(o.id)}  ${o.label}${o.detail ? color.dim(`, ${o.detail}`) : ''}`,
          );
        }
        break;
      case 'question':
        console.log(`${tag} ${color.yellow('?')} ${item.text}`);
        break;
      case 'text':
        console.log(
          `${tag} ${item.title ? color.bold(item.title) : ''}${item.body ? `\n   ${item.body}` : ''}`,
        );
        break;
      case 'charter': {
        // The charter as it stands, from the project (ADR-055).
        const store = new ProjectStore(this.projectDir);
        const c = store.charter();
        const r = store.role();
        console.log(`${tag} ${color.bold('Loop charter')}`);
        console.log(`   How Claude works with you: ${roleSummary(r)}`);
        for (const f of CHARTER_FIELDS) {
          const mark = item.focus === f ? color.bold('›') : ' ';
          console.log(
            `  ${mark} ${CHARTER_PARTS[f].heading}: ${c[f] ? c[f]!.replace(/\s*\n\s*/g, ' / ') : color.dim('…')}`,
          );
        }
        break;
      }
      case 'explainer': {
        const [head, ...rest] = explainerText().split('\n');
        console.log(`${tag} ${color.bold(head ?? '')}\n${rest.map((l) => `   ${l}`).join('\n')}`);
        break;
      }
      case 'screen':
        console.log(`${tag} [Your screen]`);
        break;
    }
  }

  private openPage(page: string): void {
    const file = join(this.projectDir, 'site', page);
    if (this.opts.openBrowser === false || this.opened.has(page) || !existsSync(file)) return;
    this.opened.add(page);
    spawn('open', [pathToFileURL(file).href], { stdio: 'ignore', detached: true }).unref();
  }

  async choose(_q: string, options: DecisionOptionT[]): Promise<Captured<{ optionId: string }>> {
    const ids = options.map((o) => o.id);
    const raw = await this.readLine(color.bold(`choose ${ids.join('/')} or just answer › `));
    if (raw === null || !raw.trim()) return { ok: false, error: 'the person did not choose' };
    const answer = raw.trim();
    const pick = options.find(
      (o) =>
        o.id.toLowerCase() === answer.toLowerCase() ||
        o.label.toLowerCase() === answer.toLowerCase(),
    );
    if (pick) {
      console.log(color.green(`   ✔ Decided: ${pick.id}, ${pick.label}`));
      return { ok: true, via: 'terminal', optionId: pick.id };
    }
    // People answer in their own words ("neither, let's wait"). Hand that back rather than
    // forcing a pick; nothing gets recorded as a decision.
    this.turn++;
    return {
      ok: false,
      error: `no option picked; the person said instead: "${answer}"`,
      said: answer,
    };
  }

  async confirm(summary: string): Promise<Captured<{ confirmed: boolean }>> {
    console.log(`\n${color.bold('Please confirm')}\n${summary}`);
    const raw = await this.readLine(color.bold('OK? [y/n] › '));
    if (raw === null) return { ok: false, error: 'the person left' };
    const confirmed = /^y(es)?$/i.test(raw.trim());
    console.log(confirmed ? color.green('   ✔ Confirmed') : color.yellow('   ✗ Not confirmed'));
    return { ok: true, via: 'terminal', confirmed };
  }

  private pendingRating: { score: number; note: string } | undefined;

  async rate(): Promise<{ score: number; note: string } | null> {
    if (this.pendingRating) return this.pendingRating;
    const raw = await this.readLine(
      color.dim('\nHow useful was this meeting, 1–5? (enter to skip) › '),
    );
    const score = Number(raw?.trim());
    if (!raw?.trim() || !(score >= 1 && score <= 5)) return null;
    const note = (await this.readLine(color.dim('What should change? › '))) ?? '';
    return { score, note: note.trim() };
  }

  note(text: string): void {
    console.log(color.dim(`   · ${text}`));
  }

  close(): void {
    this.rl.close();
  }
}
