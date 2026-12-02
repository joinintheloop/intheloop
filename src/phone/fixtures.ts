import { HOST_MODELS } from '../core/host-model.js';
import type { PhoneEnvelope } from './protocol.js';
import { PROTOCOL } from './protocol.js';

/**
 * One example of every envelope (ADR-040), written to `ios/Fixtures/` by
 * `scripts/phone-fixtures.ts` and decoded by the Swift tests. Fixed ids and times so the files
 * only change when the format does.
 */
const T = Date.UTC(2026, 9, 30, 17, 0, 0);
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 9, 31, h, m)).toISOString();
const loop = {
  name: 'crumb',
  title: 'Crumb and Co website',
  goal: 'A one-page site for a sourdough bakery on Alberta Street, with preorders.',
  status: 'ready',
  openTasks: 3,
  doneTasks: 9,
  workCount: 4,
  changes: 3,
  openQuestions: 1,
  lastMeeting: at(16),
  nextMeeting: at(17),
  nextMeetingId: 'mtg_2026_10_31_crumb',
  prepared: {
    story: 'The site is ready to take preorders.',
    segments: 5,
    sections: ['What changed', 'Your call', 'Next'],
  },
};
/** The two people in the shared-loop fixtures (ADR-091). */
const JACK = { id: 'jack', name: 'Jack', color: '#4a9a86', initial: 'J', you: true };
const SAM = { id: 'sam', name: 'Sam', color: '#c4774f', initial: 'S' };
/** An 8×8 warm-orange JPEG, so the save fixture carries a real picture. */
const SWATCH_JPEG =
  '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMACQkJCQkJEAkJEBYQEBAWHhYWFhYeJh4eHh4eJi4mJiYmJiYuLi4uLi4uLjc3Nzc3N0BAQEBASEhISEhISEhISP/bAEMBCwwMEhESHxERH0szKjNLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS0tLS//dAAQAAf/aAAwDAQACEQMRAD8A1KKKK8Y9k//Z';
const base = (id: string, from: 'mac' | 'phone') => ({
  v: PROTOCOL as typeof PROTOCOL,
  id,
  ts: T,
  from,
});

export const FIXTURES: Record<string, PhoneEnvelope> = {
  hello: {
    ...base('fx-hello', 'mac'),
    body: {
      kind: 'hello',
      mac: "Jack's Mac mini",
      protocol: PROTOCOL,
      capabilities: ['meetings', 'previews', 'moodboard'],
    },
  },
  'call-note': {
    ...base('fx-call-note', 'phone'),
    body: { kind: 'call', method: 'work:note', args: ['crumb', 'Make the preorder button green.'] },
  },
  // The phone unpairing itself: no arguments, the transport says which phone it is.
  'call-leave': {
    ...base('fx-call-leave', 'phone'),
    body: { kind: 'call', method: 'phone:leave', args: [] },
  },
  // A picture from the share sheet, for Claude to sort (target null). `image`: base64 JPEG.
  'call-moodboard-save': {
    ...base('fx-call-moodboard-save', 'phone'),
    body: {
      kind: 'call',
      method: 'moodboard:save',
      args: [
        {
          from: 'share',
          target: null,
          kind: 'image',
          title: 'Bakery window at dusk',
          note: 'The warm light is the feeling I want',
          url: 'https://example.com/bakery-window',
          image: SWATCH_JPEG,
        },
      ],
    },
  },
  // A link saved in the app, straight onto one loop's moodboard.
  'call-moodboard-save-link': {
    ...base('fx-call-moodboard-save-link', 'phone'),
    body: {
      kind: 'call',
      method: 'moodboard:save',
      args: [
        {
          from: 'phone',
          target: { project: 'crumb' },
          kind: 'link',
          url: 'https://www.tartinebakery.com/',
          title: 'Tartine',
          note: 'Simple, lots of white space, big photos',
        },
      ],
    },
  },
  // The save filed: Claude sorted the first, the second went where the phone said.
  'events-moodboard-filed': {
    ...base('fx-events-moodboard-filed', 'mac'),
    body: {
      kind: 'events',
      seq: 8,
      boot: 'boot-a1',
      events: [
        {
          type: 'moodboard-filed',
          id: 'mb_01jbz8k2x9w3q4r5s6t7v8w9xy',
          board: 'crumb',
          boardTitle: 'Crumb and Co website',
          by: 'claude',
          reason: 'it matches the warm bakery colors you pinned',
          from: 'share',
        },
        {
          type: 'moodboard-filed',
          id: 'mb_01jbz8m0000000000000000000',
          board: null,
          boardTitle: 'Everything you like',
          by: 'target',
          reason: 'You saved it here from your phone.',
          from: 'phone',
        },
      ],
    },
  },
  'result-moodboard-save': {
    ...base('fx-result-moodboard-save', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-moodboard-save',
      ok: true,
      result: { id: 'mb_01jbz8k2x9w3q4r5s6t7v8w9xy', saved: true },
    },
  },
  'result-ok': {
    ...base('fx-result-ok', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-note',
      ok: true,
      result: { feedbackId: 'fb_k2x9', taskId: 'task_9az1' },
    },
  },
  'result-error': {
    ...base('fx-result-error', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-bad',
      ok: false,
      error: { message: "The phone can't do that." },
    },
  },
  'result-repeat': {
    ...base('fx-result-repeat', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-note',
      ok: true,
      repeat: true,
      result: { feedbackId: 'fb_k2x9', taskId: 'task_9az1' },
    },
  },
  events: {
    ...base('fx-events', 'mac'),
    body: {
      kind: 'events',
      seq: 7,
      boot: 'boot-a1',
      events: [
        {
          type: 'stage',
          item: { kind: 'site', page: 'index.html', caption: 'The new header' },
          segment: 'change-a',
        },
        { type: 'presence', presence: 'speaking' },
        { type: 'spoken', text: 'The bakery name is now the first thing you see.' },
        {
          type: 'host',
          text: 'The bakery name is now the first thing you see. Does this feel right?',
        },
        { type: 'you', text: 'Yes, much better.' },
        {
          type: 'ask',
          ask: {
            id: 'ask_1',
            kind: 'choice',
            question: 'Use your Instagram logo, or keep the drawn emblem?',
            options: [
              { id: 'A', label: 'Use my Instagram logo', detail: 'Send the file; I swap it in' },
              { id: 'B', label: 'Keep the drawn emblem', detail: 'Matches the hand-made look' },
            ],
          },
        },
        { type: 'answered', id: 'ask_1', text: 'Keep the drawn emblem' },
        { type: 'a-future-event', anything: true },
      ],
    },
  },
  'snapshot-home': {
    ...base('fx-snapshot-home', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'home',
      rev: 12,
      data: {
        mac: {
          name: "Jack's Mac mini",
          awake: true,
          at: new Date(T).toISOString(),
          capabilities: ['meetings', 'moodboard', 'moodboards', 'new-loop', 'settings', 'jump'],
        },
        loops: [
          loop,
          {
            name: 'party',
            title: "Mia's 40th garden party",
            goal: '',
            status: 'building',
            openTasks: 5,
            doneTasks: 2,
            workCount: 2,
            changes: 0,
            progress: { done: 2, total: 5, current: 'menu page' },
          },
        ],
        calendar: [
          {
            project: 'crumb',
            title: 'Crumb and Co website',
            kind: 'meeting',
            start: at(17),
            end: at(17, 25),
            meetingId: 'mtg_2026_10_31_crumb',
          },
          {
            project: 'party',
            title: "Mia's 40th garden party",
            kind: 'build',
            start: at(15),
            end: at(15, 40),
          },
        ],
        inbox: [
          {
            kind: 'question',
            project: 'crumb',
            id: 'q_logo',
            text: 'Use your Instagram logo, or keep the drawn emblem?',
            state: 'open',
          },
          {
            kind: 'feedback',
            project: 'crumb',
            id: 'fb_k2x9',
            text: 'Make the preorder button green.',
            state: 'queued',
            at: new Date(T).toISOString(),
          },
        ],
        live: { project: 'crumb', title: 'Crumb and Co website', startedAt: at(17) },
        // The share sheet's save (call-moodboard-save), filed by Claude a few seconds later.
        moodboardFiled: [
          {
            id: 'mb_01jbz8k2x9w3q4r5s6t7v8w9xy',
            board: 'crumb',
            boardTitle: 'Crumb and Co website',
            by: 'claude',
            reason: 'it matches the warm bakery colors you pinned',
            at: new Date(T).toISOString(),
          },
        ],
      },
    },
  },
  'snapshot-loop': {
    ...base('fx-snapshot-loop', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'loop',
      rev: 4,
      project: 'crumb',
      data: {
        loop,
        work: [
          { path: 'index.html', kind: 'page', title: 'Home page', updatedAt: at(15) },
          {
            path: 'decks/pitch.slides.md',
            kind: 'deck',
            title: 'Pitch',
            count: 6,
            updatedAt: at(14),
          },
          { path: 'budget.csv', kind: 'sheet', title: 'Budget', count: 11, updatedAt: at(13) },
        ],
        meetings: [
          {
            id: 'mtg_2026_10_28_crumb',
            endedAt: at(16),
            minutes: 24,
            decisions: ['Use the drawn emblem', 'Launch Friday'],
            built: ['Bigger bakery name', 'Preorder button', 'Hours on phones'],
            excerpt: [
              { who: 'claude', text: 'The bakery name is now the first thing you see.' },
              { who: 'you', text: 'Yes, much better.' },
            ],
          },
        ],
        questions: [
          {
            kind: 'question',
            project: 'crumb',
            id: 'q_logo',
            text: 'Use your Instagram logo, or keep the drawn emblem?',
            state: 'open',
          },
        ],
      },
    },
  },

  // ── ADR-067: the phone does everything the Mac window does ─────────────────────────────
  // A loop with its detail: the charter, plan, standard, decisions, feedback, Google copies.
  'snapshot-loop-detail': {
    ...base('fx-snapshot-loop-detail', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'loop',
      rev: 5,
      project: 'crumb',
      data: {
        loop: { ...loop, role: 'employee' },
        work: [
          {
            path: 'index.html',
            kind: 'page',
            title: 'Home page',
            updatedAt: at(15),
            // Phase C: the shelf's thumbnail, the top of the first page, made by the work viewer.
            thumb: `data:image/jpeg;base64,${SWATCH_JPEG}`,
          },
          {
            path: 'decks/pitch.slides.md',
            kind: 'slides',
            title: 'Pitch',
            count: 6,
            updatedAt: at(14),
          },
        ],
        meetings: [],
        questions: [],
        charter: {
          role: 'employee',
          step: 'day',
          involve: 'decisions',
          roleChosen: true,
          parts: [
            {
              field: 'what',
              heading: 'What this loop is',
              hint: 'In a sentence',
              group: 'The loop',
              text: 'A one-page site for the bakery, with preorders.',
            },
            {
              field: 'done',
              heading: 'Done when',
              hint: 'How you’ll know',
              group: 'Goals',
              text: '',
            },
          ],
          startedFrom: {
            kind: 'starting-point',
            repo: 'bakers/site-kit',
            name: 'Bakery site',
            draft: false,
          },
        },
        plan: {
          title: 'Crumb and Co website',
          goal: 'Preorders by Friday.',
          phases: [
            {
              title: 'Launch',
              tasks: [
                { id: 'task_a1', text: 'Preorder button', status: 'done' },
                { id: 'task_b2', text: 'Hours on phones', status: 'doing' },
                { id: 'task_c3', text: 'Menu page', status: 'todo' },
              ],
            },
          ],
        },
        standard: '## What good looks like\nWarm, quick, and the preorder is one tap away.',
        decisions: [{ id: 'dec_1', text: 'Use the drawn emblem', meeting: 'mtg_2026_10_28_crumb' }],
        feedback: [
          { id: 'fb_k2x9', text: 'Make the preorder button green.', state: 'queued' },
          {
            id: 'fb_a1b2',
            text: 'Bigger bakery name.',
            state: 'done',
            meeting: 'mtg_2026_10_28_crumb',
          },
        ],
        exports: [
          {
            path: 'budget.csv',
            app: 'Google Sheets',
            url: 'https://docs.google.com/spreadsheets/d/abc',
            exportedAt: at(13),
          },
        ],
      },
    },
  },
  'snapshot-moodboards': {
    ...base('fx-snapshot-moodboards', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'moodboards',
      rev: 3,
      data: {
        boards: [
          {
            key: null,
            title: 'Everything you like',
            level: 'account',
            count: 12,
            cover: `data:image/jpeg;base64,${SWATCH_JPEG}`,
            updatedAt: at(12),
            cloudId: 'board-6f1c2a9e0b7d4c3a5e8f1b2d',
          },
          {
            key: 'crumb',
            title: 'Crumb and Co website',
            level: 'loop',
            count: 7,
            updatedAt: at(14),
          },
          { key: 'crumb-menu', title: 'Menu', level: 'sub', parent: 'crumb', count: 0 },
        ],
        inbox: {
          waiting: [
            {
              id: 'mb_waiting1',
              kind: 'link',
              title: 'A bakery in Lisbon',
              savedAt: at(16),
              from: 'share',
            },
          ],
          filed: [
            {
              id: 'mb_01jbz8k2x9w3q4r5s6t7v8w9xy',
              kind: 'image',
              from: 'phone',
              board: 'crumb',
              boardTitle: 'Crumb and Co website',
              by: 'claude',
              reason: 'it matches the warm bakery colors you pinned',
              at: at(16, 5),
            },
          ],
          sorting: false,
        },
      },
    },
  },
  'snapshot-board': {
    ...base('fx-snapshot-board', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'board',
      rev: 9,
      board: 'crumb',
      data: {
        key: 'crumb',
        title: 'Crumb and Co website',
        level: 'loop',
        pins: [
          {
            id: 'mi_1',
            kind: 'image',
            title: 'Warm loaves',
            why: 'This light',
            addedBy: 'phone',
            addedAt: at(16),
            picture: true,
            thumb: `data:image/jpeg;base64,${SWATCH_JPEG}`,
            filed: { by: 'claude', reason: 'warm bakery colors', at: at(16, 5) },
          },
          { id: 'mi_2', kind: 'image', addedBy: 'you', addedAt: at(15), picture: true },
          {
            id: 'mi_3',
            kind: 'link',
            title: 'Tartine',
            url: 'https://tartinebakery.com',
            linkKind: 'place',
            addedBy: 'you',
            addedAt: at(14),
            // Its page's preview (ADR-068): the picture is `picture`, its words and size here.
            picture: true,
            thumb: `data:image/jpeg;base64,${SWATCH_JPEG}`,
            preview: {
              site: 'Tartine',
              description: 'Bread, pastries and coffee in the Mission since 2002.',
              w: 1200,
              h: 630,
            },
          },
          { id: 'mi_4', kind: 'color', color: '#E8A33D', addedBy: 'claude', addedAt: at(13) },
          {
            id: 'mi_5',
            kind: 'note',
            text: 'No stock photos of croissants.',
            addedBy: 'you',
            addedAt: at(12),
          },
        ],
        summary: {
          oneLine: 'Warm, honest, hand-made.',
          style: 'Natural light, flour on wood, hand lettering.',
          palette: ['#E8A33D', '#3B2A1E', '#F6EFE6'],
          references: 'Tartine, Lisbon corner bakeries.',
          avoid: 'Stock photos, glossy gradients.',
          at: at(15),
          due: false,
        },
        words: [{ label: 'This loop’s notes', lines: ['Open 7 to 2, closed Mondays.'] }],
        inherits: [{ key: null, title: 'Everything you like', count: 12 }],
      },
    },
  },
  'snapshot-catalog': {
    ...base('fx-snapshot-catalog', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'catalog',
      rev: 2,
      data: {
        starters: [
          {
            id: 'open',
            label: 'From scratch',
            blurb: 'Tell Claude what it is; the kickoff sets it up.',
            source: 'shipped',
            lengthMinutes: 20,
            frequency: 'weekly',
          },
          {
            id: 'website',
            label: 'Website',
            blurb: 'A site that looks great on a phone.',
            source: 'shipped',
            lengthMinutes: 25,
            frequency: 'twice a week',
            role: { id: 'employee', label: 'Employee', step: 'A day’s work' },
            deliverable: 'A first version of the home page',
            promise: 'A real site you can share by Friday.',
          },
        ],
        featured: [
          {
            id: 'bakery-site',
            repo: 'bakers/site-kit',
            name: 'Bakery site',
            promise: 'Menu, hours and preorders.',
            reviewed: { by: 'In the Loop', date: '2026-10-20' },
          },
        ],
        choices: {
          roles: [
            {
              id: 'employee',
              label: 'Employee',
              line: 'Claude does the work and reports back.',
              step: 'day',
              involve: 'decisions',
            },
          ],
          steps: [{ id: 'day', label: 'A day’s work', line: 'Checks in once a day.' }],
          involves: [
            { id: 'decisions', label: 'Taste and decisions', line: 'You decide; Claude does.' },
          ],
        },
        pastWork: true,
      },
    },
  },
  'snapshot-settings': {
    ...base('fx-snapshot-settings', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'settings',
      rev: 7,
      data: {
        mac: "Jack's Mac mini",
        me: { name: 'Jack' },
        aboutMe: 'I run a small bakery and a newsletter.',
        aboutMeRev: '3f1a9c0e7b2d4a6f',
        memories: [{ id: 'mem_1', kind: 'do', text: 'Keep copy short.', from: 'crumb' }],
        loops: [{ name: 'crumb', title: 'Crumb and Co website', leftOut: false }],
        voice: {
          listening: 'always',
          speak: true,
          talk: true,
          claude: 'af_heart',
          presenter: 'orb',
          naturalReady: true,
          voices: [{ id: 'af_heart', name: 'Heart', blurb: 'Warm, American' }],
          host: 'claude-haiku-5-5',
          hosts: HOST_MODELS.map((m) => ({ id: m.id, name: m.name, blurb: m.blurb })),
          says: [{ word: 'Julianne', like: 'Julian' }],
        },
        phones: [
          {
            id: '3f9a2c1e',
            name: 'Kitchen phone',
            nickname: 'Jack’s iPhone',
            renamed: true,
            pairedAt: at(9),
            lastSeen: at(16),
            connected: true,
            away: true,
          },
        ],
        connect: { on: true, running: true, lastSync: at(16, 30) },
      },
    },
  },
  // The phone's nickname, after each connect and when it changes (no ledger: the newest wins).
  'call-hello': {
    ...base('fx-call-hello', 'phone'),
    body: {
      kind: 'call',
      method: 'phone:hello',
      args: [{ name: 'Jack’s iPhone', model: 'iPhone 16 Pro', app: '1.0', rev: 3 }],
    },
  },
  'result-hello': {
    ...base('fx-result-hello', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-hello',
      ok: true,
      result: {
        id: '3f9a2c1e',
        name: 'Kitchen phone',
        nickname: 'Jack’s iPhone',
        renamedOnMac: true,
      },
    },
  },
  'call-projects-create': {
    ...base('fx-call-projects-create', 'phone'),
    body: {
      kind: 'call',
      method: 'projects:create',
      args: [
        'bakery-newsletter',
        { title: 'Bakery newsletter', loop: 'open', description: 'A weekly email.' },
      ],
    },
  },
  'call-charter-set': {
    ...base('fx-call-charter-set', 'phone'),
    body: {
      kind: 'call',
      method: 'charter:set',
      args: ['crumb', { parts: { done: 'Preorders work on a phone.' }, role: 'collaborator' }],
    },
  },
  'call-moodboard-add': {
    ...base('fx-call-moodboard-add', 'phone'),
    body: {
      kind: 'call',
      method: 'moodboard:add',
      args: [null, { kind: 'color', color: '#E8A33D', why: 'The crust' }],
    },
  },
  'call-moodboard-change': {
    ...base('fx-call-moodboard-change', 'phone'),
    body: {
      kind: 'call',
      method: 'moodboard:change',
      args: ['crumb', { op: 'move', id: 'mi_5', to: null }],
    },
  },
  'call-brain-set': {
    ...base('fx-call-brain-set', 'phone'),
    body: {
      kind: 'call',
      method: 'brain:set',
      args: ['I run a small bakery.', '3f1a9c0e7b2d4a6f'],
    },
  },
  'result-pin': {
    ...base('fx-result-pin', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-pin',
      ok: true,
      result: { id: 'mi_2', jpeg: `data:image/jpeg;base64,${SWATCH_JPEG}` },
    },
  },
  // Through Connect, a read answers where its snapshot document is; the phone reads that.
  'result-snapshot-pointer': {
    ...base('fx-result-snapshot-pointer', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-board',
      ok: true,
      result: { snapshot: { name: 'board', board: 'crumb' } },
    },
  },
  'result-starting-review': {
    ...base('fx-result-starting-review', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-starting-review',
      ok: true,
      result: {
        id: 'rv_7k2m',
        tier: 'link',
        source: {
          owner: 'bakers',
          repo: 'site-kit',
          url: 'https://github.com/bakers/site-kit',
          stars: 42,
        },
        name: 'Bakery site',
        promise: 'Menu, hours and preorders.',
        license: { name: 'MIT', kind: 'permissive' },
        role: { id: 'employee', label: 'Employee', step: 'A day’s work' },
        kept: { files: 14, work: ['index.html', 'menu.html'], pictures: 3 },
        removed: [
          {
            why: 'Programs that could run on your Mac',
            paths: ['scripts/deploy.sh', 'package.json scripts'],
            count: 2,
            more: 0,
          },
        ],
        warnings: [{ level: 'note', title: 'Uses a web font', detail: 'From Google Fonts.' }],
        charter: { what: 'A site for a bakery.' },
        kickoff: ['What should the menu say?'],
      },
    },
  },
  // Phase C: the work at phone width. The phone asks for a page (from 1) and a part (from 0).
  'call-work-view': {
    ...base('fx-call-work-view', 'phone'),
    body: {
      kind: 'call',
      method: 'work:view',
      args: ['crumb', 'decks/pitch.slides.md', { page: 2, part: 1 }],
    },
  },
  // ADR-084: the work library across loops, searched for "pitch".
  'call-work-library': {
    ...base('fx-call-work-library', 'phone'),
    body: { kind: 'call', method: 'work:library', args: [{ query: 'pitch' }] },
  },
  'result-work-library': {
    ...base('fx-result-work-library', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-work-library',
      ok: true,
      result: {
        items: [
          {
            path: 'decks/pitch.slides.md',
            kind: 'slides',
            title: 'Investor pitch',
            count: 6,
            updatedAt: at(3),
            project: 'crumb',
            projectTitle: 'Crumb and Co',
            isNew: true,
          },
          {
            path: 'plan.md',
            kind: 'doc',
            title: 'The plan for the day',
            updatedAt: at(50),
            project: 'party',
            projectTitle: 'Mia’s 40th',
            isNew: false,
            snippet: '…we pitch the tent at 10 if the forecast says rain…',
          },
        ],
        total: 2,
      },
    },
  },
  // Through Connect a slide's card comes in parts of at most 30 KB; this is the second of three.
  'result-work-view': {
    ...base('fx-result-work-view', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-work-view',
      ok: true,
      result: {
        path: 'decks/pitch.slides.md',
        kind: 'slides',
        title: 'Pitch',
        version: '9c41e0b2d7a35f18',
        page: 2,
        pages: 6,
        width: 390,
        height: 844,
        parts: 3,
        part: { index: 1, top: 281, height: 282, jpeg: `data:image/jpeg;base64,${SWATCH_JPEG}` },
      },
    },
  },
  // A tap on that slide: the element there, as work:note's anchor (its third argument).
  'call-work-point': {
    ...base('fx-call-work-point', 'phone'),
    body: {
      kind: 'call',
      method: 'work:point',
      args: ['crumb', 'decks/pitch.slides.md', '9c41e0b2d7a35f18', 2, 120, 340],
    },
  },
  'result-work-point': {
    ...base('fx-result-work-point', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-work-point',
      ok: true,
      result: {
        anchor:
          '{"page":"decks/pitch.slides.md#2","selector":"#slide-2 > div.frame > ul > li:nth-of-type(1)","text":"Doors open at 7am","scroll":0.2,"pinned":true}',
        box: { x: 24, y: 322, w: 342, h: 30 },
        text: 'Doors open at 7am',
      },
    },
  },
  // The note that pin becomes: work:note's third argument is the anchor, as the Mac answered it.
  'call-note-pinned': {
    ...base('fx-call-note-pinned', 'phone'),
    body: {
      kind: 'call',
      method: 'work:note',
      args: [
        'crumb',
        'Say 7am in big type.',
        '{"page":"decks/pitch.slides.md#2","selector":"#slide-2 > div.frame > ul > li:nth-of-type(1)","text":"Doors open at 7am","scroll":0.2,"pinned":true}',
      ],
    },
  },

  // ── ADR-091: shared loops (a beta, on in the Mac's Settings) ────────────────────────────
  // Today with shared loops on: one loop with Sam's Mac's finished work (the "done on Sam's
  // Mac" card), one Sam is meeting on, one Sam's Mac is building (gone quiet) with this Mac's
  // work queued behind it.
  'snapshot-home-shared': {
    ...base('fx-snapshot-home-shared', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'home',
      rev: 21,
      data: {
        mac: {
          name: "Jack's Mac mini",
          awake: true,
          at: new Date(T).toISOString(),
          capabilities: ['meetings', 'loop-detail', 'shared'],
        },
        sharedLoops: true,
        loops: [
          {
            ...loop,
            shared: {
              repo: 'jack/crumb',
              members: [JACK, SAM],
              elsewhere: {
                id: '9c1e2f3a',
                person: SAM,
                mac: "Sam's MacBook Air",
                finished: true,
                headline: "Sam's Mac finished the work from Tuesday's meeting",
                summary: '3 pages changed, a logo, the plan updated',
                built: ['A bigger bakery name', 'The preorder form', 'A drawn logo'],
                decisions: ['Launch Friday', 'Keep the drawn emblem'],
                work: ['index.html', 'preorder.html', 'logo.svg'],
                meetingAt: at(14),
                at: at(16, 40),
              },
              sync: { state: 'ok' },
            },
          },
          {
            ...loop,
            name: 'party',
            title: "Mia's 40th garden party",
            status: 'idle',
            shared: {
              repo: 'sam/party',
              members: [SAM, JACK],
              meeting: { person: SAM, since: at(16, 50) },
              sync: { state: 'ok' },
            },
          },
          {
            ...loop,
            name: 'investors',
            title: 'Investor update',
            status: 'idle',
            shared: {
              repo: 'jack/investors',
              members: [JACK, SAM],
              building: { person: SAM, mac: "Sam's MacBook Air", since: at(13), quiet: true },
              queued: true,
              sync: { state: 'offline', note: "GitHub can't be reached; it catches up later." },
              aFutureField: 'ignored',
            },
          },
        ],
        calendar: [],
        inbox: [],
      },
    },
  },
  // Shared loops turned off on the Mac: no `sharedLoops`, and the shared loop's sync is paused.
  'snapshot-home-shared-paused': {
    ...base('fx-snapshot-home-shared-paused', 'mac'),
    body: {
      kind: 'snapshot',
      name: 'home',
      rev: 22,
      data: {
        mac: { name: "Jack's Mac mini", awake: true, at: new Date(T).toISOString() },
        loops: [
          {
            ...loop,
            shared: { repo: 'jack/crumb', members: [JACK, SAM], sync: { state: 'paused' } },
          },
        ],
        calendar: [],
        inbox: [],
      },
    },
  },
  // A catch-up meeting about the work done on Sam's Mac (no booking).
  'call-meeting-catch-up': {
    ...base('fx-call-meeting-catch-up', 'phone'),
    body: {
      kind: 'call',
      method: 'meeting:start',
      args: ['crumb', null, { channel: 'phone', kind: 'catch-up' }],
    },
  },
  // Dismiss on the "done on Sam's Mac" card.
  'call-sharing-seen': {
    ...base('fx-call-sharing-seen', 'phone'),
    body: { kind: 'call', method: 'sharing:seen', args: ['crumb'] },
  },
  // ADR-095: a background job's life in one batch: looking, ready, being said (with the line the
  // phone will say), said with its answer, and one that couldn't be found.
  'events-jobs': {
    ...base('fx-events-jobs', 'mac'),
    body: {
      kind: 'events',
      seq: 9,
      boot: 'boot-a1',
      events: [
        {
          type: 'job',
          job: {
            id: 'job_k3m9xq',
            question: 'What does one customer cost on Instagram compared with the newsletter?',
            state: 'working',
            since: 1793640000000,
            rev: 2,
          },
        },
        {
          type: 'job',
          job: {
            id: 'job_k3m9xq',
            question: 'What does one customer cost on Instagram compared with the newsletter?',
            state: 'ready',
            since: 1793640000000,
            endedAt: 1793640041000,
            topic: 'cost per customer by channel',
            rev: 3,
          },
        },
        {
          type: 'job',
          job: {
            id: 'job_k3m9xq',
            question: 'What does one customer cost on Instagram compared with the newsletter?',
            state: 'saying',
            since: 1793640000000,
            endedAt: 1793640041000,
            topic: 'cost per customer by channel',
            line: "Claude's back on the cost per customer by channel question. Your numbers don't split new customers by channel, so there's no exact figure yet.",
            rev: 4,
          },
        },
        {
          type: 'job',
          job: {
            id: 'job_k3m9xq',
            question: 'What does one customer cost on Instagram compared with the newsletter?',
            state: 'said',
            since: 1793640000000,
            endedAt: 1793640041000,
            topic: 'cost per customer by channel',
            spoken:
              "Your numbers don't split new customers by channel, so there's no exact figure yet.",
            detail:
              'numbers.csv has ad spend (£520) and net new customers (7) but not where each came from.',
            sources: [{ kind: 'file', ref: 'site/board/numbers.csv' }],
            confidence: 'sure',
            rev: 5,
          },
        },
        {
          type: 'job',
          job: {
            id: 'job_t7v8w9',
            question: 'Is there a cheaper packaging supplier near Leeds?',
            state: 'failed',
            since: 1793640100000,
            endedAt: 1793640280000,
            rev: 4,
          },
        },
      ],
    },
  },
  'call-meeting-job': {
    ...base('fx-call-meeting-job', 'phone'),
    body: {
      kind: 'call',
      method: 'meeting:job',
      args: [{ id: 'job_k3m9xq', action: 'seen', rev: 3 }],
    },
  },
  'call-meeting-jobs': {
    ...base('fx-call-meeting-jobs', 'phone'),
    body: { kind: 'call', method: 'meeting:jobs', args: [] },
  },
  'result-meeting-jobs': {
    ...base('fx-result-meeting-jobs', 'mac'),
    body: {
      kind: 'result',
      for: 'fx-call-meeting-jobs',
      ok: true,
      result: {
        jobs: [
          {
            id: 'job_k3m9xq',
            question: 'What does one customer cost on Instagram compared with the newsletter?',
            state: 'working',
            since: 1793640000000,
            note: 'Still looking',
            rev: 2,
          },
        ],
      },
    },
  },
  'call-meeting-floor': {
    ...base('fx-call-meeting-floor', 'phone'),
    body: { kind: 'call', method: 'meeting:floor', args: [{ floor: 'hearing' }] },
  },
};
