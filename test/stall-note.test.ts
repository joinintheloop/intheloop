import { describe, expect, it } from 'vitest';
import type { Channel } from '../src/core/meeting/channels.js';
import { STALL_NOTE, stallNotes } from '../src/core/meeting/session.js';

/** B8: a dropped connection mid-meeting only showed "Thinking…". */
describe('stallNotes', () => {
  it('shows a note each time the host stalls, and nothing for other events', () => {
    const notes: { text: string; show?: boolean }[] = [];
    const channel = {
      note: (text: string, opts?: { show?: boolean }) => notes.push({ text, ...opts }),
    } as unknown as Channel;
    const on = stallNotes(channel);
    on({ type: 'transcript.line' });
    expect(notes).toEqual([]);
    on({ type: 'host.stall' });
    on({ type: 'host.stall' });
    expect(notes).toEqual([
      { text: STALL_NOTE, show: true },
      { text: STALL_NOTE, show: true },
    ]);
  });
});
