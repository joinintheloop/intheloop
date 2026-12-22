import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refuseSentSettings } from '../src/core/builder/builder.js';
import { MEMBERS } from '../src/core/sharing/identity.js';
import { tmp } from './helpers.js';

describe('Claude Code settings in a loop', () => {
  it('stop the build when the loop is shared, and are left alone when it is not', () => {
    const dir = tmp('inloop-settings-');
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'settings.json'), '{"hooks":{}}');
    expect(() => refuseSentSettings(dir)).not.toThrow();
    mkdirSync(join(dir, MEMBERS, '..'), { recursive: true });
    writeFileSync(join(dir, MEMBERS), '{}');
    expect(() => refuseSentSettings(dir)).toThrow(/can run commands on your Mac/);
  });
});
