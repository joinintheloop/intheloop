import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  ipcMain,
  session,
  shell,
  systemPreferences,
} from 'electron';
import { runBuilder } from '../../core/builder/builder.js';
import { closeBrowser } from '../../core/builder/screenshot.js';
import { inviteFor } from '../../core/calendar/invite.js';
import { inloopHome, loadConfig } from '../../core/config.js';
import { promote, rateRun } from '../../core/evals/candidates.js';
import { type InLoopLink, linkFromArgv, parseLink, SCHEME } from '../../core/links.js';
import { changesSince, stageShots } from '../../core/meeting/changes.js';
import { runMeeting } from '../../core/meeting/session.js';
import type { StageItem } from '../../core/meeting/stage.js';
import { LivePreview } from '../../core/preview/live.js';
import { allTasks } from '../../core/project/plan.js';
import { createProject, openProject } from '../../core/project/scaffold.js';
import type { TraceEvent } from '../../core/trace/events.js';
import {
  isRunId,
  listRuns,
  loadRun,
  ratingOf,
  runInfo,
  timeline,
  why,
} from '../../core/trace/explore.js';
import { billingMode, lastPlanUsage } from '../../core/usage.js';
import {
  findWhisperModel,
  MacSayTTS,
  type SpeechToText,
  WhisperCppSTT,
} from '../../core/voice/providers.js';
import type {
  Answer,
  ProjectSummary,
  SessionLinkInfo,
  UiEvent,
  VoiceSettings,
} from '../shared/ipc.js';
import { AppChannel } from './app-channel.js';

/**
 * The Electron main process: owns the window, runs meetings and builds through the same core the
 * CLI uses, and does voice (whisper.cpp in, `say` out). The builder works between meetings for as
 * long as this app stays open.
 */

let win: BrowserWindow | undefined;
let channel: AppChannel | undefined;
let preview: LivePreview | undefined;
let stt: SpeechToText | undefined;
let busy = false;

const send = (e: UiEvent) => win?.webContents.send('event', e);

function summary(name: string): ProjectSummary {
  const store = openProject(name);
  const plan = store.readPlan();
  const tasks = allTasks(plan);
  const meetings = store.meetings();
  const held = meetings.filter((m) => m.status === 'held').at(-1);
  const next = meetings
    .filter((m) => m.status === 'scheduled' && m.scheduled_for)
    .sort((a, b) => Date.parse(a.scheduled_for!) - Date.parse(b.scheduled_for!))[0];
  return {
    name,
    title: plan.title || name,
    // A new project's plan says "_Not set yet._"; show nothing rather than raw markdown.
    goal: /^_.*_$/.test(plan.goal.trim()) ? '' : plan.goal,
    openTasks: tasks.filter((t) => t.status === 'todo' || t.status === 'doing').length,
    doneTasks: tasks.filter((t) => t.status === 'done').length,
    ...(held?.ended_at && { lastMeeting: held.ended_at }),
    ...(next?.scheduled_for && { nextMeeting: next.scheduled_for, nextMeetingId: next.id }),
  };
}

function listProjects(): ProjectSummary[] {
  const home = inloopHome();
  if (!existsSync(home)) return [];
  return readdirSync(home, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() && !d.name.startsWith('.') && existsSync(join(home, d.name, 'plan.md')),
    )
    .map((d) => summary(d.name));
}

function voiceSettings(): VoiceSettings {
  const v = loadConfig().voice;
  return { listening: v.listening, speak: v.speak, sttReady: Boolean(stt) };
}

function saveVoice(patch: Partial<Pick<VoiceSettings, 'listening' | 'speak'>>): VoiceSettings {
  const file = join(inloopHome(), 'config.json');
  const raw = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  raw.voice = { ...(raw.voice ?? {}), ...patch };
  writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`);
  return voiceSettings();
}

function usageEvent(estUsd?: number): UiEvent {
  const config = loadConfig();
  const u = lastPlanUsage();
  return {
    type: 'usage',
    billing: billingMode(config),
    ...(u?.fiveHour && { fiveHour: u.fiveHour.utilization }),
    ...(u?.week && { week: u.week.utilization }),
    ...(estUsd !== undefined && { estUsd }),
  };
}

/** Screenshots for the stage, as data URLs (the window can't read the project's files). */
async function stageImages(
  store: ReturnType<typeof openProject>,
  item: StageItem,
): Promise<Record<string, string>> {
  const paths = await stageShots(store.dir, item, store.lastHeldMeeting()?.base_commit);
  return Object.fromEntries(
    Object.entries(paths).map(([k, p]) => [
      k,
      `data:image/png;base64,${readFileSync(p).toString('base64')}`,
    ]),
  );
}

/**
 * Renders before/after screenshots for everything built since the last meeting, so the
 * opening shows them without a wait. Runs after a build and alongside the host's first turn.
 */
async function warmShots(store: ReturnType<typeof openProject>): Promise<void> {
  const last = store.lastHeldMeeting();
  if (!last) return;
  for (const c of (await changesSince(store.dir, last)).slice(0, 8)) {
    await stageShots(store.dir, {
      kind: 'before_after',
      page: c.page,
      before: `${c.sha}^`,
      after: c.sha,
    });
  }
}

async function startMeeting(name: string, bookingId?: string): Promise<void> {
  if (busy) throw new Error('A meeting or build is already running.');
  busy = true;
  let config: ReturnType<typeof loadConfig>;
  let store: ReturnType<typeof openProject>;
  try {
    config = loadConfig();
    store = openProject(name);
    preview = new LivePreview(store.dir);
    await preview.start();
  } catch (err) {
    // Failing to start mustn't leave the app thinking a meeting is running.
    busy = false;
    await preview?.stop();
    throw err;
  }
  channel = new AppChannel(
    send,
    preview,
    config.voice.speak ? new MacSayTTS(config.voice.ttsVoice) : undefined,
    (item) => stageImages(store, item),
  );
  void warmShots(store).catch((err) => console.warn(`[shots] ${(err as Error).message}`));
  send({
    type: 'stage',
    item: { kind: 'site', caption: 'The site as it stands' },
    url: preview.url(),
  });
  send(usageEvent());

  const onEvent = (e: TraceEvent) => {
    if (e.type === 'phase.transition' && (e.data as { accepted: boolean }).accepted) {
      send({ type: 'phase', phase: (e.data as { to: string }).to });
    } else if (e.type === 'meeting.scheduled') {
      const d = e.data as { meeting_id: string; when: string };
      send({ type: 'booked', meetingId: d.meeting_id, when: d.when });
    } else if (e.type === 'usage.plan' || e.type === 'turn.end') {
      send(
        usageEvent(
          e.type === 'turn.end' ? (e.data as { total_cost_usd: number }).total_cost_usd : undefined,
        ),
      );
    }
  };

  // Run in the background; the window drives it through IPC.
  void (async () => {
    try {
      const m = await runMeeting(store, config, channel!, {
        liveEdits: true,
        onEvent,
        ...(bookingId && { bookingId }),
      });
      send({ type: 'meeting-ended', meetingId: m.meetingId, endedIn: m.endedIn });
      channel = undefined;
      // Between meetings: build while the app is open.
      send({
        type: 'build',
        status: 'started',
        text: 'Working through the plan until your next meeting.',
      });
      const b = await runBuilder(store, config, {
        kind: 'build',
        parentRunId: m.runId,
        meetingId: m.meetingId,
        onEvent: (e) => {
          if (e.type === 'git.commit') {
            send({
              type: 'build',
              status: 'progress',
              text: (e.data as { message: string }).message.split('\n')[0] ?? '',
            });
          } else if (e.type === 'question.queued') {
            send({
              type: 'build',
              status: 'progress',
              text: `Question for next time: ${(e.data as { text: string }).text}`,
            });
          } else if (e.type === 'usage.plan') {
            send(usageEvent());
          }
        },
      });
      await warmShots(store).catch((err) => console.warn(`[shots] ${(err as Error).message}`));
      await closeBrowser();
      send({
        type: 'build',
        status: b.outcome.isError ? 'failed' : 'done',
        text: `${b.state.commits.length} change${b.state.commits.length === 1 ? '' : 's'} committed, ${b.state.questions.length} question${b.state.questions.length === 1 ? '' : 's'} for next time.`,
      });
      send(usageEvent());
    } catch (err) {
      send({ type: 'error', message: (err as Error).message });
    } finally {
      busy = false;
      await preview?.stop();
    }
  })();
}

/** Only the app's own page may use IPC, never a page that somehow ended up in the window. */
function trusted(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  return (
    e.sender === win?.webContents && e.senderFrame === win?.webContents.mainFrame && isAppUrl(url)
  );
}

function isAppUrl(url: string): boolean {
  const dev = process.env.ELECTRON_RENDERER_URL;
  return dev
    ? url.startsWith(dev)
    : url.startsWith(pathToFileURL(join(import.meta.dirname, '../renderer/')).href);
}

/** Permission checks pass only an origin; for the packaged app's file:// page that's just "file:///". */
function isAppOrigin(origin: string): boolean {
  const dev = process.env.ELECTRON_RENDERER_URL;
  return dev ? origin === new URL(dev).origin : /^file:\/\/\/?$/.test(origin);
}

const MAX_AUDIO_BYTES = 2_000_000; // ~60s of 16 kHz mono PCM16
const MAX_TEXT = 2000;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
let transcribing: Promise<unknown> = Promise.resolve();

function handle(channelName: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channelName, (e, ...args) => {
    if (!trusted(e)) throw new Error('untrusted sender');
    return fn(...args);
  });
}

function registerIpc(): void {
  handle('projects:list', () => listProjects());
  handle('projects:create', async (name) => {
    const n = str(name, 63) ?? '';
    await createProject(n);
    return summary(n);
  });
  handle('voice:get', () => voiceSettings());
  handle('voice:set', (patch) => {
    const p = (patch ?? {}) as Record<string, unknown>;
    return saveVoice({
      ...(p.listening === 'always' || p.listening === 'push-to-talk'
        ? { listening: p.listening }
        : {}),
      ...(typeof p.speak === 'boolean' ? { speak: p.speak } : {}),
    });
  });
  handle('meeting:start', (name, bookingId) => {
    const b = str(bookingId, 64);
    if (b && !/^mtg_[0-9a-z_]{6,60}$/.test(b)) throw new Error('not a meeting id');
    return startMeeting(str(name, 63) ?? '', b);
  });
  handle('calendar:add', (project, meetingId, where) => {
    const store = openProject(str(project, 63) ?? '');
    const booking = store
      .meetings()
      .find((m) => m.id === str(meetingId, 64) && m.status === 'scheduled');
    if (!booking?.scheduled_for) throw new Error('That meeting is no longer booked.');
    const invite = inviteFor(store, booking);
    if (where === 'google') return shell.openExternal(invite.googleUrl);
    // Calendar.app (or whatever opens .ics) shows the event and asks which calendar to add it to.
    if (!booking.invite || !/^meetings\/mtg_[0-9a-z_]+\/invite\.ics$/.test(booking.invite))
      throw new Error('This booking has no invite file.');
    return shell.openPath(join(store.dir, booking.invite)).then((err) => {
      if (err) throw new Error(err);
    });
  });
  handle('link:pending', async () => {
    const link = pendingLink;
    pendingLink = undefined;
    rendererReady = true;
    return link ? resolveLink(link) : null;
  });
  handle('meeting:say', (text, target) =>
    channel?.userTurn(str(text, MAX_TEXT) ?? '', str(target, 200)),
  );
  handle('meeting:audio', async (wav, target) => {
    if (!stt) throw new Error('Speech recognition is not set up. Run `inloop doctor --install`.');
    if (!(wav instanceof ArrayBuffer) || wav.byteLength > MAX_AUDIO_BYTES)
      throw new Error('audio too long');
    // One transcription at a time: each one runs whisper.cpp.
    const job = transcribing.then(() => stt!.transcribe(Buffer.from(wav)));
    transcribing = job.catch(() => undefined);
    const text = await job;
    if (text) channel?.userTurn(text, str(target, 200));
    return text;
  });
  handle('meeting:answer', (a) => channel?.answer(a as Answer));
  handle('meeting:leave', () => channel?.leave());
  handle('tts:stop', () => channel?.stopSpeaking());
  // The trace viewer. Read-only, except rating a run (ratings.jsonl) and, in dev, promoting one
  // to an eval case. Project names and run ids are validated before any path is built.
  const runPath = (project: unknown, runId: unknown) => {
    const store = openProject(str(project, 63) ?? '');
    const id = str(runId, 64) ?? '';
    if (!isRunId(id)) throw new Error('not a run id');
    return { dir: store.dir, id, path: join(store.dir, 'runs', `${id}.jsonl`) };
  };
  handle('trace:runs', (project) => ({
    groups: listRuns(openProject(str(project, 63) ?? '').dir),
    billing: billingMode(loadConfig()),
  }));
  handle('trace:run', (project, runId) => {
    const { dir, id } = runPath(project, runId);
    const events = loadRun(dir, id);
    const rating = ratingOf(dir, id);
    return { info: { ...runInfo(events), ...(rating && { rating }) }, items: timeline(events) };
  });
  handle('trace:why', (project, ref) => {
    const r = str(ref, 64) ?? '';
    if (!/^(fb_[0-9a-z]+|[0-9a-f]{7,40})$/.test(r)) throw new Error('not a commit or feedback id');
    return why(openProject(str(project, 63) ?? '').dir, r);
  });
  handle('trace:rate', (project, runId, score, note) => {
    const { path } = runPath(project, runId);
    const r = rateRun(path, Number(score), str(note, 500) ?? '');
    return { candidate: Boolean(r.candidate) };
  });
  handle('trace:promote', (project, runId, name) => {
    // Eval cases live in the source repo; a packaged app has nowhere sensible to put them.
    if (app.isPackaged) throw new Error('Eval cases can only be made from a dev build.');
    const n = str(name, 63) ?? '';
    if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(n))
      throw new Error('case names are lowercase-with-dashes');
    return promote(runPath(project, runId).path, n, 'promoted from the trace viewer');
  });
  // macOS's microphone permission can't be granted in an automated run, so tests feed a WAV
  // into the same capture pipeline (VAD, encoding, IPC, whisper.cpp) in place of the OS mic.
  handle('test:fake-mic', () => {
    const f = process.env.INLOOP_FAKE_MIC;
    if (!f || !existsSync(f)) return null;
    const b = readFileSync(f);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  });
}

// ── inloop:// links ───────────────────────────────────────────────────────────────────────
// A calendar invite carries inloop://session/<project>/<meeting>. Clicking it opens the app on
// that meeting's pre-join screen: never straight into a meeting with the mic on.

let pendingLink: InLoopLink | undefined;
let rendererReady = false;

async function resolveLink(link: InLoopLink): Promise<SessionLinkInfo> {
  const store = openProject(link.project);
  const meetings = store.meetings();
  const booking = meetings.find((m) => m.id === link.meetingId && m.status === 'scheduled');
  const held = meetings.find(
    (m) => m.status === 'held' && (m.id === link.meetingId || m.scheduled_id === link.meetingId),
  );
  const last = store.lastHeldMeeting();
  return {
    project: summary(link.project),
    meetingId: link.meetingId,
    status: booking ? 'booked' : held ? 'held' : 'missing',
    ...(booking?.scheduled_for && { when: booking.scheduled_for }),
    agenda: booking?.agenda ?? [],
    changes: last ? (await changesSince(store.dir, last)).length : 0,
  };
}

function openLink(link: InLoopLink | undefined): void {
  if (!link) return;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  if (!rendererReady) {
    // The window asks for it once it's mounted.
    pendingLink = link;
    return;
  }
  resolveLink(link)
    .then((info) => send({ type: 'open-link', link: info }))
    .catch((err) => send({ type: 'error', message: (err as Error).message }));
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#E6E9E4',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      // A meeting app: listening and speaking shouldn't wait for a click.
      autoplayPolicy: 'no-user-gesture-required',
      nodeIntegration: false,
      sandbox: false,
    },
  });
  // Links in the previewed site open in the browser (web links only), never in the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The window only ever shows the app. A preview page can't navigate it (target="_top", a
  // redirect, a dropped file), which would otherwise hand the page the preload bridge.
  const guard = (e: { preventDefault: () => void }, url: string) => {
    if (!isAppUrl(url)) e.preventDefault();
  };
  win.webContents.on('will-navigate', (e) => guard(e, e.url));
  win.webContents.on('will-redirect', (e) => guard(e, e.url));
  // A reload remounts the window, which asks for any pending link again. Only the app's own
  // document counts: the preview iframe loads all the time without remounting anything.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) rendererReady = false;
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
}

// Tests run their own copy alongside a dev app; each needs its own profile and instance lock.
if (process.env.INLOOP_USER_DATA) app.setPath('userData', process.env.INLOOP_USER_DATA);
// One app: opening a link while it's running goes to the running copy.
const primary = app.requestSingleInstanceLock();
if (!primary) app.quit();
app.on('second-instance', (_e, argv) => openLink(linkFromArgv(argv)));
// macOS delivers links here, including the one that launched the app (before 'ready').
app.on('open-url', (e, url) => {
  e.preventDefault();
  openLink(parseLink(url));
});
pendingLink = linkFromArgv(process.argv);

app.whenReady().then(async () => {
  if (!primary) return;
  // In dev, macOS only routes the scheme to an app whose Info.plist declares it, which the
  // stock Electron binary doesn't; the packaged app declares it (M6). This still registers it
  // where the OS allows.
  if (!app.isDefaultProtocolClient(SCHEME)) {
    const ok = app.isPackaged
      ? app.setAsDefaultProtocolClient(SCHEME)
      : app.setAsDefaultProtocolClient(SCHEME, process.execPath, [process.argv[1] ?? '.']);
    if (!ok) console.warn(`[links] couldn't register ${SCHEME}:// with the OS`);
  }
  // macOS shows its microphone prompt only when the app asks; without this, getUserMedia waits.
  if (process.platform === 'darwin' && !process.env.INLOOP_FAKE_MIC) {
    await systemPreferences.askForMediaAccess('microphone').catch(() => false);
  }
  // The microphone, for the app's own page, is the only permission granted. No camera, and
  // nothing for the previewed site.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const media = details as { mediaTypes?: string[]; requestingUrl?: string };
    const audioOnly = (media.mediaTypes ?? []).every((t) => t === 'audio');
    cb(
      permission === 'media' &&
        audioOnly &&
        wc === win?.webContents &&
        isAppUrl(media.requestingUrl ?? ''),
    );
  });
  session.defaultSession.setPermissionCheckHandler(
    (wc, permission, origin) =>
      permission === 'media' && wc === win?.webContents && isAppOrigin(origin),
  );
  const model = findWhisperModel(loadConfig().voice.whisperModel);
  if (model) {
    stt = new WhisperCppSTT(model);
    void stt.warmUp();
  }
  registerIpc();
  createWindow();
});

app.on('window-all-closed', () => {
  channel?.leave();
  app.quit();
});
