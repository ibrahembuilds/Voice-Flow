// UI end-to-end test: opens the built app with its own data folder (sample history, words and
// snippets), shown without taking the focus, and drives it over the Chrome DevTools Protocol.
// Visits every page and every Settings tab, and checks for script errors, empty pages and content
// wider than the window. Screenshots go to node_modules/.vf-test/ui/. Records and types nothing.
//   node scripts/e2e/ui.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = process.cwd();
const tmp = path.join(root, 'node_modules', '.vf-test');
const shots = path.join(tmp, 'ui');
const electron = createRequire(import.meta.url)('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PORT = 9339;

function seed(dir, onboarded) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ onboarded, theme: 'light' }));
  const now = Date.now();
  const day = (d) => { const x = new Date(now - d * 864e5); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const item = (i, text, app, category, status = 'pasted') => ({ id: `h${i}`, at: now - i * 3_600_000, raw: text, text, app, category, durationMs: 4000 + i * 900, words: text.split(' ').length, engine: 'offline · base.en-q5_1 · live', mode: 'dictation', status, polished: false });
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({
    dictionary: [{ id: 'd1', word: 'GitHub', sayAs: ['get hub'], addedAt: now }, { id: 'd2', word: 'Kubernetes', sayAs: [], addedAt: now }],
    snippets: [{ id: 's1', trigger: 'my address', text: '12 Example Street, Springfield', addedAt: now }],
    history: [
      item(1, 'I want to send a quick update to the team. The new design is ready for review.', 'Slack', 'work'),
      item(2, 'Hi Sarah,\nThanks for the notes.\n\nI will send the draft tomorrow.', 'Outlook', 'email'),
      item(3, "Let's meet at the office at noon.", 'Whatsapp', 'personal', 'copied'),
      item(4, 'Refactor the parser so it handles empty input.', 'Code', 'code'),
    ],
    stats: { totalWords: 1240, totalSessions: 58, totalSpeakingMs: 1_900_000, days: { [day(0)]: 210, [day(1)]: 340, [day(2)]: 95, [day(4)]: 500 } },
  }));
}

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method) events.push(msg);
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  return { ws, send, evaluate, events };
}

async function launch(onboarded) {
  const dir = path.join(tmp, onboarded ? 'ui-userdata' : 'ui-userdata-new');
  seed(dir, onboarded);
  const p = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: root, env: { ...process.env, VOICEFLOW_USERDATA: dir, VOICEFLOW_UITEST: '1' }, stdio: 'ignore' });
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(150);
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
    } catch { /* not up yet */ }
  }
  if (!target) { p.kill(); throw new Error('app window did not open'); }
  const c = await cdp(target.webSocketDebuggerUrl);
  await c.send('Runtime.enable');
  await c.send('Log.enable');
  await c.send('Page.enable');
  for (let i = 0; i < 50 && !(await c.evaluate('!!document.querySelector(".app, .onboarding, [class*=onboard]")')); i++) await sleep(100);
  return { p, c };
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name.padEnd(28)} ${detail}`);
}

function errorsSince(c, from) {
  return c.events.slice(from).filter((e) =>
    e.method === 'Runtime.exceptionThrown' ||
    (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error') ||
    (e.method === 'Log.entryAdded' && e.params.entry.level === 'error' && !/favicon|DevTools/.test(e.params.entry.text)),
  ).map((e) => e.params.exceptionDetails?.exception?.description?.split('\n')[0] ?? e.params.exceptionDetails?.text ?? e.params.args?.map((a) => a.value ?? a.description).join(' ') ?? e.params.entry?.text);
}

async function inspect(c, name) {
  await sleep(450);
  const info = await c.evaluate(`(() => {
    const main = document.querySelector('.main .page, .main') || document.body;
    const wide = [...document.querySelectorAll('.main *')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 1 && getComputedStyle(el).position !== 'fixed'; }).map((el) => el.className || el.tagName).slice(0, 3);
    return { text: main.innerText.trim().length, h1: document.querySelector('h1')?.innerText ?? '', wide, scrollX: document.documentElement.scrollWidth > window.innerWidth };
  })()`);
  const shot = await c.send('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(shot.result.data, 'base64'));
  return info;
}

fs.rmSync(shots, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });

// 1. A returning user: every page and every Settings tab.
{
  const { p, c } = await launch(true);
  try {
    const pages = await c.evaluate(`[...document.querySelectorAll('nav.nav button')].map((b) => b.innerText.trim())`);
    check('navigation', pages?.length === 6, `${pages?.length} pages: ${pages?.join(', ')}`);
    for (const label of pages ?? []) {
      const from = c.events.length;
      await c.evaluate(`[...document.querySelectorAll('nav.nav button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`);
      const info = await inspect(c, `page-${label.toLowerCase()}`);
      const errs = errorsSince(c, from);
      check(`page ${label}`, info.text > 40 && !errs.length && !info.wide.length && !info.scrollX, `heading "${info.h1}", ${info.text} chars${errs.length ? `; errors: ${errs.join(' | ')}` : ''}${info.wide.length ? `; too wide: ${info.wide.join(', ')}` : ''}`);
      if (label === 'Settings') {
        const tabs = await c.evaluate(`[...document.querySelectorAll('[role=tab]')].map((b) => b.innerText.trim())`);
        for (const tab of tabs ?? []) {
          const f2 = c.events.length;
          await c.evaluate(`[...document.querySelectorAll('[role=tab]')].find((b) => b.innerText.trim() === ${JSON.stringify(tab)}).click()`);
          const ti = await inspect(c, `settings-${tab.toLowerCase().replace(/\W+/g, '-')}`);
          const e2 = errorsSince(c, f2);
          check(`settings tab ${tab}`, ti.text > 40 && !e2.length && !ti.wide.length && !ti.scrollX, `${ti.text} chars${e2.length ? `; errors: ${e2.join(' | ')}` : ''}${ti.wide.length ? `; too wide: ${ti.wide.join(', ')}` : ''}`);
        }
      }
    }
    // History shows the sample dictations; search narrows them.
    await c.evaluate(`[...document.querySelectorAll('nav.nav button')].find((b) => b.innerText.trim() === 'History').click()`);
    await sleep(300);
    const hist = await c.evaluate(`document.querySelector('.main').innerText`);
    check('history lists dictations', /office at noon/.test(hist ?? '') && /quick update/.test(hist ?? ''), 'sample items shown');
    // Dark theme renders too.
    const from = c.events.length;
    await c.evaluate(`window.vf.setSettings({ theme: 'dark' })`);
    await c.evaluate(`[...document.querySelectorAll('nav.nav button')].find((b) => b.innerText.trim() === 'Home').click()`);
    const dark = await inspect(c, 'page-home-dark');
    check('dark theme', !errorsSince(c, from).length && dark.text > 40, 'home page in dark mode');
    // Narrow window (smallest allowed size).
    await c.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 600, deviceScaleFactor: 1, mobile: false });
    for (const label of ['Home', 'History', 'Settings']) {
      await c.evaluate(`[...document.querySelectorAll('nav.nav button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`);
      const n = await inspect(c, `narrow-${label.toLowerCase()}`);
      check(`narrow window: ${label}`, !n.wide.length && !n.scrollX, n.wide.length ? `too wide: ${n.wide.join(', ')}` : 'fits 900×600');
    }
    const all = errorsSince(c, 0);
    check('no script errors overall', !all.length, all.length ? all.slice(0, 3).join(' | ') : 'console clean');
  } finally {
    c.ws.close();
    p.kill();
  }
}

await sleep(800);

// 2. A first run: onboarding shows and has no errors.
{
  const { p, c } = await launch(false);
  try {
    const info = await inspect(c, 'onboarding');
    const errs = errorsSince(c, 0);
    check('first-run onboarding', info.text > 40 && !errs.length, `${info.text} chars${errs.length ? `; errors: ${errs.join(' | ')}` : ''}`);
  } finally {
    c.ws.close();
    p.kill();
  }
}

fs.writeFileSync(path.join(tmp, 'ui-results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed · screenshots in ${shots}`);
if (failed) process.exitCode = 1;
