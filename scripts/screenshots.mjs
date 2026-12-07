// Makes the README screenshots in docs/screenshots/ from the real, built app.
//   npm run build:renderer && npm run build:main && node scripts/screenshots.mjs
// App pages: the app runs with its own data folder filled with sample data, shown without taking
// the focus (no hotkeys, no tray, no microphone). Recording bar: the real overlay page in headless
// Edge with a simulated microphone and scripted live text. Records and types nothing.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = process.cwd();
const out = path.join(root, 'docs', 'screenshots');
const tmp = path.join(root, 'node_modules', '.vf-test');
const electron = createRequire(import.meta.url)('electron');
const modelsDir = process.env.VOICEFLOW_MODELS_DIR || path.join(process.env.APPDATA, 'Voice Flow', 'models');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 1120, H = 740, SCALE = 2;

async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const shot = async (name, clip) => {
    const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(r.result.data, 'base64'));
    console.log(`  ${name}.png`);
  };
  return { ws, send, evaluate, shot };
}

async function waitTarget(port, match) {
  for (let i = 0; i < 120; i++) {
    await sleep(150);
    try {
      const t = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page' && match(x.url));
      if (t) return t;
    } catch { /* starting */ }
  }
  throw new Error('no debuggable page');
}

function seed(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ onboarded: true, theme: 'light' }));
  const now = Date.now();
  const day = (d) => { const x = new Date(now - d * 864e5); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  let n = 0;
  const item = (minsAgo, text, app, category, extra = {}) => ({ id: `h${++n}`, at: now - minsAgo * 60_000, raw: text, text, app, category, durationMs: Math.round(text.split(' ').length / 2.6 * 1000), words: text.split(/\s+/).length, engine: 'offline · base.en-q5_1 · live', mode: 'dictation', status: 'pasted', polished: false, ...extra });
  const days = {};
  [[0, 640], [1, 1180], [2, 420], [3, 960], [4, 1530], [5, 310], [6, 780]].forEach(([d, w]) => (days[day(d)] = w));
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({
    dictionary: [
      { id: 'd1', word: 'GitHub', sayAs: ['get hub'], addedAt: now },
      { id: 'd2', word: 'Kubernetes', sayAs: ['cooper netties'], addedAt: now },
      { id: 'd3', word: 'Supabase', sayAs: ['super base'], addedAt: now },
      { id: 'd4', word: 'Figma', sayAs: [], addedAt: now },
      { id: 'd5', word: 'OKRs', sayAs: ['okay ours'], addedAt: now },
    ],
    snippets: [
      { id: 's1', trigger: 'my calendar link', text: 'You can book a time with me here: https://cal.example.com/me', addedAt: now },
      { id: 's2', trigger: 'sign off', text: 'Best regards,\nAlex', addedAt: now },
      { id: 's3', trigger: 'standup template', text: 'Yesterday:\nToday:\nBlockers:', addedAt: now },
    ],
    history: [
      item(3, 'I want to send a quick update to the team. The new design is ready for review. Please leave your comments by Friday.', 'Slack', 'work'),
      item(18, 'Hi Sarah,\nThanks for the notes on the proposal.\n\nI will send the updated draft tomorrow morning.', 'Outlook', 'email'),
      item(42, 'Refactor the parser so it handles empty input and returns a clear error message.', 'VS Code', 'code'),
      item(75, "Sounds good, let's meet at the office at noon.", 'WhatsApp', 'personal'),
      item(130, 'Summarize this article in three bullet points and suggest a title for a LinkedIn post.', 'ChatGPT', 'other'),
      item(260, 'First, we will finish the mobile app and ship it to the store by the end of next month. Second, the support team will move to the new help desk.', 'Word', 'other'),
    ],
    stats: { totalWords: 48210, totalSessions: 1312, totalSpeakingMs: 19_800_000, days },
  }));
}

/** Static file server for dist/ (the overlay page needs http for its module script and worklet). */
function serve(dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  const srv = http.createServer((req, res) => {
    const file = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

fs.mkdirSync(out, { recursive: true });

// ---------- app pages ----------
console.log('App pages');
{
  const dir = path.join(tmp, 'shots-userdata');
  seed(dir);
  const PORT = 9341;
  const p = spawn(electron, ['.', `--remote-debugging-port=${PORT}`], { cwd: root, env: { ...process.env, VOICEFLOW_USERDATA: dir, VOICEFLOW_MODELS_DIR: modelsDir, VOICEFLOW_UITEST: '1' }, stdio: 'ignore' });
  try {
    const c = await cdp((await waitTarget(PORT, (u) => /index\.html/.test(u))).webSocketDebuggerUrl);
    await c.send('Page.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
    for (let i = 0; i < 50 && !(await c.evaluate('!!document.querySelector(".app")')); i++) await sleep(100);
    await c.evaluate(`(() => { const s = document.createElement('style'); s.textContent = '::-webkit-scrollbar{display:none}*{scrollbar-width:none}'; document.head.appendChild(s); })()`);
    const go = async (label) => { await c.evaluate(`[...document.querySelectorAll('nav.nav button')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`); await sleep(600); };
    const tab = async (label) => { await c.evaluate(`[...document.querySelectorAll('[role=tab]')].find((b) => b.innerText.trim() === ${JSON.stringify(label)}).click()`); await sleep(500); };
    await go('Home'); await c.shot('home');
    await go('History'); await c.shot('history');
    await go('Dictionary'); await c.shot('dictionary');
    await go('Style'); await c.shot('style');
    await go('Settings'); await tab('Speech engine');
    await c.evaluate(`[...document.querySelectorAll('.card h2')].find((e) => /real-time/i.test(e.textContent))?.closest('.card')?.scrollIntoView({ block: 'center' })`);
    await sleep(400); await c.shot('settings-realtime');
    await c.evaluate(`window.vf.setSettings({ theme: 'dark' })`);
    await go('Home'); await sleep(400); await c.shot('home-dark');
    c.ws.close();
  } finally {
    p.kill();
  }
}

// ---------- recording bar ----------
console.log('Recording bar');
{
  const dist = path.join(root, 'dist');
  const srv = await serve(dist);
  const url = `http://127.0.0.1:${srv.address().port}/overlay.html`;
  const PORT = 9342;
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((f) => fs.existsSync(f));
  const profile = path.join(tmp, 'shots-browser');
  fs.rmSync(profile, { recursive: true, force: true });
  const b = spawn(edge, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  try {
    const c = await cdp((await waitTarget(PORT, (u) => u === 'about:blank')).webSocketDebuggerUrl);
    await c.send('Page.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: 760, height: 250, deviceScaleFactor: SCALE, mobile: false });
    // The app's bridge, faked: commands come from this script; generated noise stands in for the microphone.
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      window.vf = { onOverlay(cb) { window.__overlay = cb; return () => {}; }, sendChunk() {}, sendAudio() {}, hideOverlay() {}, recordingFailed() {}, debug() {} };
      navigator.mediaDevices.getUserMedia = async () => {
        // Noise shaped into syllables, so the level bars move like speech.
        const ctx = new AudioContext({ sampleRate: 16000 }); await ctx.resume();
        const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) { const t = i / ctx.sampleRate; const env = Math.max(0, Math.sin(t * Math.PI * 4.3)) * (0.5 + 0.5 * Math.sin(t * 7.1)); d[i] = (Math.random() * 2 - 1) * env * 0.6; }
        const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; const dest = ctx.createMediaStreamDestination(); src.connect(dest); src.start();
        return dest.stream;
      };
    ` });
    await c.send('Page.navigate', { url });
    for (let i = 0; i < 50 && !(await c.evaluate('typeof window.__overlay === "function"')); i++) await sleep(100);
    await c.evaluate(`(() => { const s = document.createElement('style'); s.textContent = '.stage{background:radial-gradient(120% 140% at 20% 0%, #3b4a6b 0%, #1d2436 55%, #141824 100%) !important}'; document.head.appendChild(s); })()`);
    const send = (cmd) => c.evaluate(`window.__overlay(${JSON.stringify(cmd)})`);
    await send({ type: 'start', mode: 'handsFree', deviceId: '', sounds: false, show: true, session: 1, live: true });
    await sleep(2600);
    await send({ type: 'live', text: 'I want to send a quick update to the team. The new design is ready', tentative: 'for review', typing: true });
    await sleep(500);
    // Headless Edge gives no real audio levels, so draw a speech-like pattern into the level bars.
    await c.evaluate(`[...document.querySelectorAll('.bars span')].forEach((b, i) => (b.style.transform = 'scaleY(' + (0.15 + 0.85 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6))).toFixed(2) + ')'))`);
    await c.shot('recording-live', { x: 0, y: 95, width: 760, height: 155 });
    await send({ type: 'stop' });
    await send({ type: 'done', text: 'I want to send a quick update to the team. The new design is ready for review.', status: 'pasted' });
    await sleep(300);
    await c.shot('recording-done', { x: 0, y: 95, width: 760, height: 155 });
    c.ws.close();
  } finally {
    b.kill();
    srv.close();
  }
}
console.log(`Saved to ${out}`);
