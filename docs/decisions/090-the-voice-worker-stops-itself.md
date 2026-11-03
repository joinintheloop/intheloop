# 090: The voice worker stops itself; nothing ends it from outside

- **Status:** accepted
- **Date:** 2026-11-01
- **Amends:** ADR-025 (Kokoro in a worker thread)

## Context
The Mac app's background service kept dying with `libc++abi: terminating due to uncaught exception of type Napi::Error:` and "The background service stopped by signal 6": at quit, during smoke runs, and once about a minute after start ("[kokoro] couldn't load: the voice worker took too long to load", then the abort). The crash reports in `~/Library/Logs/DiagnosticReports/node-*.ips` all fault on a worker thread, in `onnxruntime_binding.node`: `Napi::Error::ThrowAsJavaScriptException()` called from `Napi::InstanceWrap<InferenceSessionWrap>::InstanceMethodCallbackWrapper` (a `session.run` or `loadModel`, under `Environment::CheckImmediate`: onnxruntime-node 1.21 runs them synchronously inside `setImmediate`) or from `__napi_InitAll` (the binding loading).

That is node-addon-api's C++-exceptions mode: the wrapper catches an error and tries to throw it into JavaScript; when the environment is being torn down, `napi_throw` fails, so it throws a C++ `Napi::Error` instead, from inside the catch, which nothing catches. The environment is torn down when the worker is terminated from another thread: `worker.terminate()` (our ready deadline did this) or the process exiting with the worker still running (`process.exit` 1.5 s after the shell closed stdin). If the worker is inside one of those native calls at that moment, the process aborts. Reproduced on demand, both with the real model and through `stdio.ts` driven as the shell drives it (closing stdin while a voice preview's sentence was being made: 4 of 4 aborted).

## Options
- A. **The worker exits itself when asked.** A `stop` message; its handler calls `process.exit` inside the worker. Handlers run on the worker's thread, so never during a native call; the in-progress sentence finishes first (about a second). The quit awaits it.
- B. Keep terminating, but only between runs: the main thread tracks "busy" from the requests it sent. It can't see the native calls of a load, the binding loading, or a run the worker is about to start, so the window stays open.
- C. Run Kokoro in a child process instead of a worker, and kill it. A crash there wouldn't take the service down, but it's a bigger change (audio over a pipe, a second Node), and killing still loses the sentence.

## Choice
A. `serveEngine` in `kokoro.ts` is the worker's side of the protocol (`kokoro-worker.ts` is now a two-line entry). `workerEngine` never terminates a worker except as a last resort, 60 s after a `stop` it didn't answer. Giving up on a slow load sends `stop` and moves on (the worker leaves once its current native call returns). `stopKokoro()` stops every live worker, waits for them, and shuts the door: after it, `warmKokoro` refuses, because a preview still finishing built a new `KokoroTTS` whose warm-up started a fresh worker that the exit then cut off mid-load (seen while testing). `stdio.ts` quits through one `quit()`: shutdown, phone stop, `stopKokoro()` and at least 1.5 s, then `process.exit`; a 30 s timer is the backstop. `beforeExit` stops workers the same way for processes that run out of work.

The service's log lines now start with an ISO time, like the shell's, so a crash can be placed: `console.error` is wrapped in `stdio.ts`, and the worker's output is relayed a line at a time through it instead of piped raw.

## Why
- It removes the cause rather than catching symptoms: a C++ exception thrown during teardown can't be caught from JavaScript, so the only fix is not to tear down under a native call.
- Quitting waits at most about a second in practice, and the shell doesn't wait on the service anyway (it closes stdin and goes).
- `test/voice-exit.test.ts` drives a real onnxruntime session in a worker (a hand-encoded MatMul model, no download) and quits mid-run; with `INLOOP_TEST_REPRO_CRASH=1` it also shows the old exit aborting with `Napi::Error`, so the test keeps guarding the path it claims to.

## Not changed
- A sentence that times out after 20 s still runs to the end in the worker, and the queue starts the next one's 20 s while it does, so on a loaded Mac timeouts can cascade (seen in shell.log as several in a row). That costs speech (the Mac voice, or an empty sentence for the phone), not the service.
- The Electron build loads the model in its own process and isn't covered here.
