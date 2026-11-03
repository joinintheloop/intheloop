import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConnectMac } from '../src/phone/cloud.js';
import { phoneJpeg } from '../src/phone/parity.js';
import { tmp } from './helpers.js';

describe('a snapshot a phone asks for through Connect (Codex review of #115)', () => {
  it("is written while the command that asked still holds the mailbox's queue", async () => {
    let written = 0;
    // The read runs on `queue`, which doesn't settle until it returns: the write can't wait on it.
    const self = {
      queue: new Promise(() => {}),
      asked: Promise.resolve(),
      lastPublish: new Map<string, number>(),
      now: () => 10_000,
      publish: async () => {
        written++;
        return 'doc';
      },
    };
    const done = ConnectMac.prototype.publishNow.call(self as never, { name: 'home' } as never);
    const settled = await Promise.race([
      done.then(() => true),
      new Promise((r) => setTimeout(() => r(false), 500)),
    ]);
    expect(settled).toBe(true);
    expect(written).toBe(1);
  });
});

describe.skipIf(process.platform !== 'darwin')('phone thumbnails (Codex review of #115)', () => {
  it('makes one thumb when two snapshots ask for it at once, and keeps it', async () => {
    const dir = tmp('thumb-');
    const src = join(dir, 'pic.jpg');
    copyFileSync(join('evals', 'cases', 'host-reacts-to-live-screen', 'welcome.jpg'), src);
    const out = join(dir, 'thumbs', 'pic-300.jpg');
    const [a, b] = await Promise.all([phoneJpeg(src, out, 300, 35), phoneJpeg(src, out, 300, 35)]);
    expect(a?.length).toBeGreaterThan(0);
    expect(b?.equals(a!)).toBe(true);
    expect(existsSync(out)).toBe(true);
  });
});
