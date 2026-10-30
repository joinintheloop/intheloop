import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EXPORTS_FILE,
  exportToGoogle,
  GOOGLE_TOOLS,
  latestExports,
  slideRequests,
  slideText,
} from '../src/core/connectors/google.js';
import type { Connectors } from '../src/core/connectors/session.js';
import {
  connectorLabel,
  openConnectors,
  toolName,
  toolResult,
} from '../src/core/connectors/session.js';
import { createProject } from '../src/core/project/scaffold.js';
import { CONNECT_GOOGLE, InLoopService } from '../src/service/service.js';
import { tmp } from './helpers.js';

type Call = { tool: string; args: Record<string, unknown> };

/** A stand-in for the person's connectors: records calls, answers like Google does. */
function fakeConnectors(tools: string[] = Object.values(GOOGLE_TOOLS)) {
  const calls: Call[] = [];
  let n = 0;
  const c: Connectors = {
    async servers() {
      return [{ name: 'claude.ai Google Drive', status: 'connected', tools }];
    },
    async call(tool, args) {
      calls.push({ tool, args });
      if (tool === GOOGLE_TOOLS.createFile) {
        n++;
        return { id: `file${n}`, viewUrl: `https://docs.google.com/document/d/file${n}/edit` };
      }
      if (tool === GOOGLE_TOOLS.readPresentation) {
        // The Slides connector wraps its answer in `content`.
        const notes = String(args.fields).includes('speakerNotes');
        return {
          content: {
            slides: notes
              ? [0, 1].map((i) => ({
                  objectId: `inloop_s${i}_p`,
                  slideProperties: {
                    notesPage: { notesProperties: { speakerNotesObjectId: `notes${i}` } },
                  },
                }))
              : [{ objectId: 'p' }],
          },
        };
      }
      return {};
    },
    close() {},
  };
  return { c, calls };
}

function project(files: Record<string, string>): string {
  const dir = tmp();
  mkdirSync(join(dir, 'site'), { recursive: true });
  for (const [p, s] of Object.entries(files)) writeFileSync(join(dir, 'site', p), s);
  return dir;
}

describe('Google copies through the person’s connectors (ADR-022)', () => {
  it('sends a document as HTML, which Google turns into a Doc', async () => {
    const dir = project({ 'plan.md': '# Launch plan\n\nWe open **March 3**.\n\n- Menu\n' });
    const { c, calls } = fakeConnectors();
    const r = await exportToGoogle(c, dir, 'plan.md', new Date('2026-10-29T12:00:00Z'));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toMatchObject({ title: 'Launch plan', contentMimeType: 'text/html' });
    expect(String(calls[0]?.args.textContent)).toContain('<strong>March 3</strong>');
    expect(r).toMatchObject({ kind: 'doc', fileId: 'file1', title: 'Launch plan' });
    expect(latestExports(dir)['plan.md']?.url).toBe(
      'https://docs.google.com/document/d/file1/edit',
    );
  });

  it('sends a sheet as CSV, exactly as it is', async () => {
    const csv = 'Item,Cost\nFlour,120\n';
    const dir = project({ 'budget.csv': csv });
    const { c, calls } = fakeConnectors();
    await exportToGoogle(c, dir, 'budget.csv');
    expect(calls[0]?.args).toEqual({
      title: 'budget',
      textContent: csv,
      contentMimeType: 'text/csv',
    });
  });

  it('builds a deck slide by slide, drops Google’s empty first slide, and adds speaker notes', async () => {
    const dir = project({
      'pitch.slides.md':
        '# Crumb & Co\n\nA bakery\n\nNote: Open warmly.\n\n---\n\n## Why now\n\n- Fresh **bread**\n- No bakery near\n\nNote: Pause.\n',
    });
    const { c, calls } = fakeConnectors();
    await exportToGoogle(c, dir, 'pitch.slides.md');
    expect(calls.map((x) => x.tool)).toEqual([
      GOOGLE_TOOLS.createFile,
      GOOGLE_TOOLS.readPresentation,
      GOOGLE_TOOLS.updatePresentation,
      GOOGLE_TOOLS.readPresentation,
      GOOGLE_TOOLS.updatePresentation,
    ]);
    const build = calls[2]?.args.requests as Record<string, unknown>[];
    expect(build.at(-1)).toEqual({ deleteObject: { objectId: 'p' } });
    expect(build).toContainEqual({
      insertText: { objectId: 'inloop_s1_b', text: 'Fresh bread\nNo bakery near' },
    });
    expect(calls[4]?.args.requests).toEqual([
      { insertText: { objectId: 'notes0', text: 'Open warmly.' } },
      { insertText: { objectId: 'notes1', text: 'Pause.' } },
    ]);
  });

  it('keeps every copy in the log and reports the latest', async () => {
    const dir = project({ 'plan.md': '# Plan\n' });
    const { c } = fakeConnectors();
    await exportToGoogle(c, dir, 'plan.md');
    await exportToGoogle(c, dir, 'plan.md');
    expect(JSON.parse(readFileSync(join(dir, EXPORTS_FILE), 'utf8'))).toHaveLength(2);
    expect(latestExports(dir)['plan.md']?.fileId).toBe('file2');
  });

  it('turns slide Markdown into plain text with bullet ranges', () => {
    const s = slideText(
      '## Why\n\nIntro line\n- one [link](http://x)\n- `two`\n\n| a | b |\n|---|---|\n| 1 | 2 |',
    );
    expect(s.title).toBe('Why');
    expect(s.body).toBe('Intro line\none link\ntwo\na   b\n1   2');
    expect(s.bullets.map(([a, b]) => s.body.slice(a, b))).toEqual(['one link\n', 'two\n']);
    expect(slideRequests([{ title: '', body: '', bullets: [], notes: '' }])).toHaveLength(1);
  });

  it('keeps literal text: code spans, intraword underscores, and what Google would strip', () => {
    const s = slideText(
      '## Data\n\n- `a * b * c`\n- customer_id_hash\n- **bold** and [link](http://x)',
    );
    expect(s.body).toBe('a * b * c\ncustomer_id_hash\nbold and link');
    // Google drops private-use characters on insert; ranges must count only what it keeps.
    const p = slideText(`## T\n\n${'\ue000'.repeat(10)}\n- a\nabcdefghijklmno`);
    expect(p.body).toBe('\na\nabcdefghijklmno');
    expect(p.bullets.map(([a, b]) => p.body.slice(a, b))).toEqual(['a\n']);
  });

  it('gives up on a stalled connector call instead of hanging', async () => {
    const stalled = () =>
      ({
        request: () => new Promise(() => {}),
        mcpServerStatus: async () => [],
        close() {},
        async *[Symbol.asyncIterator]() {},
      }) as never;
    const c = openConnectors({ query: stalled, callMs: 50, env: { PATH: '/nonexistent' } });
    await expect(c.call('mcp__x__y', {})).rejects.toThrow(/didn't answer in time/);
    c.close();
  });

  it('reads connector results, and names tools the way Claude Code does', () => {
    expect(toolResult({ structuredContent: { id: 'x' } })).toEqual({ id: 'x' });
    expect(toolResult({ content: [{ type: 'text', text: '{"a":1}' }] })).toEqual({ a: 1 });
    expect(() =>
      toolResult({ isError: true, content: [{ type: 'text', text: 'no access' }] }),
    ).toThrow('no access');
    expect(toolName('claude.ai Google Drive', 'create_file')).toBe(GOOGLE_TOOLS.createFile);
    expect(connectorLabel('claude.ai Google Drive')).toBe('Google Drive');
  });
});

describe('the service’s Google copy', () => {
  const saved = process.env.INLOOP_HOME;
  afterEach(() => {
    if (saved === undefined) delete process.env.INLOOP_HOME;
    else process.env.INLOOP_HOME = saved;
  });

  async function setup(tools?: string[]) {
    process.env.INLOOP_HOME = tmp();
    const store = await createProject('bakery');
    writeFileSync(join(store.dir, 'site', 'plan.md'), '# Plan\n');
    writeFileSync(join(store.dir, 'secret.md'), '# not on the shelf\n');
    const fake = fakeConnectors(tools);
    const service = new InLoopService({
      emit: () => {},
      allowPromote: false,
      connectors: () => fake.c,
    });
    return { service, fake };
  }

  it('copies work on the shelf and nothing else', async () => {
    const { service, fake } = await setup();
    const r = (await service.call('work:export', ['bakery', 'plan.md'])) as { app: string };
    expect(r.app).toBe('Google Docs');
    await expect(service.call('work:export', ['bakery', '../secret.md'])).rejects.toThrow(
      /Only documents/,
    );
    await expect(service.call('work:export', ['bakery', 'index.html'])).rejects.toThrow(
      /Only documents/,
    );
    expect(fake.calls).toHaveLength(1);
    expect(Object.keys((await service.call('work:exports', ['bakery'])) as object)).toEqual([
      'plan.md',
    ]);
  });

  it('says how to connect Google when the connector isn’t there, and calls nothing', async () => {
    const { service, fake } = await setup([]);
    await expect(service.call('work:export', ['bakery', 'plan.md'])).rejects.toThrow(
      CONNECT_GOOGLE,
    );
    expect(fake.calls).toHaveLength(0);
  });
});
