import type { UiEvent } from '../../shared/ipc.js';

/**
 * Keeps every call into the Mac app's bridge (`window.inloop`) from waiting forever. Each call
 * gets a time limit that fits it (a Google export or a first voice download takes minutes; a
 * list takes a moment), and when the shell says the background service stopped, every call
 * still waiting on it fails at once instead of leaving a screen frozen (the shell's own answers,
 * like Restart, keep working). Calls that wait on the person
 * (a turn in a meeting, a permission prompt) have no limit: they end when the service does.
 *
 * It wraps the bridge object in place, so modules that read `window.inloop` before this runs
 * still go through it.
 */

export const SERVICE_LOST = "Lost the connection to In the Loop's background service.";
export const TIMED_OUT = "In the Loop's background service didn't answer in time. Try again.";

/** Most calls are reads and small writes. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Limits by bridge path (`media.devices` for `window.inloop.media.devices`). `null`: no limit,
 * because the call waits on the person or lasts as long as the meeting.
 */
const TIMEOUTS: Record<string, number | null> = {
  // The meeting: a turn returns when the host has taken it, leaving waits for the wrap-up.
  say: null,
  audio: null,
  answer: null,
  leave: null,
  playLine: null,
  // macOS permission prompts wait for the person.
  'media.allowMic': null,
  'media.preview': null,
  'media.checkSpeech': null,
  // The folder picker waits for the person too.
  'folders.choose': null,
  'folderStart.choose': null,
  // The first look can wait on macOS's "allow access" question (ADR-146).
  'folderStart.look': 2 * 60_000,
  // A save sheet waits for the person.
  saveRecap: null,
  sendCopy: null,
  // Installing Claude Code takes a minute or more, and signing in happens in the browser. The shell
  // gives up on each by itself (ClaudeSetup.swift: 5 and 10 minutes) and says why.
  'account.installClaudeCode': null,
  'account.signIn': null,
  // Long jobs.
  workExport: 5 * 60_000,
  previewClaudeVoice: 16 * 60_000, // the first use downloads the voice (kokoro.ts allows 15)
  startMeeting: 3 * 60_000, // pauses this project's build first
  createProject: 2 * 60_000,
  // Putting a loop away stops its build first, and tells a shared loop's other Mac (ADR-145).
  'loops.archive': 3 * 60_000,
  'loops.delete': 3 * 60_000,
  // Finding past work (ADR-064): reading is quick, Claude's summaries take a minute or two.
  'pastWork.list': 60_000,
  'pastWork.read': 5 * 60_000,
  'pastWork.ideas': 3 * 60_000,
  'pastWork.add': 2 * 60_000,
  // Reading takes up to a minute and Claude's draft up to three; the sheet has Cancel.
  'folderStart.read': 6 * 60_000,
  'folderStart.start': 2 * 60_000,
  connectors: 2 * 60_000,
  workPreview: 60_000,
  traceRuns: 60_000,
  traceRun: 60_000,
  traceWhy: 60_000,
  'account.setKey': 60_000, // checks the key with Anthropic
  // Shared loops (ADR-091): GitHub round trips, and a whole loop pushed or cloned.
  'sharing.signIn': 60_000,
  'sharing.joinable': 60_000,
  'sharing.invite': 60_000,
  'sharing.takeOver': 60_000,
  'sharing.share': 3 * 60_000,
  'sharing.sync': 3 * 60_000,
  'sharing.join': 5 * 60_000,
};

export function timeoutFor(path: string): number | null {
  return path in TIMEOUTS ? (TIMEOUTS[path] ?? null) : DEFAULT_TIMEOUT_MS;
}

/** Fire-and-forget parts of the bridge, and its event subscription: left as they are. */
const UNWRAPPED = new Set(['onEvent', 'nativeVoice', 'app.stashDrafts', 'fakeMic']);

/**
 * Calls the shell answers itself (its state and Restart, the account, audio devices), so they
 * still work, and Restart still restarts, while the service is gone.
 */
export function answeredByShell(path: string): boolean {
  return path.startsWith('app.') || path.startsWith('account.') || path.startsWith('media.');
}

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

type Bridge = { onEvent?: (fn: (e: UiEvent) => void) => () => void } & Record<string, unknown>;

export interface BridgeGuard {
  /** Fails every waiting call, and every new one until `reconnected`. */
  disconnect(): void;
  reconnected(): void;
  /** Calls still waiting (for tests). */
  pending(): number;
}

export function guardBridge(api: Bridge, timers: Timers = realTimers): BridgeGuard {
  let lost = false;
  const waiting = new Set<{ fail: (e: Error) => void }>();

  const wrap = (owner: Record<string, unknown>, key: string, path: string) => {
    const fn = owner[key] as (...a: unknown[]) => unknown;
    const local = answeredByShell(path);
    owner[key] = (...args: unknown[]) => {
      if (lost && !local) return Promise.reject(new Error(SERVICE_LOST));
      let result: unknown;
      try {
        result = fn.apply(owner, args);
      } catch (e) {
        return Promise.reject(e);
      }
      if (!result || typeof (result as Promise<unknown>).then !== 'function') return result;
      return new Promise((resolve, reject) => {
        let timer: unknown;
        const entry = {
          fail: (e: Error) => {
            settle();
            reject(e);
          },
        };
        const settle = () => {
          waiting.delete(entry);
          if (timer !== undefined) timers.clear(timer);
        };
        const ms = timeoutFor(path);
        if (ms !== null) timer = timers.set(() => entry.fail(new Error(TIMED_OUT)), ms);
        // The shell's own answers don't depend on the service, so losing it doesn't fail them.
        if (!local) waiting.add(entry);
        (result as Promise<unknown>).then(
          (v) => {
            settle();
            resolve(v);
          },
          (e) => {
            settle();
            reject(e);
          },
        );
      });
    };
  };

  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const key of Object.keys(obj)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (UNWRAPPED.has(path)) continue;
      const v = obj[key];
      if (typeof v === 'function') wrap(obj, key, path);
      else if (v && typeof v === 'object' && !prefix) walk(v as Record<string, unknown>, path);
    }
  };
  walk(api, '');

  const guard: BridgeGuard = {
    disconnect() {
      lost = true;
      for (const w of [...waiting]) w.fail(new Error(SERVICE_LOST));
    },
    reconnected() {
      lost = false;
    },
    pending: () => waiting.size,
  };
  api.onEvent?.((e) => {
    if (e.type !== 'service') return;
    if (e.state === 'running') guard.reconnected();
    else guard.disconnect();
  });
  return guard;
}

/**
 * The Mac app's bridge only. Electron's `window.inloop` comes through contextBridge, which
 * can't be changed, and its calls already fail when the main process goes.
 */
export function guardNativeBridge(api: unknown): BridgeGuard | undefined {
  const b = api as Bridge | undefined;
  if (!b?.nativeVoice) return undefined;
  try {
    return guardBridge(b);
  } catch {
    return undefined;
  }
}
