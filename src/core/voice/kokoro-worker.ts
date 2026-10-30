import { parentPort } from 'node:worker_threads';
import { type Engine, loadKokoro, type WorkerReply } from './kokoro.js';

/**
 * Kokoro in its own thread (see `warmKokoro`). A generation blocks the thread it runs on for
 * the whole sentence; here that's this worker, not the service that sends audio to the shell.
 * One generation at a time, in the order asked.
 */
const port = parentPort;
if (!port) throw new Error('kokoro-worker runs as a worker thread');
const send = (m: WorkerReply, transfer: ArrayBuffer[] = []) => port.postMessage(m, transfer);

let engine: Engine | undefined;
let queue: Promise<unknown> = loadKokoro().then(
  (e) => {
    engine = e;
    send({ type: 'ready' });
  },
  (err: Error) => send({ type: 'failed', message: err.message }),
);

port.on(
  'message',
  (m: { type: 'generate'; id: number; text: string; voice: string; speed?: number }) => {
    queue = queue.then(async () => {
      try {
        if (!engine) throw new Error('the voice model is not loaded');
        const { audio, sampling_rate } = await engine.generate(m.text, {
          voice: m.voice,
          ...(m.speed !== undefined && { speed: m.speed }),
        });
        // A copy that owns its buffer, so it can be handed over without copying again.
        const own = new Float32Array(audio);
        send({ type: 'audio', id: m.id, audio: own, rate: sampling_rate }, [
          own.buffer as ArrayBuffer,
        ]);
      } catch (err) {
        send({ type: 'error', id: m.id, message: (err as Error).message });
      }
    });
  },
);
