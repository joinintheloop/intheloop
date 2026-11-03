import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanNickname, NICKNAME_MAX, nicknameProblem } from '../src/app/shared/nickname.js';
import {
  addPhone,
  pairedPhones,
  renameOnMac,
  shownName,
  updatePhone,
} from '../src/phone/pairing.js';
import { tmp } from './helpers.js';

describe('a phone’s nickname on this Mac (Settings › Your phone › Rename)', () => {
  it('is trimmed, and 1 to 30 characters', () => {
    expect(cleanNickname('  Kitchen  ')).toBe('Kitchen');
    expect(cleanNickname('a')).toBe('a');
    expect(cleanNickname('x'.repeat(NICKNAME_MAX))).toBe('x'.repeat(30));
    expect(() => cleanNickname('x'.repeat(NICKNAME_MAX + 1))).toThrow('30 characters');
    expect(() => cleanNickname('')).toThrow('Give it a name');
    expect(() => cleanNickname('   \t ')).toThrow('Give it a name');
    // Counted as characters, so an emoji is one, not two.
    expect(cleanNickname('📱'.repeat(30))).toBe('📱'.repeat(30));
    expect(nicknameProblem('Jack’s iPhone')).toBe('');
  });

  it('refuses control characters and direction overrides', () => {
    expect(() => cleanNickname('Kit\nchen')).toThrow('can’t show');
    expect(() => cleanNickname('Kit\u0000chen')).toThrow('can’t show');
    expect(() => cleanNickname('Kit\u007fchen')).toThrow('can’t show');
    expect(() => cleanNickname('Kit\u0085chen')).toThrow('can’t show');
    expect(() => cleanNickname('enohp‮iPhone')).toThrow('can’t show');
    expect(() => cleanNickname('⁦iPhone⁩')).toThrow('can’t show');
  });

  it('refuses anything that isn’t text', () => {
    expect(() => cleanNickname(42)).toThrow('text');
    expect(() => cleanNickname(undefined)).toThrow('text');
  });

  describe('kept in phone.json', () => {
    const saved = process.env.INLOOP_HOME;
    beforeAll(() => {
      process.env.INLOOP_HOME = tmp();
    });
    beforeEach(() => {
      writeFileSync(join(process.env.INLOOP_HOME!, 'phone.json'), '{"phones":[]}\n');
    });
    afterAll(() => {
      if (saved === undefined) delete process.env.INLOOP_HOME;
      else process.env.INLOOP_HOME = saved;
    });

    it('wins over the phone’s own name, which stays underneath', () => {
      const p = addPhone('iPhone');
      expect(shownName(pairedPhones()[0]!)).toBe('iPhone');
      expect(renameOnMac(p.id, ' Kitchen ')).toBe(true);
      expect(pairedPhones()[0]).toMatchObject({ macName: 'Kitchen' });
      expect(shownName(pairedPhones()[0]!)).toBe('Kitchen');
      // The phone saying a new name of its own doesn't undo the Mac's.
      updatePhone(p.id, { name: 'Jack’s iPhone' });
      expect(pairedPhones()[0]).toMatchObject({ name: 'Jack’s iPhone', macName: 'Kitchen' });
      // Cleared ('' or only spaces), the phone's own name shows again.
      renameOnMac(p.id, '   ');
      expect(pairedPhones()[0]!.macName).toBeUndefined();
      expect(shownName(pairedPhones()[0]!)).toBe('Jack’s iPhone');
      const file = JSON.parse(readFileSync(join(process.env.INLOOP_HOME!, 'phone.json'), 'utf8'));
      expect(file.phones[0]).not.toHaveProperty('macName');
    });

    it('writes nothing when the name is no good, and nothing for a phone that isn’t there', () => {
      const p = addPhone('iPhone');
      expect(() => renameOnMac(p.id, 'x'.repeat(31))).toThrow('30 characters');
      expect(() => renameOnMac(p.id, 'a\tb')).toThrow('can’t show');
      expect(pairedPhones()[0]!.macName).toBeUndefined();
      expect(renameOnMac('00000000', 'Kitchen')).toBe(false);
      // A code on screen that no phone has used yet has nothing to rename.
      const pending = addPhone('iPhone', { pending: true });
      expect(renameOnMac(pending.id, 'Kitchen')).toBe(false);
    });

    it('reads a phone.json from before nicknames', () => {
      writeFileSync(
        join(process.env.INLOOP_HOME!, 'phone.json'),
        '{"phones":[{"id":"3f9a2c1e","name":"iPhone","secret":"s","pairedAt":"2026-10-01T00:00:00.000Z"}]}\n',
      );
      expect(shownName(pairedPhones()[0]!)).toBe('iPhone');
      expect(renameOnMac('3f9a2c1e', 'Mine')).toBe(true);
      expect(pairedPhones()[0]).toMatchObject({ secret: 's', macName: 'Mine' });
    });
  });
});
