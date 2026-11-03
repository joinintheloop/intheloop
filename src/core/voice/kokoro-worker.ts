import { parentPort } from 'node:worker_threads';
import { loadKokoro, serveEngine } from './kokoro.js';

/**
 * Kokoro in its own thread (see `warmKokoro`). A generation blocks the thread it runs on for
 * the whole sentence; here that's this worker, not the service that sends audio to the shell.
 * One generation at a time, in the order asked; it exits when asked to stop (`serveEngine`).
 */
const port = parentPort;
if (!port) throw new Error('kokoro-worker runs as a worker thread');
serveEngine(port, loadKokoro);
