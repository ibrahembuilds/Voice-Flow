// Tests for live (streaming) transcription: electron/streaming.ts, whisperServer.ts, livetype.ts.
//   node scripts/test-streaming.mjs                    unit tests (fake recognizer, no engine)
//   node scripts/test-streaming.mjs --live speech.wav  also streams a real recording through the
//                                                      offline engine at real-time speed and reports timings
// Nothing here types or pastes anything.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd().replace(/\\/g, '/');
// Inside the project so the bundle can resolve node_modules (koffi).
const tmpDir = path.join(root, 'node_modules', '.vf-test');
fs.mkdirSync(tmpDir, { recursive: true });
const entry = path.join(tmpDir, 'stream-entry.ts');
const out = path.join(tmpDir, 'stream-test.mjs');
fs.writeFileSync(
  entry,
  [
    `export * from '${root}/electron/streaming.ts';`,
    `export * from '${root}/electron/whisperServer.ts';`,
    `export { commonPrefix, diffEdit } from '${root}/electron/livetype.ts';`,
    `export { smartClean } from '${root}/electron/cleanup.ts';`,
  ].join('\n'),
);
await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error', external: ['koffi'] });
const m = await import(pathToFileURL(out).href);
const { StreamSession, agreedPrefix, isRepetitive, trimRepetition, audioCtxFor, diffEdit, smartClean, WhisperServer, pcmFromWav, SAMPLE_RATE } = m;

let passed = 0;
async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✓', name);
  } catch (e) {
    console.error('  ✗', name, '\n    ', e.message);
    process.exitCode = 1;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('live transcription');

await t('word agreement ignores case and punctuation', () => {
  assert.equal(agreedPrefix(['So', 'I', 'was', 'thinking.'], ['so', 'I', 'was', 'thinking', 'we']), 4);
  assert.equal(agreedPrefix(['move', 'the', 'meetings'], ['move', 'the', 'meeting']), 2);
});

await t('drops an echo of the previous phrase', () => {
  const prev = 'Second, the support team will move to the new help desk.'.split(' ');
  assert.deepEqual(m.stripEcho(prev, 'Second, the support team will move to the new help desk. Which should cut'.split(' ')), ['Which', 'should', 'cut']);
  assert.deepEqual(m.stripEcho(prev, 'Which should cut'.split(' ')), ['Which', 'should', 'cut']);
  assert.deepEqual(m.stripEcho(['I', 'said', 'yes.'], ['Yes.', 'Really.']), ['Yes.', 'Really.'], 'one shared word is not an echo');
});

await t('joins phrases split by a pause mid-sentence, keeps real sentence ends', () => {
  const j = (a, b, k) => { const r = m.joinPhrase(a, b, k); return `${r.prev} ${r.next}`; };
  assert.equal(j('I think we should.', 'Move the launch to next week.'), 'I think we should move the launch to next week.');
  assert.equal(j('to the new help desk.', 'Which should cut our response time.'), 'to the new help desk, which should cut our response time.');
  assert.equal(j('every Friday afternoon.', 'So I can share a summary.'), 'every Friday afternoon, so I can share a summary.');
  assert.equal(j('Third.', 'Marketing will run two campaigns.'), 'Third, marketing will run two campaigns.');
  assert.equal(j('First', 'We will finish the app.'), 'First, we will finish the app.');
  assert.equal(j('Ready for review.', 'Please leave comments.'), 'Ready for review. Please leave comments.');
  assert.equal(j('Thank you.', 'See you soon.'), 'Thank you. See you soon.');
  assert.equal(j('Is it ready?', 'Let me know.'), 'Is it ready? Let me know.');
  assert.equal(j('I will send it to', 'I think Sarah.'), 'I will send it to I think Sarah.');
  assert.equal(j('Please forward this to the.', 'GitHub team.', (w) => w === 'GitHub'), 'Please forward this to the GitHub team.');
  assert.equal(j('This is the first phrase.', 'And here comes the second one.'), 'This is the first phrase. And here comes the second one.');
  assert.equal(j('That is done.', 'So, what is next?'), 'That is done. So, what is next?');
  assert.equal(j('Third,', 'Marketing will run two campaigns.'), 'Third, marketing will run two campaigns.');
  assert.equal(j('Hi Sarah,', 'I read it.'), 'Hi Sarah, I read it.');
  assert.equal(j('Please leave your comments by', 'Friday.'), 'Please leave your comments by Friday.', 'days keep their capital');
  assert.equal(j('to the new help desk.', ', which should cut it.'), 'to the new help desk, which should cut it.', 'leading comma from Whisper');
  assert.equal(m.repairSplitSentences('I think we should. Move the launch to next week.'), 'I think we should move the launch to next week.');
  assert.equal(m.repairSplitSentences('It is done. Move on. Send it to the. Team now.'), 'It is done. Move on. Send it to the team now.');
  assert.equal(m.repairSplitSentences('Hello world.'), 'Hello world.');
});

await t('removes a doubled phrase and invented sign-offs', () => {
  const c = (s) => m.collapseRepeats(s.split(' ')).join(' ');
  assert.equal(c('Budget is approved for all three roles. Budget is approved for all three roles.'), 'Budget is approved for all three roles.');
  assert.equal(c('Third, marketing will run 2-cam. Third, marketing will run 2-cam.'), 'Third, marketing will run 2-cam.');
  assert.equal(c('Second, the support. Second, the support.'), 'Second, the support.');
  assert.equal(c('very very good'), 'very very good', 'short repeats are real speech');
  assert.equal(c('I said no, no, no.'), 'I said no, no, no.');
  assert.equal(m.stripTailHallucination('See you on Monday morning. Thanks for watching!'), 'See you on Monday morning.');
  assert.equal(m.stripTailHallucination('That is all. Thank you.'), 'That is all. Thank you.', 'a real thank-you stays');
  assert.equal(m.stripTailHallucination('Thanks for watching!'), 'Thanks for watching!', 'whole-text case is handled by the hallucination filter');
});

await t('detects and trims Whisper repetition loops', () => {
  assert.ok(isRepetitive('so, so, so, so, so, so, so, so, so'));
  assert.ok(isRepetitive('Thursday. Scratch. Scratch. Scratch. Scratch. Scratch. Scratch.'));
  assert.ok(isRepetitive('to 30. So I was thinking we should move the meeting to 30. So I was thinking we should move the meeting to 30. So I was thinking we should move the meeting to 30.'));
  assert.ok(!isRepetitive('So I was thinking we should move the meeting to Thursday. Scratch that.'));
  assert.ok(!isRepetitive('very very good, no no no'));
  assert.equal(trimRepetition('So I was there. So I was there. So I was there. So I was there. So I was there.'), 'So I was there.');
});

await t('encoder window = clip + 2 s, never under 256, full window for long clips', () => {
  assert.equal(audioCtxFor(1.5 * SAMPLE_RATE), 256);
  assert.equal(audioCtxFor(4 * SAMPLE_RATE), 320);
  assert.equal(audioCtxFor(12 * SAMPLE_RATE), 704);
  assert.equal(audioCtxFor(29 * SAMPLE_RATE), 0);
});

await t('live typing sends only the difference', () => {
  assert.deepEqual(diffEdit('Hello there', 'Hello there, friend'), { backspaces: 0, text: ', friend' });
  assert.deepEqual(diffEdit('we should.', 'we should move'), { backspaces: 1, text: ' move' });
  assert.deepEqual(diffEdit('Nice 👍 one', 'Nice 👍 one!'), { backspaces: 0, text: '!' });
  assert.deepEqual(diffEdit('First idea. Second', 'Second'), { backspaces: 18, text: 'Second' });
});

await t('partial cleanup leaves the end alone until you stop', () => {
  const ctx = { dictionary: [], snippets: [], tone: 'formal', language: 'en' };
  assert.equal(smartClean('um so I was thinking', ctx, { partial: true }), 'So I was thinking');
  assert.equal(smartClean('um so I was thinking', ctx), 'So I was thinking.');
  const casual = { ...ctx, tone: 'casual' };
  assert.equal(smartClean('sounds good.', casual, { partial: true }), 'Sounds good.');
  assert.equal(smartClean('sounds good.', casual), 'Sounds good');
});

// ---------- StreamSession with a fake recognizer ----------
// Audio: tone bursts stand in for speech. The fake recognizer "hears" one word per 0.25 s of
// tone, so each pass returns a longer prefix of the phrase, like Whisper on a growing clip.
function tone(secs, amp = 0.25) {
  const n = Math.round(secs * SAMPLE_RATE);
  const a = new Int16Array(n);
  for (let i = 0; i < n; i++) a[i] = Math.round(Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * 220) * amp * 32767);
  return a;
}
const silence = (secs) => new Int16Array(Math.round(secs * SAMPLE_RATE));
const PHRASES = [
  ['Hello', 'there,', 'this', 'is', 'the', 'first', 'phrase.'],
  ['And', 'here', 'comes', 'the', 'second', 'one.'],
];
function fakeRecognizer(log) {
  return async (pcm, o) => {
    log.push({ secs: pcm.length / SAMPLE_RATE, final: o.final, prompt: o.prompt });
    await sleep(30);
    // Count tone samples to decide how many words were "heard".
    let speech = 0;
    for (let i = 0; i < pcm.length; i += 320) {
      let peak = 0;
      for (let k = i; k < Math.min(pcm.length, i + 320); k++) peak = Math.max(peak, Math.abs(pcm[k]));
      if (peak > 2000) speech += Math.min(320, pcm.length - i);
    }
    const phrase = o.prompt.includes('first phrase') ? PHRASES[1] : PHRASES[0];
    const words = Math.min(phrase.length, Math.floor(speech / SAMPLE_RATE / 0.25));
    return phrase.slice(0, words).join(' ');
  };
}
async function feed(session, pcm, realtime = 0.25) {
  for (let i = 0; i < pcm.length; i += 2048) {
    session.push(pcm.subarray(i, i + 2048));
    await sleep(((Math.min(2048, pcm.length - i) / SAMPLE_RATE) * 1000) * realtime);
  }
}

await t('commits a phrase at a pause and continues with the next', async () => {
  const calls = [];
  const updates = [];
  const s = new StreamSession(fakeRecognizer(calls), { vocabulary: () => '', onUpdate: (u) => updates.push(u) });
  await feed(s, silence(0.3));
  await feed(s, tone(PHRASES[0].length * 0.25 + 0.1));
  await feed(s, silence(0.9));
  await sleep(200);
  assert.equal(s.snapshot().committed, PHRASES[0].join(' '), 'first phrase committed after the pause');
  await feed(s, tone(PHRASES[1].length * 0.25 + 0.1));
  await feed(s, silence(0.25));
  const text = await s.finish();
  assert.equal(text, `${PHRASES[0].join(' ')} ${PHRASES[1].join(' ')}`);
  assert.ok(calls.every((c) => c.secs < 4), 'every pass stays short (phrase-sized)');
  assert.ok(calls.some((c) => c.prompt.includes('first phrase')), 'later passes get the earlier text as context');
  assert.ok(updates.some((u) => u.confirmed && !u.committed), 'words were confirmed while still speaking');
});

await t('confirmed words only grow (never retracted while speaking)', async () => {
  const seen = [];
  const s = new StreamSession(fakeRecognizer([]), { vocabulary: () => '', onUpdate: (u) => seen.push(`${u.committed} ${u.confirmed}`.trim()) });
  await feed(s, tone(PHRASES[0].length * 0.25 + 0.1));
  await s.finish();
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].startsWith(seen[i - 1].replace(/[.,]$/, '')) || seen[i].length >= seen[i - 1].length, `"${seen[i - 1]}" → "${seen[i]}"`);
});

await t('silence alone produces no text and no passes', async () => {
  const calls = [];
  const s = new StreamSession(fakeRecognizer(calls), { vocabulary: () => '', onUpdate: () => {} });
  await feed(s, silence(3));
  assert.equal(await s.finish(), '');
  assert.equal(calls.length, 0);
});

await t('finish() fills in audio the stream had not delivered yet', async () => {
  const s = new StreamSession(fakeRecognizer([]), { vocabulary: () => '', onUpdate: () => {} });
  const all = tone(PHRASES[0].length * 0.25 + 0.1);
  await feed(s, all.subarray(0, Math.floor(all.length / 2)));
  assert.equal(await s.finish(all), PHRASES[0].join(' '));
});

await t('a recognizer failure is reported (so the app can fall back)', async () => {
  const s = new StreamSession(async () => {
    throw new Error('engine down');
  }, { vocabulary: () => '', onUpdate: () => {} });
  await feed(s, tone(1.5));
  await assert.rejects(() => s.finish(), /engine down/);
});

await t('one engine failure mid-dictation is retried (the engine restarts), not fatal', async () => {
  let calls = 0;
  const s = new StreamSession(async () => {
    if (++calls === 2) throw new Error('engine crashed');
    return 'Hello there.';
  }, { vocabulary: () => '', onUpdate: () => {} });
  await feed(s, tone(2.5));
  assert.equal(await s.finish(), 'Hello there.');
  assert.ok(calls >= 3);
});

console.log(`\n${passed} passed`);

// ---------- optional: real engine, real recording ----------
const liveArg = process.argv.indexOf('--live');
if (liveArg > 0) {
  const wavPath = process.argv[liveArg + 1];
  const modelsDir = process.env.VOICEFLOW_MODELS_DIR || path.join(process.env.APPDATA, 'Voice Flow', 'models');
  const model = ['ggml-base.en-q5_1.bin', 'ggml-base-q5_1.bin'].map((f) => path.join(modelsDir, f)).find((f) => fs.existsSync(f));
  if (!model) throw new Error(`No model in ${modelsDir}`);
  const exe = path.resolve('resources/whisper/voiceflow-engine.exe');
  const server = new WhisperServer(() => ({ exe, model, language: 'en', threads: Math.min(8, os.cpus().length) }));
  const tLoad = Date.now();
  await server.ensure();
  console.log(`\nreal engine: ${path.basename(model)} loaded in ${Date.now() - tLoad} ms`);
  const pcm = pcmFromWav(fs.readFileSync(wavPath));
  const t0 = Date.now();
  let first = 0;
  let last = '';
  const s = new StreamSession((p, o) => server.infer(p, o), {
    vocabulary: () => '',
    onUpdate: (u) => {
      const shown = `${u.committed} ${u.confirmed} [${u.tentative}]`.replace(/\s+/g, ' ').trim();
      if (shown === last) return;
      last = shown;
      if (!first && (u.confirmed || u.tentative || u.committed)) first = Date.now() - t0;
      console.log(`  ${String(((Date.now() - t0) / 1000).toFixed(2)).padStart(6)}s  ${shown}`);
    },
  });
  await feed(s, pcm, 1); // real-time, like a microphone
  const tRelease = Date.now();
  const text = await s.finish(pcm);
  const releaseMs = Date.now() - tRelease;
  console.log(`  audio ${(pcm.length / SAMPLE_RATE).toFixed(1)} s · first words after ${first} ms · text ready ${releaseMs} ms after release · ${s.passes} passes, avg ${Math.round(s.passMs / s.passes)} ms`);
  console.log(`  final: ${text}`);
  server.stop();
  assert.ok(/meeting/i.test(text) && /friday/i.test(text), 'final transcript has the key words');
}
