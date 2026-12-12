// Drives In the Loop for Chrome (light/) end to end in a real Chromium with the extension loaded, with this script
// standing in for Claude Code on the channel server's stdio:
//   empty state → a session appears → Point → click an element → note → Send
//   → the channel event Claude would read → reply with reload → the page reloads
//   → a permission request → Allow in the panel → drag a region, select text, hold ⌥ to talk.
// Free (no model). Screenshots go to scratch/lightshots/.
//
//   npx tsx scripts/light-smoke.ts           the test, page at 1280×800, panel at 390×760
//   npx tsx scripts/light-smoke.ts --store   the same, shot as Chrome shows it in a 1280×800
//                                            window (page 889 wide, panel 390) at 2x, into
//                                            scratch/lightshots-store/ for light-store-shots.ts
//   npx tsx scripts/light-smoke.ts --clip    the first half (point, say, change) at a person's
//                                            pace with a visible pointer, recorded into
//                                            scratch/lightclip/ for light-store-shots.ts --clip

import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const extension = join(root, 'light/extension');
const mode = process.argv.includes('--clip')
  ? 'clip'
  : process.argv.includes('--store')
    ? 'store'
    : 'test';
const clip = mode === 'clip';
const shots = join(
  root,
  { test: 'scratch/lightshots', store: 'scratch/lightshots-store', clip: 'scratch/lightclip' }[
    mode
  ],
);
// In the store and clip modes the page and the panel share a 1280×800 window, as in Chrome.
const pageSize = mode === 'test' ? { width: 1280, height: 800 } : { width: 889, height: 800 };
const panelSize = mode === 'test' ? { width: 390, height: 760 } : { width: 390, height: 800 };
// The clip stops after the change lands; this is how the run says it got there.
class ClipDone extends Error {}
// The real path: on macOS the temp folder is a symlink, and a source map written across it climbs
// out of the site's root.
const work = realpathSync(mkdtempSync(join(tmpdir(), 'inloop-light-smoke-')));
mkdirSync(shots, { recursive: true });
// The clip's recordings from an earlier run would only pile up.
if (clip) for (const f of readdirSync(shots)) if (f.endsWith('.webm')) rmSync(join(shots, f));

type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
const received: Message[] = [];
let failed = false;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`);
  if (!ok) failed = true;
};
// The extension API, as far as this script calls it inside the browser.
declare const chrome: {
  tabs: { query(q: { url: string }): Promise<{ id: number }[]> };
  windows: { create(o: Record<string, unknown>): Promise<unknown> };
};

// In the clip, time for a viewer to see each step; elsewhere nothing.
const beat = (ms: number) => (clip ? new Promise((r) => setTimeout(r, ms)) : undefined);
const typing = { delay: clip ? 45 : 0 };

const until = async <T>(
  what: string,
  probe: () => T | undefined | Promise<T | undefined>,
  ms = 10_000,
): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

// A page from a real React 19 dev build (bundled here with esbuild, with its source map inline),
// to check the pin says which file and line made the element.
mkdirSync(join(work, 'react/src'), { recursive: true });
writeFileSync(
  join(work, 'react/src/Hero.jsx'),
  `export function Hero() {
  return (
    <section className="hero">
      <h1>Fresh bread daily</h1>
      <button className="cta" type="button">
        Order now
      </button>
    </section>
  );
}
`,
);
writeFileSync(
  join(work, 'react/src/main.jsx'),
  `import { createRoot } from 'react-dom/client';
import { Hero } from './Hero.jsx';
createRoot(document.getElementById('root')).render(<Hero />);
`,
);
await build({
  entryPoints: [join(work, 'react/src/main.jsx')],
  outfile: join(work, 'react/main.js'),
  bundle: true,
  format: 'esm',
  jsx: 'automatic',
  jsxDev: true,
  sourcemap: 'inline',
  define: { 'process.env.NODE_ENV': '"development"' },
  nodePaths: [join(root, 'node_modules')],
  logLevel: 'silent',
});

// The project Claude works on: the demo page in a git repository, so Undo has something to undo.
const project = join(work, 'crumb');
mkdirSync(project);
const original = readFileSync(join(root, 'light/demo/index.html'), 'utf8');
writeFileSync(join(project, 'index.html'), original);
const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
git('init', '-q', '-b', 'main');
git('add', 'index.html');
git('-c', 'user.email=smoke@example.com', '-c', 'user.name=Smoke', 'commit', '-q', '-m', 'start');

// A claude.ai artifact, as the chat shows it: the chat page frames a sandboxed page on another
// origin (claudeusercontent.com there, localhost here), which renders the artifact in a sandboxed
// srcdoc frame of its own, with an opaque origin.
const ARTIFACT = `<!doctype html><style>body{font:16px system-ui;margin:24px;background:#fbf7f0}
.card{padding:20px;border-radius:14px;background:#fff;box-shadow:0 2px 10px #0002}
.buy{margin-top:12px;padding:6px 10px;border:1px solid #999;background:#eee}</style>
<div class="card"><h2>Sourdough subscription</h2><p>A loaf a week, on your step by seven.</p>
<button class="buy" type="button">Subscribe</button></div>`;
function artifactPage(path: string) {
  if (path === '/frame/') {
    return `<!doctype html><style>html,body,iframe{margin:0;border:0;width:100%;height:100%}</style>
<iframe sandbox="allow-scripts" srcdoc="${ARTIFACT.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></iframe>`;
  }
  const port = (site.address() as AddressInfo).port;
  return `<!doctype html><title>Sourdough subscription - Claude</title>
<style>body{margin:0;font:15px system-ui;display:grid;grid-template-columns:1fr 1fr;height:100vh}
.chat{padding:24px;background:#f4f1ea} iframe{border:0;width:100%;height:100%}</style>
<div class="chat"><p>Here's the subscription card.</p></div>
<iframe sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
  src="http://localhost:${port}/frame/"></iframe>`;
}

const site = createServer((req, res) => {
  // A request that fails, for what the page already knows (#198).
  if (req.url === '/api/broken') {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{}');
    return;
  }
  if (req.url === '/main.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(readFileSync(join(work, 'react/main.js')));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  if (req.url === '/artifact/' || req.url === '/frame/') {
    res.end(artifactPage(req.url));
    return;
  }
  if (req.url === '/react/') {
    res.end(
      '<!doctype html><title>Crumb</title><div id="root"></div><script type="module" src="/main.js"></script>',
    );
    return;
  }
  res.end(readFileSync(join(project, 'index.html')));
});
await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
const siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;

let channel: ChildProcessWithoutNullStreams | null = null;
const say = (message: Message) =>
  channel?.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

// Extensions need the full Chromium, not the headless shell. LOOP_CHROMIUM points at a build to
// use when Playwright's current one isn't downloaded (`npx playwright install chromium` gets it).
const context = await chromium
  .launchPersistentContext(join(work, 'profile'), {
    ...(process.env.LOOP_CHROMIUM
      ? { executablePath: process.env.LOOP_CHROMIUM }
      : { channel: 'chromium' }),
    headless: true,
    viewport: pageSize,
    deviceScaleFactor: mode === 'store' ? 2 : 1,
    ...(clip ? { recordVideo: { dir: shots, size: pageSize } } : {}),
    args: [
      ...(process.env.LOOP_CHROMIUM ? ['--headless=new'] : []),
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  })
  .catch((error) => {
    // No browser, no run: don't leave the work folder or the site behind.
    site.close();
    rmSync(work, { recursive: true, force: true });
    throw error;
  });

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const { EXTENSION_ID } = await import(join(root, 'light/server/channel.mjs'));
  check(
    extensionId === EXTENSION_ID,
    `the extension's ID is the one the server trusts (${extensionId})`,
  );

  if (clip) {
    // Headless Chromium draws no pointer, so the clip gets one: an arrow that follows the mouse.
    await context.addInitScript(() => {
      addEventListener('mousemove', (event) => {
        let arrow = document.getElementById('clip-pointer');
        if (!arrow) {
          arrow = document.createElement('div');
          arrow.id = 'clip-pointer';
          arrow.innerHTML =
            '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2l14 9-6 1.4L8 19z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
          arrow.style.cssText =
            'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;width:22px;height:22px';
          document.documentElement.append(arrow);
        }
        arrow.style.transform = `translate(${event.clientX - 3}px, ${event.clientY - 2}px)`;
      });
    });
  }
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(siteUrl);
  // The mouse glides to what it clicks in the clip, so a viewer can follow it.
  const glide = async (on: typeof page, selector: string) => {
    if (!clip) return;
    // One pointer on screen: the one in the window it's moving in.
    for (const other of context.pages()) {
      if (other !== on) {
        await other
          .evaluate(() => document.getElementById('clip-pointer')?.remove())
          .catch(() => {});
      }
    }
    const box = await on.locator(selector).first().boundingBox();
    if (box) await on.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
    await beat(250);
  };
  const tabId = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` });
    return tab?.id;
  }, siteUrl);

  // The panel opens as its own window here, so the site stays the visible tab of its window, as it
  // is beside a real side panel.
  const [panel] = await Promise.all([
    context.waitForEvent('page'),
    worker.evaluate(
      ({ id, width, height }) =>
        chrome.windows.create({
          url: `panel.html?tab=${id}&port=47900`,
          type: 'popup',
          width,
          height,
        }),
      // The recording sees the window less its title bar (32 px headless), so the clip's is taller.
      { id: tabId, width: panelSize.width, height: panelSize.height + (clip ? 32 : 0) },
    ),
  ]);
  await panel.setViewportSize(panelSize);
  await panel.waitForSelector('#empty:not([hidden])');
  await panel.screenshot({ path: join(shots, '1-no-session.png') });
  await page.screenshot({ path: join(shots, '1-no-session-page.png') });
  check(true, 'with no session, the panel says how to start one');
  await beat(1500);

  channel = spawn(process.execPath, [join(root, 'light/server/channel.mjs')], {
    env: {
      ...process.env,
      LOOP_STATE_DIR: join(work, 'state'),
      LOOP_CWD: project,
      // Its own port range, so a real session on this Mac is never part of the test.
      LOOP_PORT_FIRST: '47900',
      LOOP_RUN: 'smoke',
    },
  });
  createInterface({ input: channel.stdout }).on('line', (line) => received.push(JSON.parse(line)));
  channel.stderr.on('data', () => {});
  say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  await until('initialize', () => received.find((m) => m.id === 1));

  await panel.waitForSelector('#session:not([hidden])', { timeout: 12_000 });
  check((await panel.textContent('#session-name')) === 'crumb', 'the panel finds the session');
  await beat(1500);

  // Point at the button and say what's wrong with it.
  await glide(panel, '#point');
  await panel.click('#point');
  await page.bringToFront();
  // Something the page logs once In the Loop is watching: an error and a failed request (#198).
  await page.waitForTimeout(300);
  await page.evaluate(async () => {
    console.error('smoke: the menu failed to load');
    await fetch('/api/broken').catch(() => {});
  });
  if (clip) {
    // Over the headline on the way, so the outline shows it follows the pointer.
    await glide(page, 'h1');
    await beat(500);
  }
  await glide(page, '.cta');
  await page.hover('.cta');
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(shots, '2-pointing.png') });
  await beat(500);
  await page.click('.cta');
  await page.waitForTimeout(150);
  await page.keyboard.type('Too small and grey. Make it bigger, and green.', typing);
  await page.screenshot({ path: join(shots, '3-note.png') });
  await panel.screenshot({ path: join(shots, '3-note-panel.png') });
  await beat(600);
  await page.keyboard.press('Enter');
  await panel.waitForSelector('#pins li');
  check(true, 'a click and a note become pin 1 in the panel');

  // A click while the pin's picture is being taken is swallowed, so keep clicking until it lands.
  const pinCount = () => panel.locator('#pins li').count();
  for (let attempt = 0; attempt < 6 && (await pinCount()) < 2; attempt++) {
    await page.waitForTimeout(700);
    await glide(page, 'h1');
    await page.click('h1');
    await page.waitForTimeout(150);
    await page.keyboard.type('Shorter headline', typing);
    await beat(400);
    await page.keyboard.press('Enter');
    for (let i = 0; i < 10 && (await pinCount()) < 2; i++) await page.waitForTimeout(150);
  }
  await until('two pins', async () => (await pinCount()) === 2);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, '4-pinned.png') });
  await beat(800);
  if (clip) {
    await glide(panel, '#note');
    await panel.click('#note');
    await panel.keyboard.type('Keep the warm colours.', typing);
  } else {
    await panel.fill('#note', 'Keep the warm colours.');
  }
  check(
    /1 console error, 1 failed request and a phone-width picture/.test(
      (await panel.textContent('#extras')) ?? '',
    ),
    'the panel says the error, the failed request and the phone picture go with the pins',
  );
  await panel.screenshot({ path: join(shots, '5-ready-to-send.png') });
  await beat(600);
  await glide(panel, '#send');
  await panel.click('#send');

  const event = await until('the channel event', () =>
    received.find((m) => m.method === 'notifications/claude/channel'),
  );
  const content = String(event.params?.content);
  console.log(content.replace(/^/gm, '      '));
  check(
    content.includes('Note: Too small and grey. Make it bigger, and green.'),
    'the note arrives',
  );
  check(/Selector: .*button\.cta/.test(content), 'with the element it was pinned to');
  check(content.includes('Note: Keep the warm colours.'), 'and the overall note');
  const shot = /Screenshot: (.+)/.exec(content)?.[1];
  check(shot && existsSync(shot), 'and a screenshot Claude can read');
  if (shot) {
    copyFileSync(shot, join(shots, '6-what-claude-sees.jpg'));
  }
  check(
    content.includes('- smoke: the menu failed to load') &&
      content.includes('- GET /api/broken → 500'),
    "with the page's console error and failed request",
  );
  const phone = /Phone screenshot \(390 wide[^)]*\): (.+)/.exec(content)?.[1];
  check(phone && existsSync(phone), 'and a phone-width picture');
  if (phone) copyFileSync(phone, join(shots, '6-what-claude-sees-phone.jpg'));
  check(
    (await page.evaluate(() => document.querySelector('loop-ui') !== null)) &&
      (await page.locator('iframe').count()) === 0,
    'the phone frame is gone from the page afterwards',
  );
  await panel.waitForSelector('#status:not([hidden])');

  // Claude asks to run something; the person allows it from the panel.
  say({
    method: 'notifications/claude/channel/permission_request',
    params: {
      request_id: 'abcde',
      tool_name: 'Edit',
      description: 'Edit src/Hero.tsx',
      input_preview: '{"file_path":"src/Hero.tsx"}',
    },
  });
  await panel.waitForSelector('.ask .allow');
  // Let the card finish fading in: the store picture is made from this shot.
  await panel.waitForTimeout(600);
  await panel.screenshot({ path: join(shots, '7-permission.png') });
  await page.screenshot({ path: join(shots, '7-permission-page.png') });
  await beat(900);
  await glide(panel, '.ask .allow');
  await panel.click('.ask .allow');
  const verdict = await until('the verdict', () =>
    received.find((m) => m.method === 'notifications/claude/channel/permission'),
  );
  check(
    verdict.params?.request_id === 'abcde' && verdict.params?.behavior === 'allow',
    'Allow in the panel reaches Claude Code',
  );

  // Claude makes the change and replies, asking for a reload.
  await page.evaluate(() => {
    (window as unknown as { stale: boolean }).stale = true;
  });
  const changed = original
    .replace(
      /\.cta \{[^}]*\}/,
      '.cta { padding: 12px 22px; border: 0; border-radius: 999px; background: #2f6f62; color: #fff; font-size: 17px; font-weight: 600; }',
    )
    .replace('Fresh bread, on your step by seven.', 'Fresh bread by seven.');
  await beat(1500);
  writeFileSync(join(project, 'index.html'), changed);
  say({
    id: 2,
    method: 'tools/call',
    params: {
      name: 'reply',
      arguments: {
        text: 'The button is green and bigger now, and the headline is shorter.',
        reload: true,
      },
    },
  });
  await panel.waitForSelector('.msg.claude');
  await until('the reload', () =>
    page.evaluate(() => !(window as unknown as { stale?: boolean }).stale).catch(() => false),
  );
  check(true, "Claude's reply shows in the panel and the page reloads");
  await panel.waitForSelector('#status', { state: 'hidden' });
  // Under the reply: the page before and after, the file it changed, and Undo.
  await panel.waitForFunction(
    () => document.querySelectorAll('.change img[src]').length === 2,
    undefined,
    { timeout: 15_000 },
  );
  check(
    (await panel.textContent('.change .files')) === 'Changed index.html',
    'the reply shows a before and after picture and the file that changed',
  );
  await panel.waitForTimeout(400);
  await panel.screenshot({ path: join(shots, '8-reply.png') });
  await page.screenshot({ path: join(shots, '8-reply-page.png') });
  if (clip) {
    // Rest the pointer on the new button, and hold on the result.
    await glide(page, '.cta');
    await beat(3500);
    // Which recording is which, for light-store-shots.ts --clip to join them side by side. Both
    // end when the browser closes, so the difference in length is when the panel's started.
    writeFileSync(
      join(shots, 'videos.json'),
      JSON.stringify({ page: await page.video()?.path(), panel: await panel.video()?.path() }),
    );
    throw new ClipDone();
  }

  // The thread must sit still between scans: the same nodes, not rebuilt copies.
  await panel.evaluate(() => {
    (document.querySelector('.msg.claude') as HTMLElement).dataset.kept = 'yes';
  });
  await panel.waitForTimeout(4500);
  check(
    await panel.evaluate(
      () => (document.querySelector('.msg.claude') as HTMLElement | null)?.dataset.kept === 'yes',
    ),
    "the thread isn't rebuilt while nothing changes",
  );

  // Undo is refused, with a clear message, when the file changed again since: it would lose that.
  writeFileSync(join(project, 'index.html'), changed.replace('Fresh bread by seven.', 'Bread.'));
  await panel.click('.change .undo');
  await panel.waitForSelector('#error:not([hidden])');
  const refusal = (await panel.textContent('#error')) ?? '';
  check(
    /index\.html changed again since/.test(refusal) &&
      readFileSync(join(project, 'index.html'), 'utf8').includes('Bread.') &&
      !received.some((m) => (m.params?.meta as { kind?: string } | undefined)?.kind === 'undo'),
    'Undo is refused, and says why, when the file changed again since',
  );
  await panel.screenshot({ path: join(shots, '12-undo-refused.png') });
  writeFileSync(join(project, 'index.html'), changed);

  // Undo puts the file back, tells Claude, and the page shows the old version again.
  await page.evaluate(() => {
    (window as unknown as { stale: boolean }).stale = true;
  });
  await panel.click('.change .undo');
  await until('the file put back', () =>
    readFileSync(join(project, 'index.html'), 'utf8') === original ? true : undefined,
  );
  await until('the reload after Undo', () =>
    page.evaluate(() => !(window as unknown as { stale?: boolean }).stale).catch(() => false),
  );
  await panel.waitForSelector('.change .files:text-matches("^Undone")');
  check(
    received.some((m) => (m.params?.meta as { kind?: string } | undefined)?.kind === 'undo'),
    'Undo puts the file back, reloads the page and tells Claude',
  );
  await panel.screenshot({ path: join(shots, '11-undone.png') });

  // Claude Code's hooks say when Claude works, including on a prompt typed in the terminal.
  const hook = (state: 'busy' | 'idle', input: Record<string, unknown>) =>
    new Promise((done) => {
      const child = spawn(process.execPath, [join(root, 'light/bin/hook.mjs'), state], {
        env: { ...process.env, LOOP_RUN: 'smoke', LOOP_STATE_DIR: join(work, 'state') },
      });
      child.stdin.end(JSON.stringify(input));
      child.on('exit', done);
    });
  await hook('idle', { hook_event_name: 'Stop' });
  await hook('busy', { hook_event_name: 'UserPromptSubmit', prompt: 'Add a footer' });
  await panel.waitForSelector('#status:not([hidden])');
  check(
    (await panel.textContent('#status-text')) === 'Claude is working in the terminal',
    'work started in the terminal shows in the panel',
  );
  await panel.screenshot({ path: join(shots, '10-working-in-terminal.png') });
  await page.screenshot({ path: join(shots, '10-working-page.png') });
  await hook('idle', { hook_event_name: 'Stop' });
  await panel.waitForSelector('#status', { state: 'hidden' });
  check(true, 'and the panel goes quiet when the turn ends');

  // On a React dev build, the pin says which file and line made the element.
  await page.goto(`${siteUrl}react/`);
  await page.waitForSelector('.cta');
  await panel.click('#point');
  await page.bringToFront();
  await page.click('.cta');
  await page.waitForTimeout(150);
  await page.keyboard.type('Say "Order for pickup"');
  await page.keyboard.press('Enter');
  await panel.waitForSelector('#pins .file');
  check(
    (await panel.textContent('#pins .file')) === 'src/Hero.jsx:5',
    'a pin on a React dev build shows the file and line it comes from',
  );
  await panel.screenshot({ path: join(shots, '9-which-file.png') });
  await page.screenshot({ path: join(shots, '9-which-file-page.png') });
  await page.waitForTimeout(700);
  await panel.click('#send');
  const feedbacks = () =>
    received.filter(
      (m) =>
        m.method === 'notifications/claude/channel' &&
        (m.params?.meta as { kind?: string } | undefined)?.kind === 'feedback',
    );
  const sourced = await until('the second feedback', () => feedbacks()[1]);
  const sourcedText = String(sourced.params?.content);
  check(
    /Source: \S*src\/Hero\.jsx:5:7 \(from the React dev build\)/.test(sourcedText),
    'and Claude gets the file and line',
  );
  check(
    await page.evaluate(() => document.querySelectorAll('[data-loop-probe]').length === 0),
    'the lookup leaves no mark on the page',
  );

  // With the reload box off, a reply that asks for a reload says to reload by hand, and the page
  // stays as it is.
  await panel.uncheck('#reload');
  await page.evaluate(() => {
    (window as unknown as { stale: boolean }).stale = true;
  });
  say({
    id: 3,
    method: 'tools/call',
    params: {
      name: 'reply',
      arguments: { text: 'The button says Order for pickup now.', reload: true },
    },
  });
  await panel.waitForSelector('.msg.claude .reload-hint');
  await page.waitForTimeout(1500);
  check(
    (await panel.textContent('.msg.claude .reload-hint')) === 'Reload the page to see it.' &&
      (await panel.locator('.msg.claude .reload-hint').count()) === 1 &&
      (await page.evaluate(() => (window as unknown as { stale?: boolean }).stale === true)),
    'with the reload box off, the reply says to reload and the page is left alone',
  );
  await panel.screenshot({ path: join(shots, '16-reload-skipped.png') });
  await panel.check('#reload');

  // More ways to point (#192): drag a region, select text before pressing Point, and hold ⌥ in
  // the note to say it. Chromium here has no speech service, so the panel gets a stand-in
  // recognizer that "hears" two words; the first hold, before the microphone is allowed, opens
  // the window that asks for it.
  await panel.click('#point');
  await page.bringToFront();
  const hero = await page.locator('section.hero').boundingBox();
  if (!hero) throw new Error('no hero section');
  await page.mouse.move(hero.x + 4, hero.y + 4);
  await page.mouse.down();
  for (let step = 1; step <= 6; step++) {
    await page.mouse.move(
      hero.x + (hero.width * step) / 6 - 4,
      hero.y + (hero.height * step) / 6 - 4,
    );
  }
  await page.screenshot({ path: join(shots, '17-drag-region.png') });
  await page.mouse.up();
  await page.waitForTimeout(150);
  await page.keyboard.type('Too crowded, give it room. ');
  const micTab = context.waitForEvent('page', { timeout: 5000 }).catch(() => null);
  await page.keyboard.down('Alt');
  await page.waitForTimeout(500);
  await page.keyboard.up('Alt');
  const asked = await micTab;
  check(
    asked?.url().endsWith('/mic.html'),
    'holding ⌥ before the microphone is allowed opens the window that asks for it',
  );
  if (asked) {
    await asked.setViewportSize({ width: 900, height: 600 });
    await asked.screenshot({ path: join(shots, '18-mic-ask.png') });
    await asked.close();
  }
  // A string, not a function: tsx would wrap a class in a helper the page doesn't have.
  await panel.evaluate(`
    Object.defineProperty(navigator, 'permissions', {
      value: {
        query: async () => {
          await new Promise((r) => setTimeout(r, window.loopMicDelay ?? 0));
          return { state: 'granted' };
        },
      },
    });
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() {
        window.loopStarts = (window.loopStarts ?? 0) + 1;
        setTimeout(() => this.onresult?.({ results: [[{ transcript: 'and make' }]] }), 60);
        setTimeout(() => this.onresult?.({
          results: [[{ transcript: 'and make' }], [{ transcript: ' it rounder' }]],
        }), 160);
      }
      stop() { setTimeout(() => this.onend?.(), 30); }
      abort() {}
    };
  `);
  await page.bringToFront();
  await page.keyboard.down('Alt');
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(shots, '19-listening.png') });
  await page.keyboard.up('Alt');
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await until('the region pin', async () => (await panel.locator('#pins li').count()) === 1);
  check(
    ((await panel.textContent('#pins li .what')) ?? '').startsWith('Region '),
    'a drag pins a region',
  );
  check(
    (await panel.inputValue('#pins li input')) === 'Too crowded, give it room. and make it rounder',
    'holding ⌥ adds what was said to what was typed',
  );
  await page.waitForTimeout(700);
  // Text selected first, then Point: the note opens on the words.
  await panel.click('#point');
  await page.evaluate(() => {
    const h1 = document.querySelector('h1');
    const text = h1?.firstChild;
    if (!text) return;
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 11);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  });
  await panel.click('#point');
  await page.bringToFront();
  await page.waitForTimeout(200);
  await page.keyboard.type('Say loaves');
  // Let go of ⌥ while the panel is still checking the microphone: it must never start listening.
  const starts = await panel.evaluate('window.loopStarts ?? 0');
  await panel.evaluate('window.loopMicDelay = 600');
  await page.keyboard.down('Alt');
  await page.waitForTimeout(350);
  await page.keyboard.up('Alt');
  await page.waitForTimeout(1000);
  check(
    (await panel.evaluate('window.loopStarts ?? 0')) === starts,
    'letting go of ⌥ before listening starts never opens the microphone',
  );
  await panel.evaluate('window.loopMicDelay = 0');
  await page.screenshot({ path: join(shots, '20-selected-text.png') });
  await page.keyboard.press('Enter');
  await until('the text pin', async () => (await panel.locator('#pins li').count()) === 2);
  check(
    (await panel.textContent('#pins li:nth-child(2) .what')) === '“bread”',
    'text selected before Point becomes a pin on those words',
  );
  await page.waitForTimeout(700);
  await panel.screenshot({ path: join(shots, '21-more-ways-panel.png') });
  await panel.click('#send');
  const moreWays = String(
    (await until('the third feedback', () => feedbacks()[2])).params?.content,
  );
  console.log(moreWays.replace(/^/gm, '      '));
  check(
    /Region: an area the person drew/.test(moreWays) &&
      /Covers: .*h1 "Fresh bread daily"/.test(moreWays),
    'Claude gets the region and what it covers',
  );
  check(
    moreWays.includes('Selected text: "bread"') && moreWays.includes('Note: Say loaves'),
    'and the selected words with their note',
  );

  // A claude.ai artifact: the element sits two sandboxed frames down, the inner one with an opaque
  // origin. Pointing reaches it, the pin and the picture work, and Claude is told the frame.
  await page.goto(`${siteUrl}artifact/`);
  const artifact = page.frameLocator('iframe').frameLocator('iframe');
  await artifact.locator('.buy').waitFor();
  await panel.click('#point');
  await page.bringToFront();
  await page.mouse.move(100, 100);
  await artifact.locator('h2').hover();
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(shots, '13-artifact-pointing.png') });
  // The chat page's own picker outlined the chat column on the way in; it must have let go.
  const chatPixel = async () => {
    const png = await page.screenshot({ clip: { x: 300, y: 400, width: 1, height: 1 } });
    return panel.evaluate(
      async (data) => {
        const image = await createImageBitmap(await (await fetch(data)).blob());
        const canvas = new OffscreenCanvas(1, 1);
        const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(',');
      },
      `data:image/png;base64,${png.toString('base64')}`,
    );
  };
  await page.mouse.move(300, 400);
  await page.waitForTimeout(150);
  const outlined = await chatPixel();
  await artifact.locator('h2').hover();
  await page.waitForTimeout(300);
  check(
    outlined !== '244,241,234' && (await chatPixel()) === '244,241,234',
    'only the element under the pointer is outlined, not the chat around the artifact too',
  );
  check(
    await page.evaluate(() => document.querySelector('loop-ui') !== null),
    'on an artifact, the chat page has the picker too',
  );
  await artifact.locator('.buy').click();
  await page.waitForTimeout(150);
  await page.keyboard.type('Make Subscribe the main button: filled, bigger.');
  await page.screenshot({ path: join(shots, '13-artifact-note.png') });
  await page.keyboard.press('Enter');
  await panel.waitForSelector('#pins li', { timeout: 5000 });
  check(true, 'a click on an element inside the artifact becomes a pin');
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(shots, '14-artifact-pinned.png') });
  await panel.screenshot({ path: join(shots, '14-artifact-panel.png') });
  await panel.click('#send');
  const fromArtifact = String(
    (await until('the artifact feedback', () => feedbacks()[3])).params?.content,
  );
  console.log(fromArtifact.replace(/^/gm, '      '));
  check(/Selector: .*button\.buy/.test(fromArtifact), 'Claude gets the element in the artifact');
  check(
    fromArtifact.includes('Frame: about:srcdoc inside http://localhost:') &&
      fromArtifact.includes(' in that frame\n'),
    'and is told which frame it sits in, and that the box is measured in it',
  );
  const artifactShot = /Screenshot: (.+)/.exec(fromArtifact)?.[1];
  check(artifactShot && existsSync(artifactShot), 'and the picture of the artifact');
  if (artifactShot) copyFileSync(artifactShot, join(shots, '15-artifact-what-claude-sees.jpg'));

  // The morning review (#195): a review of yesterday's sessions waiting for this project shows
  // under the top bar, opens as a page, and Keep puts the proposed line in CLAUDE.md.
  if (mode === 'test') {
    const reviewDir = join(work, 'state', 'reviews', project.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(reviewDir, { recursive: true });
    const today = new Date().toLocaleDateString('en-CA');
    const item = (id: string, kind: string, wrong: string, prompt: string, proposal: unknown) => ({
      id,
      kind,
      wrong,
      prompt,
      proposal,
      count: 1,
      retries: 0,
      sessions: 1,
      at: Date.now() - 3_600_000,
      session: 's',
      mark: null,
    });
    writeFileSync(
      join(reviewDir, `${today}.json`),
      JSON.stringify({
        version: 1,
        cwd: project,
        date: today,
        since: Date.now() - 86_400_000,
        until: Date.now(),
        sessions: 3,
        prompts: 14,
        asked: true,
        items: [
          item(
            '1',
            'correction',
            'Claude changed the headline colour when you meant the button under it.',
            'Make the call to action stand out more',
            {
              kind: 'claude-md',
              text: 'The call to action is the `.cta` button, not the hero headline: change the headline only when asked by name.',
            },
          ),
          item(
            '2',
            'tool-error',
            '`npm test` failed three times on a missing vitest, and Claude retried it each time.',
            'Fix the footer links',
            {
              kind: 'test',
              text: 'A check that `npm install` has run before the tests: fails with "run npm install" when node_modules is missing.',
            },
          ),
          item(
            '3',
            'permission',
            'Bash was stopped: you said no to `rm -rf dist`.',
            'Clean up the build',
            null,
          ),
        ],
      }),
    );
    await panel.reload();
    await panel.waitForSelector('#review:not([hidden])', { timeout: 12_000 });
    check(
      (await panel.textContent('#review-text'))?.includes('2 proposals'),
      'the panel names the morning review and how many proposals wait',
    );
    await panel.screenshot({ path: join(shots, '16-review-in-panel.png') });
    const [reviewPage] = await Promise.all([context.waitForEvent('page'), panel.click('#review')]);
    await reviewPage.setViewportSize({ width: 1280, height: 900 });
    await reviewPage.waitForSelector('.item');
    await reviewPage.screenshot({ path: join(shots, '17-review.png'), fullPage: true });
    check((await reviewPage.locator('.item').count()) === 3, 'the review page lists each item');
    await reviewPage.locator('.item').first().getByRole('button', { name: 'Keep' }).click();
    await reviewPage.waitForSelector('.item .state');
    const md = readFileSync(join(project, 'CLAUDE.md'), 'utf8');
    check(
      md.includes('- The call to action is the `.cta` button'),
      'Keep adds the line to CLAUDE.md',
    );
    await reviewPage.locator('.item').nth(1).getByRole('button', { name: 'Adjust' }).click();
    await reviewPage.setViewportSize({ width: 390, height: 844 });
    await reviewPage.screenshot({ path: join(shots, '18-review-phone-width.png'), fullPage: true });
    await reviewPage.locator('.item').first().getByRole('button', { name: 'Undo' }).click();
    await reviewPage.locator('.item').first().getByRole('button', { name: 'Keep' }).waitFor();
    check(
      !readFileSync(join(project, 'CLAUDE.md'), 'utf8').includes('.cta'),
      'Undo takes the line back out',
    );
    await reviewPage.close();
  }

  // Later (#196): a note sent as Later waits in the queue (this session's hooks never report
  // idle, so it doesn't start on its own), the bar under the top bar says so, and the list shows
  // it beside one that ran while the person was away, with its before and after.
  {
    const later = await import(join(root, 'light/server/later.mjs'));
    const stateDir = join(work, 'state');
    const pixels = readFileSync(join(shots, '8-reply.png')).toString('base64');
    const { item } = later.add(stateDir, project, {
      note: 'Give the menu a calmer heading',
      url: 'http://localhost/',
      before: `data:image/png;base64,${pixels}`,
    });
    later.keepAfter(stateDir, project, item.id, join(shots, '11-undone.png'));
    later.update(stateDir, project, (list: Record<string, unknown>[]) => {
      Object.assign(list[0] ?? {}, {
        state: 'done',
        at: Date.now() - 3600_000,
        reply: 'The menu heading now reads "Today\'s bakes".',
        changed: ['index.html'],
        // Undo shows only with both checkpoints; these stand in for the refs a real run makes.
        checkpoints: { before: 'HEAD', after: 'HEAD' },
      });
    });
    await panel.fill('#note', 'Tidy the footer links into one row');
    await panel.click('#later-send');
    await panel.waitForSelector('#later-bar:not([hidden])', { timeout: 8000 });
    check(
      (await panel.textContent('#later-text')) === 'Later: 1 waiting',
      'a note sent as Later waits, and the panel says so under the top bar',
    );
    check(feedbacks().length === 4, 'and nothing went to Claude yet');
    await panel.click('#later-bar');
    await panel.waitForSelector('#later-items li:nth-child(2)');
    await panel.waitForTimeout(500);
    const list = (await panel.textContent('#later-items')) ?? '';
    check(
      list.includes('Tidy the footer links') && list.includes('Run now'),
      'the list has it with Run now and Remove',
    );
    check(
      list.includes('Done') && list.includes('Changed index.html') && list.includes('Undo'),
      'and the one that ran while away, with what changed and Undo',
    );
    check(
      (await panel.locator('#later-items img').count()) === 2,
      'with its before and after pictures',
    );
    await panel.screenshot({ path: join(shots, '22-later.png') });
    await panel.click('#later-bar');
  }

  // A web page must not be able to post feedback of its own.
  const port = Number(readdirSync(join(work, 'state'))[0]?.replace('.json', '')) || 47900;
  const blocked = await page.evaluate(async (p) => {
    try {
      await fetch(`http://127.0.0.1:${p}/feedback`, {
        method: 'POST',
        mode: 'no-cors',
        body: '{"note":"x"}',
      });
    } catch {
      // Blocked outright is fine too.
    }
    return true;
  }, port);
  await new Promise((r) => setTimeout(r, 300));
  check(blocked && feedbacks().length === 4, "a web page's own request to the session is refused");
} catch (error) {
  if (!(error instanceof ClipDone)) {
    failed = true;
    console.error(error);
  }
} finally {
  await context.close();
  channel?.kill();
  site.close();
  if (!failed) rmSync(work, { recursive: true, force: true });
  else console.log(`kept ${work}`);
}
console.log(failed ? 'light-smoke: FAILED' : `light-smoke: passed, screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
