import { describe, expect, it, vi } from 'vitest';
import { Mic } from '../src/app/renderer/src/mic.js';

/**
 * The speech detector's turn accounting (Codex 17), on Electron's copy of it; Voice.swift does
 * the same. A turn is sent when it has at least 350 ms of voiced time, and the loud frames that
 * started it count toward that.
 */
const FRAME = 1024; // 64 ms at 16 kHz
const frame = (level: number) => new Float32Array(FRAME).fill(level);

function speak(loudFrames: number): number {
  const sent = vi.fn();
  const mic = new Mic(sent, () => {});
  const feed = (mic as unknown as { frame(f: Float32Array): void }).frame.bind(mic);
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  for (let i = 0; i < 20; i++) feed(frame(0.001)); // a quiet room
  for (let i = 0; i < loudFrames; i++) feed(frame(0.1));
  for (let i = 0; i < 20; i++) feed(frame(0.001)); // 900 ms of silence ends the turn
  return sent.mock.calls.length;
}

describe('speech onset counts toward a turn', () => {
  it('sends a short word of six loud frames (384 ms), which the old count dropped', () => {
    // Before: the two onset frames weren't counted, so this was 256 ms and discarded.
    expect(speak(6)).toBe(1);
  });

  it('still drops a blip', () => {
    expect(speak(3)).toBe(0);
  });
});
