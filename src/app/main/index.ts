import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  session,
  shell,
  systemPreferences,
} from 'electron';
import { type InLoopLink, linkFromArgv, parseLink, SCHEME } from '../../core/links.js';
import type { WorkCopy } from '../../core/work/copy.js';
import { type CalendarTarget, InLoopService } from '../../service/service.js';
import type { CopySent, RecapSaved, UiEvent } from '../shared/ipc.js';

/**
 * The Electron shell: the window, permissions, links and OS hand-offs. Everything the app
 * actually does lives in `InLoopService` (src/service), which this process runs in-process and
 * which other shells reach over stdio. The builder works between meetings for as long as this
 * app stays open.
 */

let win: BrowserWindow | undefined;
let service: InLoopService | undefined;

const send = (e: UiEvent) => win?.webContents.send('event', e);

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

function handle(channelName: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channelName, (e, ...args) => {
    if (!trusted(e)) throw new Error('untrusted sender');
    return fn(...args);
  });
}

const SERVICE_METHODS = [
  'projects:list',
  'projects:calendar',
  'projects:starters',
  'pastwork:available',
  'pastwork:list',
  'pastwork:read',
  'pastwork:sources',
  'pastwork:ideas',
  'pastwork:add',
  'pastwork:log',
  'charter:get',
  'charter:set',
  'charter:drop',
  'visual:get',
  'visual:set',
  'starting:featured',
  'starting:review',
  'starting:start',
  'starting:cancel',
  'work:list',
  'projects:archive',
  'projects:restore',
  'projects:archived',
  'projects:before-delete',
  'projects:delete',
  'booking:move',
  'booking:cancel',
  'loop:detail',
  'work:library',
  'work:preview',
  'work:note',
  'work:exports',
  'work:export',
  'connectors:list',
  'voice:preview',
  'brain:get',
  'me:get',
  'me:set',
  'brain:set',
  'outer:view',
  'outer:dump',
  'outer:interview',
  'outer:decide',
  'outer:retry',
  'outer:dismiss',
  'brain:view',
  'brain:change',
  'moodboard:home',
  'moodboard:view',
  'moodboard:image',
  'moodboard:add',
  'moodboard:change',
  'moodboard:read',
  'meeting:speaking',
  'meeting:play',
  'projects:create',
  'voice:get',
  'voice:set',
  // More hosts (ADR-101): Settings › Who hosts.
  'hosts:get',
  'hosts:set',
  'hosts:use',
  'hosts:key',
  'hosts:test',
  'meeting:start',
  'meeting:say',
  'meeting:audio',
  'meeting:answer',
  'meeting:leave',
  'sample:start',
  'sample:leave',
  'sample:do',
  'sample:work',
  'tts:stop',
  'meeting:go',
  'build:retry',
  'meeting:page',
  'meeting:put-back',
  'meeting:job',
  'meeting:jobs',
  'meeting:floor',
  'trace:runs',
  'trace:run',
  'trace:why',
  'trace:rate',
  'trace:promote',
  'join:info',
  // Shared loops (ADR-091), a beta, and Settings › Beta.
  'sharing:account',
  'sharing:signin',
  'sharing:signin-cancel',
  'sharing:signout',
  'sharing:share',
  'sharing:invite',
  'sharing:joinable',
  'sharing:join',
  'sharing:takeover',
  'sharing:seen',
  'sharing:sync',
  'beta:get',
  'beta:set',
  'brainapp:get',
  'brainapp:set',
];

function registerIpc(): void {
  for (const m of SERVICE_METHODS) handle(m, (...args) => service!.call(m, args));
  /** Asks where a file the service made should go, and puts a copy there. */
  const saveCopyOf = async (made: {
    path: string;
    name: string;
  }): Promise<{ saved: string } | { cancelled: true }> => {
    const to = process.env.INLOOP_SAVE_TO
      ? join(process.env.INLOOP_SAVE_TO, made.name)
      : (
          await dialog.showSaveDialog(win!, {
            defaultPath: join(homedir(), 'Desktop', made.name),
          })
        ).filePath;
    if (!to) return { cancelled: true };
    // Copied beside the target, then renamed over it: a failed copy leaves any old file whole.
    const staged = `${to}.${process.pid}.tmp`;
    copyFileSync(made.path, staged);
    renameSync(staged, to);
    return { saved: to };
  };
  // Opening the invite is the shell's job: the service says what to open.
  handle('calendar:add', async (project, meetingId, where) => {
    const t = (await service!.call('calendar:target', [
      project,
      meetingId,
      where,
    ])) as CalendarTarget;
    if (t.kind === 'url') return shell.openExternal(t.value);
    const err = await shell.openPath(t.value);
    if (err) throw new Error(err);
  });
  // The recap picture (B31): the service makes it, the shell asks where to save a copy.
  handle('recap:save', async (project): Promise<RecapSaved> => {
    const made = (await service!.call('recap:make', [project])) as
      | { path: string; name: string }
      | { empty: true };
    if ('empty' in made) return made;
    return saveCopyOf(made);
  });
  // A copy of the work (ADR-150). This shell has no share menu, so both ways save it.
  handle('work:send', async (project, path): Promise<CopySent> => {
    const made = (await service!.call('work:copy', [project, path])) as WorkCopy;
    return { ...(await saveCopyOf(made)), ...(made.partial && { partial: true }) };
  });
  handle('link:pending', async () => {
    const link = pendingLink;
    pendingLink = undefined;
    rendererReady = true;
    return link ? service!.resolveLink(link) : null;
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
  service!
    .resolveLink(link)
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
  // Full screen has no traffic lights; the window drops the room it keeps for them (window.css).
  const fullScreen = (on: boolean) =>
    void win?.webContents.executeJavaScript(
      `document.documentElement.toggleAttribute('data-fullscreen', ${on})`,
    );
  win.on('enter-full-screen', () => fullScreen(true));
  win.on('leave-full-screen', () => fullScreen(false));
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
  // Only the packaged app claims inloop:// (its Info.plist declares it, M6). Registering the
  // stock dev Electron binary made it the system-wide handler, so links opened a bare Electron.
  if (app.isPackaged && !app.isDefaultProtocolClient(SCHEME)) {
    if (!app.setAsDefaultProtocolClient(SCHEME))
      console.warn(`[links] couldn't register ${SCHEME}:// with the OS`);
  }
  // macOS shows its microphone prompt only when the app asks; without this, getUserMedia waits.
  if (process.platform === 'darwin' && !process.env.INLOOP_FAKE_MIC) {
    await systemPreferences.askForMediaAccess('microphone').catch(() => false);
  }
  // The microphone, the camera for the local self-view, and reading the clipboard, for the app's
  // own page only.
  // Nothing for the previewed site. Video is shown locally and never sent or recorded.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const media = details as { mediaTypes?: string[]; requestingUrl?: string };
    const types = media.mediaTypes ?? [];
    // Reading the clipboard, for the app's own Paste buttons (the claude.ai step, ADR-064).
    if (permission === 'clipboard-read')
      return cb(wc === win?.webContents && isAppUrl(media.requestingUrl ?? ''));
    const ok =
      permission === 'media' &&
      types.every((t) => t === 'audio' || t === 'video') &&
      wc === win?.webContents &&
      isAppUrl(media.requestingUrl ?? '');
    if (!ok) return cb(false);
    // macOS asks only when the app does; without this, a camera request just waits.
    if (types.includes('video') && process.platform === 'darwin') {
      void systemPreferences
        .askForMediaAccess('camera')
        .then(cb)
        .catch(() => cb(false));
      return;
    }
    cb(true);
  });
  session.defaultSession.setPermissionCheckHandler(
    (wc, permission, origin) =>
      (permission === 'media' || permission === 'clipboard-read') &&
      wc === win?.webContents &&
      isAppOrigin(origin),
  );
  service = new InLoopService({ emit: send, allowPromote: !app.isPackaged });
  service.startMoodboards();
  service.startVisuals();
  service.repairInterrupted();
  service.startSharing();
  registerIpc();
  createWindow();
  // Builds the last run left unfinished, once the app has settled, as the Mac app's service does.
  if (process.env.INLOOP_RESUME_BUILDS !== '0') {
    service.scheduleLimitRetries();
    setTimeout(() => {
      void service?.resumeBuilds().catch((err: Error) => console.error(`[build] ${err.message}`));
    }, 8000);
  }
});

app.on('window-all-closed', () => {
  service?.shutdown();
  app.quit();
});
