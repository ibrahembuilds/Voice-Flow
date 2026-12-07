// End-to-end test of the real app (built main process + offline engine) typing and pasting into a
// private test window. Safety rules:
//   - the app runs in self-test dry-run mode with its own data folder: it may only type or paste
//     into a window titled "VF Test Target", and only while that window has the focus;
//   - this script never writes to the clipboard; it checks the user's clipboard is unchanged after.
// Needs: npm run build:renderer && npm run build:main, and test recordings (make-speech.ps1).
//   node scripts/e2e/app.mjs [scenario ...]
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = process.cwd();
const tmp = path.join(root, 'node_modules', '.vf-test');
const speech = path.join(tmp, 'speech');
const electron = createRequire(import.meta.url)('electron');
const modelsDir = process.env.VOICEFLOW_MODELS_DIR || path.join(process.env.APPDATA, 'Voice Flow', 'models');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAUSES = 'I want to send a quick update to the team. The new design is ready for review. Please leave your comments by Friday.';

/** The user's clipboard, as a fingerprint only (its content is never printed or stored). */
function clipboardFingerprint() {
  const ps = 'Add-Type -AssemblyName System.Windows.Forms; $o=[Windows.Forms.Clipboard]::GetDataObject(); $f=if($o){($o.GetFormats() | Sort-Object) -join ","}else{""}; $t=[Windows.Forms.Clipboard]::GetText(); [Console]::Out.Write($f + "|" + $t)';
  const out = execFileSync('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { encoding: 'utf8' });
  return createHash('sha256').update(out).digest('hex').slice(0, 16);
}

function openWindow(name, opts = {}) {
  const log = path.join(tmp, `e2e-${name}.log`);
  for (const f of [log, log + '.stop']) fs.rmSync(f, { force: true });
  const args = ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'e2e', 'target.ps1'), '-Log', log];
  if (opts.title) args.push('-Title', opts.title);
  if (opts.left) args.push('-Left', String(opts.left));
  if (opts.focusAtMs !== undefined) args.push('-FocusAtMs', String(opts.focusAtMs));
  const proc = spawn('powershell.exe', args, { stdio: 'ignore' });
  return {
    log,
    proc,
    lines: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => {
      const [at, rest] = l.split('\t');
      return rest.startsWith('#') ? { at: +at, event: rest.slice(1) } : { at: +at, text: JSON.parse(rest).replace(/\r\n/g, '\n') };
    }) : []),
    async waitFocus(ms = 8000) {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const take = this.lines().find((l) => l.event?.startsWith('take'));
        if (take) return take.event === 'take True';
        await sleep(50);
      }
      return false;
    },
    async close() {
      fs.writeFileSync(log + '.stop', '');
      await new Promise((r) => (proc.exitCode !== null ? r() : proc.on('exit', r)));
    },
  };
}

function runApp(env, onLine) {
  const userData = path.join(tmp, 'e2e-userdata');
  fs.rmSync(userData, { recursive: true, force: true });
  return new Promise((resolve) => {
    const out = [];
    const p = spawn(electron, ['.'], {
      cwd: root,
      env: { ...process.env, VOICEFLOW_USERDATA: userData, VOICEFLOW_MODELS_DIR: modelsDir, VOICEFLOW_DRYRUN: '1', VOICEFLOW_DEBUG: '1', ELECTRON_ENABLE_LOGGING: '', ...env },
    });
    let buf = '';
    const feed = (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        out.push({ at: Date.now(), line });
        onLine?.(line);
      }
    };
    p.stdout.on('data', feed);
    p.stderr.on('data', feed);
    const kill = setTimeout(() => p.kill(), 180_000);
    p.on('exit', (code) => {
      clearTimeout(kill);
      const st = out.find((o) => o.line.startsWith('SELFTEST {'));
      resolve({ code, out, result: st ? JSON.parse(st.line.slice(9)) : null, releasedAt: out.find((o) => o.line.includes('"type":"processing"'))?.at });
    });
  });
}

const SCENARIOS = {
  /** Push-to-talk: nothing is typed while speaking; on release the text is pasted in one go. */
  async paste() {
    const w = openWindow('paste');
    if (!(await w.waitFocus())) return { ok: false, detail: 'test window could not take the focus' };
    const r = await runApp({ VOICEFLOW_SELFTEST: path.join(speech, 'pauses.wav') });
    await sleep(300);
    await w.close();
    const texts = w.lines().filter((l) => l.text !== undefined && l.text !== '');
    const final = texts.at(-1)?.text ?? '';
    const beforeRelease = texts.filter((l) => r.releasedAt && l.at < r.releasedAt).length;
    const appearMs = texts[0] && r.releasedAt ? texts[0].at - r.releasedAt : null;
    const ok = r.result?.status === 'pasted' && final === PAUSES && beforeRelease === 0;
    return { ok, detail: `status ${r.result?.status}; text in window ${appearMs ?? '?'} ms after release; ${beforeRelease} changes before release`, final };
  },

  /** Hands-free: words appear in the window while still talking; the end is completed on stop. */
  async liveTyping() {
    const w = openWindow('live');
    if (!(await w.waitFocus())) return { ok: false, detail: 'test window could not take the focus' };
    const r = await runApp({ VOICEFLOW_SELFTEST: path.join(speech, 'pauses.wav'), VOICEFLOW_SELFTEST_MODE: 'handsFree' });
    await sleep(300);
    await w.close();
    const texts = w.lines().filter((l) => l.text !== undefined && l.text !== '');
    const final = texts.at(-1)?.text ?? '';
    const before = texts.filter((l) => r.releasedAt && l.at < r.releasedAt);
    const lastBefore = before.at(-1)?.text ?? '';
    const ok = r.result?.status === 'pasted' && final === PAUSES && before.length >= 3 && lastBefore.length >= PAUSES.length * 0.5;
    return { ok, detail: `status ${r.result?.status}; ${before.length} updates while speaking, ${Math.round((100 * lastBefore.length) / PAUSES.length)}% typed before stop; final ${final === PAUSES ? 'exact' : 'DIFFERENT'}`, final };
  },

  /** Cancel (Esc) while hands-free typing: what was typed is removed, nothing is saved. */
  async cancel() {
    const w = openWindow('cancel');
    if (!(await w.waitFocus())) return { ok: false, detail: 'test window could not take the focus' };
    const r = await runApp({ VOICEFLOW_SELFTEST: path.join(speech, 'pauses.wav'), VOICEFLOW_SELFTEST_MODE: 'handsFree', VOICEFLOW_SELFTEST_CANCEL_AT: '7000' });
    await sleep(300);
    await w.close();
    const texts = w.lines().filter((l) => l.text !== undefined);
    const maxTyped = Math.max(0, ...texts.map((l) => l.text.length));
    const final = texts.at(-1)?.text ?? '';
    const ok = maxTyped > 10 && final === '' && r.result?.history === 0;
    return { ok, detail: `${maxTyped} characters typed, then removed: window ${final === '' ? 'empty' : JSON.stringify(final)}; history items ${r.result?.history}`, final };
  },

  /** You switch to another window mid-dictation: typing stops, nothing goes into the other window. */
  async switchWindow() {
    const w = openWindow('switch');
    if (!(await w.waitFocus())) return { ok: false, detail: 'test window could not take the focus' };
    let other = null;
    const r = await runApp({ VOICEFLOW_SELFTEST: path.join(speech, 'pauses.wav'), VOICEFLOW_SELFTEST_MODE: 'handsFree' }, (line) => {
      // Open the other window (it takes the focus) once the first words are being typed.
      if (!other && line.includes('"type":"live"') && /"text":"[^"]{12,}/.test(line)) other = openWindow('other', { title: 'VF Other Window', left: 780 });
    });
    await sleep(300);
    await w.close();
    await other?.close();
    const typed = w.lines().filter((l) => l.text !== undefined).at(-1)?.text ?? '';
    const otherText = other?.lines().filter((l) => l.text !== undefined).at(-1)?.text ?? '';
    const otherFocused = !!other?.lines().some((l) => l.event === 'take True');
    const ok = !!other && otherFocused && otherText === '' && r.result?.status === 'copied' && typed.length > 0 && typed.length < PAUSES.length;
    return { ok, detail: `other window ${otherFocused ? 'took focus' : 'did NOT take focus'}, got ${otherText.length} characters; test window kept ${typed.length} characters; result ${r.result?.status} (dry run leaves the clipboard alone)` };
  },

  /** The offline engine dies mid-dictation: the dictation still comes out right. */
  async engineCrash() {
    const w = openWindow('crash');
    if (!(await w.waitFocus())) return { ok: false, detail: 'test window could not take the focus' };
    const r = await runApp({ VOICEFLOW_SELFTEST: path.join(speech, 'pauses.wav'), VOICEFLOW_SELFTEST_KILL_ENGINE_AT: '4000' });
    await sleep(300);
    await w.close();
    const final = w.lines().filter((l) => l.text !== undefined).at(-1)?.text ?? '';
    const ok = r.result?.status === 'pasted' && final === PAUSES;
    return { ok, detail: `status ${r.result?.status}; engine ${r.result?.engine}; release→text ${r.result?.releaseToTextMs} ms; final ${final === PAUSES ? 'exact' : JSON.stringify(final)}`, final };
  },

  /** Silence only: nothing is typed or pasted. */
  async silence() {
    const w = openWindow('silence');
    if (!(await w.waitFocus())) return { ok: false, detail: 'test window could not take the focus' };
    const r = await runApp({ VOICEFLOW_SELFTEST: path.join(speech, 'silence.wav') });
    await sleep(300);
    await w.close();
    const final = w.lines().filter((l) => l.text !== undefined).at(-1)?.text ?? '';
    const ok = final === '' && r.result?.status !== 'pasted';
    return { ok, detail: `status ${r.result?.status}; window ${final === '' ? 'empty' : JSON.stringify(final)}` };
  },
};

const only = process.argv.slice(2);
const clipBefore = clipboardFingerprint();
const results = [];
for (const [name, run] of Object.entries(SCENARIOS)) {
  if (only.length && !only.includes(name)) continue;
  const t0 = Date.now();
  let r;
  try {
    r = await run();
  } catch (e) {
    r = { ok: false, detail: `crashed: ${e?.message ?? e}` };
  }
  r.name = name;
  r.ms = Date.now() - t0;
  results.push(r);
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name.padEnd(13)} ${r.detail}`);
  if (!r.ok && r.final !== undefined) console.log(`     window text: ${JSON.stringify(r.final)}`);
  await sleep(500);
}
const clipAfter = clipboardFingerprint();
const clipOk = clipBefore === clipAfter;
results.push({ name: 'clipboard', ok: clipOk, detail: clipOk ? 'your clipboard is exactly as before' : 'clipboard CHANGED' });
console.log(`${clipOk ? 'PASS' : 'FAIL'} clipboard     ${results.at(-1).detail}`);
fs.writeFileSync(path.join(tmp, 'app-e2e-results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed) process.exitCode = 1;
