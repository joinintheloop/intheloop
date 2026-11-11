import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type HostContext, hostTools, type MeetingState } from '../src/core/meeting/host-tools.js';
import { createProject } from '../src/core/project/scaffold.js';
import type { TextToSpeech } from '../src/core/voice/providers.js';
import {
  applySayAs,
  checkSayAs,
  readSayAs,
  removeSayAs,
  SAY_AS_FILE,
  SaidRight,
  sayAsReader,
  setSayAs,
} from '../src/core/voice/say-as.js';
import { InLoopService } from '../src/service/service.js';
import { testTrace, tmp } from './helpers.js';

const e = (word: string, like: string) => ({ word, like, at: '2026-11-10T00:00:00.000Z' });

describe('how Claude says a corrected word (ADR-111)', () => {
  it('swaps whole words only, whatever the capitals, and keeps the possessive', () => {
    const list = [e('Julianne', 'Julian'), e('Kroger', 'KROH-ger')];
    expect(applySayAs('Julianne and JULIANNE went to Kroger.', list)).toBe(
      'Julian and Julian went to KROH-ger.',
    );
    expect(applySayAs("It's Julianne's list, from Kroger’s site.", list)).toBe(
      "It's Julian's list, from KROH-ger’s site.",
    );
    // Not inside another word.
    expect(applySayAs('Juliannes and Krogering', list)).toBe('Juliannes and Krogering');
    expect(applySayAs('Nothing to change.', list)).toBe('Nothing to change.');
    expect(applySayAs('Kroger', [])).toBe('Kroger');
  });

  it('a longer phrase wins over a word inside it, and odd characters are taken literally', () => {
    const list = [
      e('Harvard', 'HAR-vud'),
      e('Harvard Market', 'Harvard Mar-KAY'),
      e('C++', 'see plus plus'),
    ];
    expect(applySayAs('QFC Harvard Market, near Harvard.', list)).toBe(
      'QFC Harvard Mar-KAY, near HAR-vud.',
    );
    expect(checkSayAs('C++', 'see plus plus').ok).toBe(false);
    expect(applySayAs('a.b', [e('a.b', 'ay bee')])).toBe('ay bee');
    expect(applySayAs('axb', [e('a.b', 'ay bee')])).toBe('axb');
  });

  it('keeps one correction per word, replaces it, and removes it', () => {
    const home = tmp();
    expect(readSayAs(home)).toEqual([]);
    expect(setSayAs(home, 'Julianne', 'Julie-Ann').ok).toBe(true);
    expect(setSayAs(home, 'julianne', 'Julian').ok).toBe(true);
    expect(setSayAs(home, 'Kroger', 'KROH-ger').ok).toBe(true);
    expect(readSayAs(home).map((x) => [x.word, x.like])).toEqual([
      ['julianne', 'Julian'],
      ['Kroger', 'KROH-ger'],
    ]);
    expect(removeSayAs(home, 'KROGER')).toBe(true);
    expect(removeSayAs(home, 'Kroger')).toBe(false);
    expect(readSayAs(home)).toHaveLength(1);
  });

  it('refuses what isn’t a word and a sound, in plain words, and survives a damaged file', () => {
    const home = tmp();
    for (const [w, l] of [
      ['', 'Julian'],
      ['Julianne', ''],
      ['Julianne', '<break time="5s"/>'],
      ['Julianne', 'J00lian 4 ever'],
      ['<b>', 'bee'],
    ] as const) {
      const v = setSayAs(home, w, l);
      expect(v.ok, `${w} / ${l}`).toBe(false);
    }
    expect(readSayAs(home)).toEqual([]);
    writeFileSync(join(home, SAY_AS_FILE), '{not json');
    expect(readSayAs(home)).toEqual([]);
    writeFileSync(
      join(home, SAY_AS_FILE),
      JSON.stringify([
        { word: 'Kroger', like: 'KROH-ger' },
        { word: 5 },
        null,
        { word: 'x', like: '<y>' },
      ]),
    );
    expect(readSayAs(home).map((x) => x.word)).toEqual(['Kroger']);
  });

  it('changes what the voice is handed and nothing else, and picks up a new correction at once', async () => {
    const home = tmp();
    const said: string[] = [];
    const prepared: string[] = [];
    const inner: TextToSpeech = {
      speak: async (t) => {
        said.push(t);
      },
      prepare: (t) => {
        prepared.push(t);
      },
    };
    const voice = new SaidRight(inner, sayAsReader(home));
    const line = 'Julianne likes Kroger.';
    await voice.speak(line);
    setSayAs(home, 'Julianne', 'Julian');
    await voice.speak(line);
    voice.prepare(line);
    expect(said).toEqual(['Julianne likes Kroger.', 'Julian likes Kroger.']);
    expect(prepared).toEqual(['Julian likes Kroger.']);
    // The caller's own text (the transcript, the captions) was never touched.
    expect(line).toBe('Julianne likes Kroger.');
  });

  it('the host saves one when the person says "it’s pronounced…", for every loop', async () => {
    const home = tmp();
    const trace = testTrace('host', home);
    const store = (await createProject('groceries', home)).withTrace(trace);
    const tools = hostTools({
      store,
      trace,
      meetingId: 'mtg_x',
      state: {} as MeetingState,
    } as HostContext);
    const tool = tools.find((t) => t.name === 'say_it_like')!;
    const call = async (args: Record<string, unknown>) => {
      const r = (await tool.handler({ reason: 'test', ...args } as never, {} as never)) as {
        content: { text: string }[];
        isError?: boolean;
      };
      return { text: r.content[0]!.text, error: Boolean(r.isError) };
    };
    const yes = await call({ word: 'Julianne', like: 'Julian' });
    expect(yes.error).toBe(false);
    expect(yes.text).toContain('stays written "Julianne"');
    expect(readSayAs(home).map((x) => [x.word, x.like])).toEqual([['Julianne', 'Julian']]);
    // The file is in the account's folder, not the loop's.
    expect(JSON.parse(readFileSync(join(home, SAY_AS_FILE), 'utf8'))).toHaveLength(1);
    const no = await call({ word: 'Julianne', like: '<loud>' });
    expect(no.error).toBe(true);
  });

  it('Hear it says the draft as typed, or the saved one, never both', async () => {
    const saved = process.env.INLOOP_HOME;
    const home = tmp();
    process.env.INLOOP_HOME = home;
    // The Mac voice, so the test's own fake speaks and no model is loaded or played.
    writeFileSync(join(home, 'config.json'), JSON.stringify({ voice: { claude: 'mac' } }));
    try {
      const said: string[] = [];
      const service = new InLoopService({
        emit: () => {},
        allowPromote: false,
        tts: () => ({
          speak: async (t: string) => {
            said.push(t);
          },
        }),
      });
      await service.call('says:set', ['Julianne', 'Julian']);
      await service.call('says:set', ['A&W', 'Ay and Double You']);
      expect(((await service.call('says:list', [])) as unknown[]).length).toBe(2);
      // A saved word with a mark in it, by its word alone.
      await service.call('says:hear', ['A&W', null]);
      // A draft that contains the word: the saved correction isn't applied on top.
      await service.call('says:hear', ['Julianne', 'Julianne Ann']);
      await service.call('says:hear', ['julianne', null]);
      expect(said).toEqual(['Ay and Double You.', 'Julianne Ann.', 'Julian.']);
      await expect(service.call('says:hear', ['Nobody', null])).rejects.toThrow(/how it sounds/);
      await expect(service.call('says:set', ['Julianne', '<x>'])).rejects.toThrow(/plain letters/);
      expect(((await service.call('says:remove', ['A&W'])) as unknown[]).length).toBe(1);
    } finally {
      if (saved === undefined) delete process.env.INLOOP_HOME;
      else process.env.INLOOP_HOME = saved;
    }
  });
});
