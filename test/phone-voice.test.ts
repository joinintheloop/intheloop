import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { NamesIpa } from '../src/core/voice/names-ipa.js';
import { type SayAs, setSayAs } from '../src/core/voice/say-as.js';
import { PhoneBridge } from '../src/phone/bridge.js';
import { CAPABILITIES, PhoneHub, type PhoneService } from '../src/phone/hub.js';
import { CommandLedger } from '../src/phone/ledger.js';
import { addPhone } from '../src/phone/pairing.js';
import { envelope } from '../src/phone/protocol.js';
import {
  MAX_SPEECH_TEXT,
  PhoneVoice,
  phoneSentences,
  speechKey,
  voiceLabFile,
} from '../src/phone/voice.js';
import { tmp } from './helpers.js';

/** A voice whose "model" makes a few samples per character, and remembers what it was asked. */
function fakeVoice(
  opts: {
    voice?: 'af_heart' | undefined;
    loaded?: boolean;
    fail?: boolean;
    warms?: boolean;
    sayAs?: () => SayAs[];
  } = {},
) {
  const asked: string[] = [];
  const voices: string[] = [];
  const cancelled: string[] = [];
  let loaded = opts.loaded !== false;
  const voice = new PhoneVoice({
    voice: () => ('voice' in opts ? opts.voice : 'af_heart'),
    warm: async () => {
      if (opts.warms) loaded = true;
    },
    ...(opts.sayAs && { sayAs: opts.sayAs }),
    make: (text, v) => {
      if (!loaded) return undefined;
      asked.push(text);
      voices.push(v);
      return {
        promise: Promise.resolve(
          opts.fail
            ? undefined
            : { audio: new Float32Array(text.length * 10).fill(0.25), sampling_rate: 24000 },
        ),
        cancel: () => void cancelled.push(text),
      };
    },
  });
  return { voice, asked, voices, cancelled };
}

function service(channel: 'phone' | 'mac' | undefined): PhoneService {
  return {
    call: async () => null,
    inMeeting: channel !== undefined,
    liveMeeting: () =>
      channel ? { project: 'crumb', startedAt: new Date().toISOString(), channel } : undefined,
    summary: async () => {
      throw new Error('not here');
    },
  };
}

describe("Claude's voice for a meeting on the phone (ADR-070)", () => {
  it('makes each sentence of a reply once, and hands the phone a WAV', async () => {
    const { voice, asked } = fakeVoice();
    voice.prepare('The header is bigger now. Does it **feel** right?');
    expect(asked).toEqual(['The header is bigger now.', 'Does it feel right?']);
    const wav = await voice.sentence('Does it feel   right?');
    expect(wav?.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav?.readUInt32LE(24)).toBe(24000);
    // Asked again (the phone fetching what was prepared): not made twice.
    expect(asked).toHaveLength(2);
  });

  it('says a corrected word the corrected way, and a new correction is never played stale (ADR-111)', async () => {
    let list: SayAs[] = [];
    const { voice, asked } = fakeVoice({ sayAs: () => list });
    await voice.sentence('Julianne is here.');
    list = [{ word: 'Julianne', like: 'Julian', at: '2026-12-02T00:00:00Z' }];
    // The phone asks by the sentence as written; the voice is handed it corrected.
    await voice.sentence('Julianne is here.');
    expect(asked).toEqual(['Julianne is here.', 'Julian is here.']);
    await voice.sentence('Julianne is here.');
    expect(asked).toHaveLength(2);
  });

  it("says it can't when Claude's voice is the system one, or the model isn't loaded", () => {
    expect(fakeVoice({ voice: undefined }).voice.sentence('Hello.')).toBeUndefined();
    expect(fakeVoice({ loaded: false }).voice.sentence('Hello.')).toBeUndefined();
    expect(fakeVoice().voice.sentence('')).toBeUndefined();
    expect(fakeVoice().voice.sentence('x'.repeat(MAX_SPEECH_TEXT + 1))).toBeUndefined();
  });

  it('makes only the next few sentences ahead, and drops them when a new reply comes', async () => {
    const { voice, asked, cancelled } = fakeVoice();
    voice.prepare('One. Two. Three. Four. Five.');
    expect(asked).toEqual(['One.', 'Two.', 'Three.']);
    // The phone played "One." only, then the person cut in and Claude answered again.
    await voice.sentence('One.');
    voice.prepare('Sure.');
    expect(cancelled).toEqual(['Two.', 'Three.']);
    expect(asked.at(-1)).toBe('Sure.');
    // What the phone asked for stays made.
    await voice.sentence('One.');
    expect(asked.filter((t) => t === 'One.')).toHaveLength(1);
  });

  it('keeps a bridge line made ahead through the next reply, and makes it once', async () => {
    // ADR-088: "One moment." is made while the person talks, so the phone can say it at once.
    const { voice, asked, cancelled } = fakeVoice();
    voice.prepareLine('One moment.');
    voice.prepare('Sure. The header is bigger.');
    expect(cancelled).not.toContain('One moment.');
    voice.prepareLine('One moment.');
    await voice.sentence('One moment.');
    expect(asked.filter((t) => t === 'One moment.')).toHaveLength(1);
  });

  it('tries a sentence again after making it failed', async () => {
    const { voice, asked } = fakeVoice({ fail: true });
    expect(await voice.sentence('Hello.')).toBeUndefined();
    await voice.sentence('Hello.');
    expect(asked).toEqual(['Hello.', 'Hello.']);
  });

  it('splits a reply where the phone does, so what it asks for was prepared', () => {
    expect(phoneSentences('Use the label "Menu." Then keep the hours below it.')).toEqual([
      'Use the label "Menu." Then keep the hours below it.',
    ]);
    expect(phoneSentences('Got it.  Next?\nThe menu, e.g. bread… Done!')).toEqual([
      'Got it.',
      'Next?',
      'The menu, e.g.',
      'bread…',
      'Done!',
    ]);
  });

  it('keys a sentence the way it reads', () => {
    expect(speechKey('  *Got*  it.\n')).toBe('Got it.');
  });

  it('prepares replies and serves speech only while the meeting runs on the phone', async () => {
    const onPhone = fakeVoice();
    const hub = new PhoneHub({ service: service('phone'), voice: onPhone.voice, coalesceMs: 5 });
    hub.subscribe(() => {});
    hub.publish({ type: 'host', text: 'Hi. Ready?' } as UiEvent);
    expect(onPhone.asked).toEqual(['Hi.', 'Ready?']);
    expect(await hub.speech('Ready?')).toBeInstanceOf(Buffer);
    expect(CAPABILITIES).toContain('phone-voice');
    hub.close();

    const onMac = fakeVoice();
    const macHub = new PhoneHub({ service: service('mac'), voice: onMac.voice, coalesceMs: 5 });
    macHub.subscribe(() => {});
    macHub.publish({ type: 'host', text: 'Hi.' } as UiEvent);
    expect(onMac.asked).toEqual([]);
    expect(macHub.speech('Hi.')).toBeUndefined();
    macHub.close();
  });

  it('sends a phone that joins mid-meeting the loop’s words (B23)', () => {
    const hub = new PhoneHub({
      service: service('phone'),
      voice: fakeVoice().voice,
      coalesceMs: 5,
    });
    const early: string[] = [];
    hub.subscribe((env) => {
      if (env.body.kind === 'events') early.push(...env.body.events.map((e) => e.type));
    });
    hub.publish({ type: 'hears', words: ['crumb', 'sourdough'] } as UiEvent);
    hub.flush();
    const late: { type: string; words?: string[] }[] = [];
    hub.subscribe((env) => {
      if (env.body.kind === 'events') late.push(...(env.body.events as typeof late));
    });
    hub.flush();
    expect(early).toEqual(['hears', 'hears']);
    expect(late).toEqual([{ type: 'hears', words: ['crumb', 'sourdough'] }]);
    // Over: a phone joining after gets nothing of it.
    hub.publish({ type: 'meeting-ended' } as UiEvent);
    hub.flush();
    late.length = 0;
    hub.subscribe(() => {});
    hub.flush();
    expect(late).toEqual([]);
    hub.close();
  });

  it('sends the phone the corrections with the first reply, and again only when they change (B22)', async () => {
    const saved = process.env.INLOOP_HOME;
    const home = tmp();
    process.env.INLOOP_HOME = home;
    try {
      setSayAs(home, 'Kroger', 'KROH-ger');
      const got: { type: string; says?: unknown; text?: string }[] = [];
      const hub = new PhoneHub({
        service: service('phone'),
        voice: fakeVoice().voice,
        coalesceMs: 5,
      });
      hub.subscribe((env) => {
        if (env.body.kind === 'events') got.push(...(env.body.events as typeof got));
      });
      const host = (text: string) => hub.publish({ type: 'host', text } as UiEvent);
      host('Hi.');
      host('Who is coming?');
      setSayAs(home, 'Julianne', 'Julian');
      host('Julianne is.');
      hub.flush();
      // Ahead of the reply it's for, in the same batch.
      expect(got.map((e) => e.type)).toEqual(['says', 'host', 'host', 'says', 'host']);
      expect(got[0]?.says).toEqual([{ word: 'Kroger', like: 'KROH-ger' }]);
      expect(got[3]?.says).toEqual([
        { word: 'Kroger', like: 'KROH-ger' },
        { word: 'Julianne', like: 'Julian' },
      ]);
      // The next meeting's first reply carries it again (a phone may have missed the last).
      got.length = 0;
      hub.publish({ type: 'meeting-ended' } as UiEvent);
      host('Hello again.');
      hub.flush();
      expect(got.map((e) => e.type)).toEqual(['meeting-ended', 'says', 'host']);
      hub.close();
    } finally {
      if (saved === undefined) delete process.env.INLOOP_HOME;
      else process.env.INLOOP_HOME = saved;
    }
  });

  it("sends the names the Mac's voice says from CMUdict, as IPA, ahead of the reply (ADR-143)", async () => {
    const saved = process.env.INLOOP_HOME;
    const home = tmp();
    process.env.INLOOP_HOME = home;
    try {
      setSayAs(home, 'Julianne', 'Julian Nguyen');
      const got: { type: string; names?: unknown }[] = [];
      const hub = new PhoneHub({
        service: service('phone'),
        voice: fakeVoice().voice,
        names: async () =>
          new NamesIpa(
            new Map([
              ['kroger', 'K R OW1 G ER0'],
              ['nguyen', 'N UW0 Y EH1 N'],
            ]),
          ),
        coalesceMs: 5,
      });
      hub.subscribe((env) => {
        if (env.body.kind === 'events') got.push(...(env.body.events as typeof got));
      });
      hub.publish({ type: 'phone-meeting' } as UiEvent);
      await new Promise((r) => setTimeout(r, 0));
      const host = (text: string) => hub.publish({ type: 'host', text } as UiEvent);
      host("Julianne asked about Kroger's hours.");
      host('Nothing to look up here.');
      hub.flush();
      expect(got.filter((e) => e.type !== 'phone-meeting').map((e) => e.type)).toEqual([
        'says',
        'names',
        'host',
        'host',
      ]);
      // The corrected word is said its way, so the names come from what the voice gets.
      expect(got.find((e) => e.type === 'names')?.names).toEqual([
        { word: 'Nguyen', us: 'nuˈjɛn', gb: 'nuˈjɛn' },
        { word: 'Kroger', us: 'ˈkɹoʊɡəɹ', gb: 'ˈkɹəʊɡə' },
      ]);
      hub.close();

      // A phone that connects after the meeting moved to it, with the names still loading:
      // they follow the reply as soon as they're in.
      let ready: (n: NamesIpa) => void = () => {};
      const late: { type: string; names?: unknown }[] = [];
      const slow = new PhoneHub({
        service: service('phone'),
        voice: fakeVoice().voice,
        names: () => new Promise((r) => (ready = r)),
        coalesceMs: 5,
      });
      slow.publish({ type: 'phone-meeting' } as UiEvent);
      slow.subscribe((env) => {
        if (env.body.kind === 'events') late.push(...(env.body.events as typeof late));
      });
      slow.publish({ type: 'host', text: 'Kroger closes at nine.' } as UiEvent);
      slow.flush();
      expect(late.map((e) => e.type)).toEqual(['says', 'host']);
      ready(new NamesIpa(new Map([['kroger', 'K R OW1 G ER0']])));
      await new Promise((r) => setTimeout(r, 0));
      expect(late.map((e) => e.type)).toEqual(['says', 'host', 'names']);
      slow.close();

      // Offline on first use: tried once, then again only when the next meeting moves over.
      let tries = 0;
      const offline = new PhoneHub({
        service: service('phone'),
        voice: fakeVoice().voice,
        names: async () => {
          tries++;
          throw new Error('offline');
        },
        coalesceMs: 5,
      });
      offline.subscribe(() => {});
      offline.publish({ type: 'phone-meeting' } as UiEvent);
      await new Promise((r) => setTimeout(r, 0));
      offline.publish({ type: 'host', text: 'One.' } as UiEvent);
      offline.publish({ type: 'host', text: 'Two.' } as UiEvent);
      await new Promise((r) => setTimeout(r, 0));
      expect(tries).toBe(1);
      offline.publish({ type: 'phone-meeting' } as UiEvent);
      await new Promise((r) => setTimeout(r, 0));
      expect(tries).toBe(2);
      offline.close();
    } finally {
      if (saved === undefined) delete process.env.INLOOP_HOME;
      else process.env.INLOOP_HOME = saved;
    }
  });

  it('keeps a corrected sentence within the length the voice is kept to', async () => {
    const long = 'Kroger '.repeat(80).trim();
    const { voice, asked } = fakeVoice({
      sayAs: () => [{ word: 'Kroger', like: 'KROH-ger and KROH-ger again', at: '' }],
    });
    await voice.sentence(long);
    expect(asked).toEqual([long]);
  });

  describe("the phone's Voice lab (ADR-073)", () => {
    it('makes a line in the voice asked for, fresh each time, loading the model first', async () => {
      const cold = fakeVoice({ loaded: false, warms: true });
      const hub = new PhoneHub({ service: service(undefined), voice: cold.voice });
      const first = hub.labSpeech('Hi Jack.', 'bf_emma');
      expect(first).toBeInstanceOf(Promise);
      expect((await first)?.toString('ascii', 0, 4)).toBe('RIFF');
      await hub.labSpeech('Hi Jack.', 'bf_emma');
      // Never kept: the phone measures what making it takes.
      expect(cold.asked).toEqual(['Hi Jack.', 'Hi Jack.']);
      expect(cold.voices).toEqual(['bf_emma', 'bf_emma']);
      expect(CAPABILITIES).toContain('voice-lab');
      hub.close();
    });

    it("refuses a voice the Mac doesn't have, and waits out a meeting on the Mac", async () => {
      const hub = new PhoneHub({ service: service(undefined), voice: fakeVoice().voice });
      expect(hub.labSpeech('Hi.', 'mac')).toBe('unknown-voice');
      expect(hub.labSpeech('Hi.', 'af_nonsense')).toBe('unknown-voice');
      hub.close();
      const busy = new PhoneHub({ service: service('mac'), voice: fakeVoice().voice });
      expect(busy.labSpeech('Hi.', 'af_heart')).toBe('busy');
      busy.close();
      // A meeting on the phone doesn't stop it (the lab isn't reachable from one anyway).
      const phone = new PhoneHub({ service: service('phone'), voice: fakeVoice().voice });
      expect(await phone.labSpeech('Hi.', 'af_heart')).toBeInstanceOf(Buffer);
      phone.close();
    });

    it("says it can't when the model won't load", async () => {
      const hub = new PhoneHub({
        service: service(undefined),
        voice: fakeVoice({ loaded: false }).voice,
      });
      expect(await hub.labSpeech('Hi.', 'af_heart')).toBeUndefined();
      hub.close();
    });
  });

  describe('over the Wi-Fi', () => {
    const saved = process.env.INLOOP_HOME;
    const home = tmp();
    let bridge: PhoneBridge;
    let hub: PhoneHub;
    let base = '';
    let secret = '';

    beforeAll(async () => {
      process.env.INLOOP_HOME = home;
      secret = addPhone('Test iPhone').secret;
      hub = new PhoneHub({
        service: service('phone'),
        voice: fakeVoice().voice,
        ledger: CommandLedger.inMemory(),
        coalesceMs: 5,
      });
      bridge = new PhoneBridge({ hub, host: '127.0.0.1', port: 0, call: async () => null });
      base = `http://127.0.0.1:${await bridge.start()}`;
    });
    afterAll(async () => {
      hub.close();
      await bridge.stop();
      if (saved === undefined) delete process.env.INLOOP_HOME;
      else process.env.INLOOP_HOME = saved;
    });

    const speech = (text: string, token = secret) =>
      fetch(`${base}/v2/speech?text=${encodeURIComponent(text)}`, {
        headers: { authorization: `Bearer ${token}` },
      });

    it('answers GET /v2/speech with a WAV for a paired phone', async () => {
      const res = await speech('Got it.');
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('audio/wav');
      expect(Number(res.headers.get('x-speech-ms'))).toBeGreaterThanOrEqual(0);
      const body = Buffer.from(await res.arrayBuffer());
      expect(body.toString('ascii', 8, 12)).toBe('WAVE');
    });

    it("answers the Voice lab's voice= with that voice, and keeps its scores (ADR-073)", async () => {
      const res = await fetch(
        `${base}/v2/speech?text=${encodeURIComponent('Hi Jack.')}&voice=am_michael`,
        { headers: { authorization: `Bearer ${secret}` } },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('audio/wav');
      const unknown = await fetch(`${base}/v2/speech?text=Hi.&voice=zz_nobody`, {
        headers: { authorization: `Bearer ${secret}` },
      });
      expect(unknown.status).toBe(404);

      const rate = (rating: unknown) =>
        hub.handle(
          envelope('phone', {
            kind: 'call',
            method: 'voice:rate',
            args: [
              { option: 'mac:am_michael', kind: 'mac', name: 'Michael', rating, firstMs: 812 },
            ],
          }),
          { lan: 'test' },
        );
      const ok = await rate(4);
      expect(ok.body).toMatchObject({ kind: 'result', ok: true, result: { recorded: true } });
      expect((await rate(9)).body).toMatchObject({ kind: 'result', ok: false });
      const lines = readFileSync(voiceLabFile(), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ option: 'mac:am_michael', rating: 4, firstMs: 812 });
      expect(voiceLabFile().startsWith(home)).toBe(true);
    });

    it('refuses an unpaired phone, an empty sentence and a whole essay', async () => {
      expect((await speech('Got it.', 'wrong')).status).toBe(401);
      expect((await speech('')).status).toBe(400);
      expect((await speech('x'.repeat(MAX_SPEECH_TEXT + 1))).status).toBe(400);
    });
  });
});
