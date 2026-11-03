import { execFile } from 'node:child_process';
import { describe, expect, it } from 'vitest';

/**
 * The background service died with "libc++abi: terminating due to uncaught exception of type
 * Napi::Error" (signal 6) when it quit, or gave up on a slow-loading voice worker, while the
 * worker was inside onnxruntime. These run a real onnxruntime session in a worker (a stand-in
 * model, `voice-exit/busy-worker.ts`) and quit a process mid-run, the way the service does.
 */

const quit = (how: string, env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; signal: string | null; out: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'test/voice-exit/quit.ts', how, '1500'],
      { env: { ...process.env, ...env }, timeout: 90_000 },
      (err, stdout, stderr) => {
        const e = err as (Error & { code?: number; signal?: string }) | null;
        resolve({
          code: e ? (e.code ?? null) : 0,
          signal: e?.signal ?? null,
          out: stdout + stderr,
        });
      },
    );
  });

describe('quitting while the voice worker is making a sentence', () => {
  it('waits for the sentence in progress, then exits cleanly', async () => {
    const r = await quit('stop');
    expect(r.out).not.toMatch(/Napi::Error|terminat/);
    expect(r).toMatchObject({ code: 0, signal: null });
    // The one in progress finished; the one waiting behind it was dropped.
    expect(r.out).toContain('[quit] made');
    expect(r.out).toContain('not made: the voice worker stopped');
  }, 60_000);

  it('gives up on a worker still warming up without ending it from outside', async () => {
    const r = await quit('slow-load', { INLOOP_TEST_WARM_MS: '5000' });
    expect(r.out).toContain('gave up: the voice worker took too long to load');
    expect(r.out).not.toMatch(/Napi::Error|terminat/);
    expect(r).toMatchObject({ code: 0, signal: null });
  }, 60_000);

  // The crash itself, for checking that the two above still reproduce the path they guard. Off
  // by default: each run leaves a crash report in ~/Library/Logs/DiagnosticReports.
  it.skipIf(process.env.INLOOP_TEST_REPRO_CRASH !== '1')(
    'crashes the way the service did when it exits under a run (the old quit)',
    async () => {
      const r = await quit('exit');
      expect(r.out).toMatch(/Napi::Error/);
      expect(r.signal).toBe('SIGABRT');
    },
    60_000,
  );
});
