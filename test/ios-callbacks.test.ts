import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The iPhone app's crash after allowing speech recognition (2026-11-01, ADR-070): under Swift 6,
 * a plain closure written in `@MainActor` code is main-actor isolated, and Swift checks that when
 * it runs. Apple's callbacks below aren't marked `@Sendable`, so the compiler lets such a closure
 * through, and iOS calls it on a background queue (`_dispatch_assert_queue_fail`). Each one's
 * closure must be `{ @Sendable ...` (or a handler made outside any actor, such as
 * `SystemCallback`'s), so it carries no actor.
 */
const UNSENDABLE_CALLBACKS = [
  'requestAuthorization',
  'requestRecordPermission',
  'installTap',
  'recognitionTask',
  'scheduleBuffer',
  'scheduleFile',
  'scheduleSegment',
  'requestGeometryUpdate',
  'requestAccess',
  'requestPersonalVoiceAuthorization',
];

function swiftFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return swiftFiles(p);
    return p.endsWith('.swift') ? [p] : [];
  });
}

describe('iOS callbacks that iOS calls off the main thread', () => {
  const roots = ['ios/Sources', 'ios/Packages/InLoopKit/Sources'];
  const call = new RegExp(`\\b(${UNSENDABLE_CALLBACKS.join('|')})\\b[^\\n]*?\\{(?!\\s*@Sendable)`);

  it('are @Sendable closures, never plain ones', () => {
    const offenders: string[] = [];
    for (const file of roots.flatMap(swiftFiles)) {
      readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (line.trim().startsWith('//')) return;
          if (call.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
    expect(offenders).toEqual([]);
  });

  it('catches the line that crashed', () => {
    expect(
      call.test('SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }'),
    ).toBe(true);
    expect(
      call.test('input.installTap(onBus: 0, bufferSize: 1024, format: f) { [weak self] b, _ in'),
    ).toBe(true);
    expect(
      call.test('input.installTap(onBus: 0, bufferSize: 1024, format: f) { @Sendable b, _ in'),
    ).toBe(false);
    expect(
      call.test('SystemCallback.value { done in SFSpeechRecognizer.requestAuthorization(done) }'),
    ).toBe(false);
  });
});
