// Real-engine test: streams each test recording through the live pipeline at real-time speed
// (like a microphone), applies the cleanup step, and checks accuracy, speed and the final text.
// Also transcribes each clip in one shot to compare accuracy.
//   node scripts/e2e/engine.mjs [--fast]      (--fast: feed audio 4x faster than real time)
// Writes results to node_modules/.vf-test/engine-results.json. Types or pastes nothing.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd().replace(/\\/g, '/');
const tmp = path.join(root, 'node_modules', '.vf-test');
const speechDir = path.join(tmp, 'speech');
fs.mkdirSync(tmp, { recursive: true });
const entry = path.join(tmp, 'engine-entry.ts');
fs.writeFileSync(entry, [
  `export * from '${root}/electron/streaming.ts';`,
  `export * from '${root}/electron/whisperServer.ts';`,
  `export { smartClean } from '${root}/electron/cleanup.ts';`,
].join('\n'));
const out = path.join(tmp, 'engine-test.mjs');
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error', external: ['koffi'] });
const { StreamSession, WhisperServer, pcmFromWav, smartClean, SAMPLE_RATE } = await import(pathToFileURL(out).href);

const speed = process.argv.includes('--fast') ? 4 : 1;
const modelsDir = process.env.VOICEFLOW_MODELS_DIR || path.join(process.env.APPDATA, 'Voice Flow', 'models');
const model = path.join(modelsDir, 'ggml-base.en-q5_1.bin');
const server = new WhisperServer(() => ({ exe: path.resolve('resources/whisper/voiceflow-engine.exe'), model, language: 'en', threads: Math.min(8, os.cpus().length) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What the recordings say, and what the cleaned text must look like.
const CASES = {
  pauses: { said: 'I want to send a quick update to the team. The new design is ready for review. Please leave your comments by Friday.', expect: (t) => /quick update to the team\. The new design is ready for review\. Please leave your comments by Friday\.$/.test(t) },
  commands: { said: 'Hi Sarah, new line, thanks for the notes. New paragraph. I will send the draft tomorrow.', expect: (t) => /^Hi Sarah,?\nThanks for the notes\.?\n\nI will send (?:the|a) draft tomorrow\.$/.test(t) },
  scratch: { said: "Let's meet at the cafe. Scratch that. Let's meet at the office at noon.", expect: (t) => t === "Let's meet at the office at noon." },
  midpause: { said: 'I think we should move the launch to next week.', expect: (t) => /^I think we should,? move the launch to next week\.$/i.test(t) },
  short: { said: 'Sounds good.', expect: (t) => /^Sounds good[.!]?$/.test(t) },
  long: {
    said: 'Here is the plan for the quarter. First, we will finish the mobile app and ship it to the store by the end of next month. Second, the support team will move to the new help desk, which should cut our response time in half. Third, marketing will run two campaigns, one for students and one for small businesses. We also need to hire two engineers and one designer. Budget is approved for all three roles. Finally, please send me your weekly reports every Friday afternoon, so I can share a summary with the board on Monday morning.',
    expect: (t) => /plan for the quarter/.test(t) && /Monday morning\.$/.test(t),
  },
  silence: { said: '', expect: (t) => t === '' },
};

const words = (s) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
/** Word error rate (edit distance over words / reference length). */
function wer(ref, hyp) {
  const r = words(ref), h = words(hyp);
  if (!r.length) return h.length ? 1 : 0;
  const d = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++) for (let j = 1; j <= h.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  return d[r.length][h.length] / r.length;
}

const ctx = { dictionary: [], snippets: [], tone: 'formal', language: 'en' };
await server.ensure();
const results = [];
for (const [name, c] of Object.entries(CASES)) {
  if (process.env.ONLY && process.env.ONLY !== name) continue;
  const pcm = pcmFromWav(fs.readFileSync(path.join(speechDir, `${name}.wav`)));
  const audioMs = Math.round((pcm.length / SAMPLE_RATE) * 1000);
  const t0 = Date.now();
  let firstMs = 0;
  let maxPass = 0;
  let lastPassAt = t0;
  const s = new StreamSession((p, o) => server.infer(p, o), {
    vocabulary: () => '',
    onUpdate: (u) => {
      if (!firstMs && (u.committed || u.confirmed || u.tentative)) firstMs = Date.now() - t0;
    },
    log: (msg) => {
      if (process.env.ONLY) console.log(`   ${String(((Date.now() - t0) / 1000).toFixed(2)).padStart(6)}s ${msg}`);
      maxPass = Math.max(maxPass, Date.now() - lastPassAt);
      lastPassAt = Date.now();
    },
  });
  for (let i = 0; i < pcm.length; i += 2048) {
    s.push(pcm.subarray(i, i + 2048));
    await sleep((Math.min(2048, pcm.length - i) / SAMPLE_RATE) * 1000 / speed);
  }
  const tRelease = Date.now();
  const raw = await s.finish(pcm);
  const releaseMs = Date.now() - tRelease;
  const text = smartClean(raw, ctx);
  // One-shot comparison (the whole clip at once, like before live mode).
  const t1 = Date.now();
  const oneRaw = pcm.length ? await server.infer(pcm, { final: true }) : '';
  const oneMs = Date.now() - t1;
  const r = {
    name, audioMs, passes: s.passes, avgPassMs: s.passes ? Math.round(s.passMs / s.passes) : 0, firstWordsMs: firstMs, releaseMs,
    werLive: +wer(c.said, raw).toFixed(3), werOneShot: +wer(c.said, oneRaw).toFixed(3), oneShotMs: oneMs,
    ok: c.expect(text), text, raw,
  };
  results.push(r);
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${name.padEnd(9)} ${String((audioMs / 1000).toFixed(1)).padStart(5)} s audio | first words ${String(firstMs).padStart(5)} ms | ready ${String(releaseMs).padStart(4)} ms after release (one-shot ${oneMs} ms) | ${s.passes} passes avg ${r.avgPassMs} ms | WER live ${(r.werLive * 100).toFixed(1)}% one-shot ${(r.werOneShot * 100).toFixed(1)}%`);
  console.log(`     → ${JSON.stringify(text)}`);
}
server.stop();
fs.writeFileSync(path.join(tmp, 'engine-results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
if (failed) process.exitCode = 1;
