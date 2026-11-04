import { parentPort } from 'node:worker_threads';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { type Engine, serveEngine } from '../../src/core/voice/kokoro.js';

/**
 * A stand-in for the Kokoro worker that keeps onnxruntime busy in the same way: a model made
 * of chained n×n matrix products, run on one thread, so a "sentence" is one native call that
 * takes as long as asked. `generate('<ms>')` runs it once, sized to take about that many
 * milliseconds on this machine. Loading times one small run to size the rest, then warms up with
 * one run (as `loadKokoro` does before it says it's ready) of `INLOOP_TEST_WARM_MS`, or a quick
 * one. Sizing by time, not by n, keeps the tests' timings true on a fast CI runner: at a fixed n,
 * GitHub's runner finished both sentences inside the 300 ms the harness waits, and the test failed.
 */

const varint = (n: number): number[] => {
  const out: number[] = [];
  while (n > 127) {
    out.push((n & 127) | 128);
    n >>>= 7;
  }
  out.push(n);
  return out;
};
const field = (no: number, bytes: number[]): number[] => [
  ...varint((no << 3) | 2),
  ...varint(bytes.length),
  ...bytes,
];
const num = (no: number, n: number): number[] => [...varint(no << 3), ...varint(n)];
const str = (no: number, s: string): number[] => field(no, [...Buffer.from(s)]);

/** An ONNX ModelProto, encoded by hand: `steps` MatMuls of an n×n input by another. */
export function matmulChain(steps: number): Uint8Array {
  // ValueInfoProto { name, type: TypeProto { tensor_type: { elem_type: FLOAT, shape: [n, n] } } }
  const dimN = field(1, str(2, 'n'));
  const square = (name: string) => [
    ...str(1, name),
    ...field(2, field(1, [...num(1, 1), ...field(2, [...dimN, ...dimN])])),
  ];
  const nodes: number[] = [];
  let prev = 'A';
  for (let i = 1; i <= steps; i++) {
    const out = i === steps ? 'Y' : `X${i}`;
    nodes.push(...field(1, [...str(1, prev), ...str(1, 'B'), ...str(2, out), ...str(4, 'MatMul')]));
    prev = out;
  }
  const graph = [
    ...nodes,
    ...str(2, 'busy'),
    ...field(11, square('A')),
    ...field(11, square('B')),
    ...field(12, square('Y')),
  ];
  return Uint8Array.from([...num(1, 7), ...field(7, graph), ...field(8, num(2, 13))]);
}

async function load(): Promise<Engine> {
  const session = await InferenceSession.create(matmulChain(8), {
    intraOpNumThreads: 1,
    interOpNumThreads: 1,
  });
  const run = async (n: number) => {
    const m = new Float32Array(n * n).fill(1 / n);
    const out = await session.run({
      A: new Tensor('float32', m, [n, n]),
      B: new Tensor('float32', m, [n, n]),
    });
    return (out.Y!.data as Float32Array).slice(0, 4);
  };
  // Matrix products grow with n³, so time a run and scale from it. The first runs carry the
  // session's start-up cost, which made one small probe look slow and every sentence too short
  // on GitHub's runner; so grow the probe until a run takes long enough to time warm.
  let probe = 128;
  let probeMs = 0;
  for (;;) {
    const t0 = performance.now();
    await run(probe);
    probeMs = performance.now() - t0;
    if (probeMs >= 40 || probe >= 2048) break;
    probe = Math.round(probe * 1.6);
  }
  probeMs = Math.max(probeMs, 0.5);
  const sizeFor = (ms: number) =>
    Math.max(64, Math.round(probe * Math.cbrt(Math.max(ms, 1) / probeMs)));
  const warmMs = Number(process.env.INLOOP_TEST_WARM_MS);
  await run(warmMs > 0 ? sizeFor(warmMs) : 64);
  return {
    generate: async (text) => ({ audio: await run(sizeFor(Number(text))), sampling_rate: 24000 }),
  };
}

if (parentPort) serveEngine(parentPort, load);
