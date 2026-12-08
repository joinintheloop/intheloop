import { describe, expect, it } from 'vitest';
import type { UiEvent } from '../src/app/shared/ipc.js';
import { HEARS_MAX, hearsList, loopHears, spokenName, stageText } from '../src/core/voice/hears.js';
import { phoneEvent } from '../src/phone/hub.js';

describe('hearsList (B23: the recognizer listens for the loop’s own words)', () => {
  it('carries the words the Nov 10 meetings misheard', () => {
    const list = hearsList({
      names: ['Julianne', spokenName('bake-sale')],
      phrases: ['Launch this publicly', 'The ingredients list'],
      text: ['A bake sale page with every ingredient and the ingredients for each recipe.'],
    });
    expect(list.slice(0, 2)).toEqual(['Julianne', 'bake sale']);
    expect(list).toContain('Launch this publicly');
    expect(list).toContain('ingredients');
    expect(list).toContain('Launch');
    expect(list).toContain('publicly');
  });

  it('leaves out everyday words and numbers, and repeats in any capitals', () => {
    const list = hearsList({
      names: ['Kroger', 'kroger'],
      text: ['I want the thing that you would make with 2024 numbers and Kroger'],
    });
    expect(list).toEqual(['Kroger', 'numbers']);
  });

  it('puts words said most first, and a title’s words ahead of prose’s', () => {
    const list = hearsList({
      phrases: ['Pricing'],
      text: ['menu menu menu menu', 'pricing', 'bakery bakery'],
    });
    expect(list.slice(0, 3)).toEqual(['menu', 'Pricing', 'bakery']);
  });

  it('keeps a short title whole, but not a sentence-long one', () => {
    const list = hearsList({
      phrases: ['Farmers market stall', 'This is a long title that reads like a sentence'],
    });
    expect(list[0]).toBe('Farmers market stall');
    expect(list).not.toContain('This is a long title that reads like a sentence');
    expect(list).toContain('sentence');
  });

  it('stops at Apple’s limit of 100', () => {
    const text = Array.from(
      { length: 300 },
      (_, i) =>
        `word${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`,
    ).join(' ');
    const list = hearsList({ names: ['Zed'], text: [text] });
    expect(list).toHaveLength(HEARS_MAX);
    expect(list[0]).toBe('Zed');
  });

  it('drops possessives and stray punctuation', () => {
    expect(hearsList({ text: ['Julianne’s “sourdough”, rye-bread.'] })).toEqual([
      'Julianne',
      'sourdough',
      'rye-bread',
    ]);
  });
});

describe('stageText', () => {
  it('reads titles, bullets and body, and nothing else', () => {
    const t = stageText({
      kind: 'slide',
      title: 'Opening hours',
      bullets: ['Saturdays at the market'],
      page: 'site/index.html',
    });
    expect(t).toEqual({ titles: ['Opening hours'], text: ['Saturdays at the market'] });
  });
});

describe('loopHears', () => {
  it('reads the pronunciations, loop name, charter, plan and meeting script', () => {
    const list = loopHears({
      loop: 'bake-sale',
      planTitle: 'Bake sale site',
      charter: { what: 'A page listing the ingredients of every cake', audience: 'Neighbours' },
      phases: [{ title: 'First draft', tasks: [{ text: 'Allergen labels' }] }],
      segments: [
        {
          title: 'Going public',
          script: 'Ready to launch this publicly?',
          stage: { kind: 'slide', title: 'Launch checklist', bullets: ['Domain'] },
        },
      ],
      says: [{ word: 'Julianne' }],
    });
    expect(list.slice(0, 2)).toEqual(['bake sale', 'Julianne']);
    for (const w of [
      'Bake sale site',
      'Allergen labels',
      'Launch checklist',
      'ingredients',
      'publicly',
      'Neighbours',
      'Domain',
    ])
      expect(list).toContain(w);
  });
});

describe('the hears event', () => {
  it('goes to the phone as it is', () => {
    const e: UiEvent = { type: 'hears', words: ['crumb', 'sourdough'] };
    expect(phoneEvent(e)).toEqual(e);
  });
});

describe('review fixes', () => {
  it('keeps acronyms and short names, not a sentence’s first word', () => {
    const list = hearsList({ text: ['Zoe wants SEO and a CRM. The site. Our plan. Ava'] });
    expect(list).toEqual(expect.arrayContaining(['Zoe', 'SEO', 'CRM', 'Ava']));
    expect(list).not.toContain('The');
    expect(list).not.toContain('Our');
  });

  it('skips a string over 60 characters rather than cutting it mid-word', () => {
    const long = 'Internationalisation accessibility documentation responsiveness';
    const list = hearsList({ phrases: [long] });
    expect(list).not.toContain(long);
    expect(list.every((w) => long.split(' ').includes(w))).toBe(true);
  });

  it('reads an agenda’s items', () => {
    expect(
      stageText({ kind: 'agenda', items: ['Allergen labels', 'Going public'] }).titles,
    ).toEqual(['Allergen labels', 'Going public']);
  });

  it('keeps the loop’s name and words when the account has many corrections', () => {
    const says = Array.from({ length: 150 }, (_, i) => ({ word: `Name${i}` }));
    const list = loopHears({ loop: 'crumb', charter: { what: 'Sourdough bakery' }, says });
    expect(list[0]).toBe('crumb');
    expect(list).toContain('Sourdough');
    expect(list).toContain('Name149');
    expect(list).not.toContain('Name0');
  });
});
