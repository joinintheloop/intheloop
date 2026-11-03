import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The call's sounds (ADR-075) are made by one Swift file, kept in both apps: the Mac shell's
// executable target can't depend on the iPhone's InLoopKit package, so it has a copy. A sound
// tuned on one side and not the other would make the two apps sound different.
describe('call sounds', () => {
  it('the Mac and the iPhone make them from the same file', () => {
    const root = join(__dirname, '..');
    const mac = readFileSync(join(root, 'mac/Sources/InLoop/CallSound.swift'), 'utf8');
    const ios = readFileSync(
      join(root, 'ios/Packages/InLoopKit/Sources/InLoopKit/Voice/CallSound.swift'),
      'utf8',
    );
    expect(mac).toBe(ios);
  });

  it('the Mac plays them through the engine the echo canceller hears, never web audio', () => {
    const root = join(__dirname, '..');
    const voice = readFileSync(join(root, 'mac/Sources/InLoop/Voice.swift'), 'utf8');
    expect(voice).toMatch(/engine\.connect\(cuePlayer, to: engine\.mainMixerNode/);
    const renderer = readFileSync(join(root, 'src/app/renderer/src/Settings.tsx'), 'utf8');
    expect(renderer).not.toMatch(/AudioContext/);
  });
});
