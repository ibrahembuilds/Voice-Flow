// Unit tests for the offline cleanup engine (electron/cleanup.ts).
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const out = path.join(os.tmpdir(), `vf-cleanup-test-${process.pid}.mjs`);
await build({ entryPoints: ['electron/cleanup.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error' });
const { smartClean, rawClean, countWords, isLikelyHallucination } = await import(pathToFileURL(out).href);

const ctx = (over = {}) => ({ dictionary: [], snippets: [], tone: 'formal', language: 'auto', ...over });
let passed = 0;
function t(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓', name);
  } catch (e) {
    console.error('  ✗', name, '\n    ', e.message);
    process.exitCode = 1;
  }
}

console.log('cleanup engine');
t('removes fillers', () => assert.equal(smartClean('Um, so I think, uh, we should go.', ctx()), 'So I think, we should go.'));
t('removes stutters but keeps "had had"', () => {
  assert.equal(smartClean('I told the the team that it it works.', ctx()), 'I told the team that it works.');
  assert.equal(smartClean('She had had enough.', ctx()), 'She had had enough.');
});
t('scratch that removes the previous sentence', () =>
  assert.equal(smartClean('Let us meet on Monday. Scratch that. Let us meet on Tuesday.', ctx()), 'Let us meet on Tuesday.'));
t('new line / new paragraph', () => assert.equal(smartClean('Hi Sam, new paragraph thanks for the notes new line Bob', ctx()), 'Hi Sam,\n\nThanks for the notes\nBob'));
t('capitalises sentences and standalone i', () => assert.equal(smartClean("hello there. i think i'm ready", ctx()), "Hello there. I think I'm ready."));
t('fixes spacing before punctuation', () => assert.equal(smartClean('Wait , what ?', ctx()), 'Wait, what?'));
t('dictionary variants and casing', () => {
  const dictionary = [
    { id: '1', word: 'GitHub', sayAs: ['get hub'], addedAt: 0 },
    { id: '2', word: 'Kubernetes', sayAs: ['cooper netties'], addedAt: 0 },
  ];
  assert.equal(smartClean('push it to get hub and deploy on cooper netties', ctx({ dictionary })), 'Push it to GitHub and deploy on Kubernetes.');
  assert.equal(smartClean('open github now', ctx({ dictionary })), 'Open GitHub now.');
});
t('snippets expand and are not re-cased', () => {
  const snippets = [{ id: 's', trigger: 'my calendar link', text: 'https://cal.example.com/me/30min', addedAt: 0 }];
  assert.equal(smartClean('Here is my calendar link.', ctx({ snippets })), 'Here is https://cal.example.com/me/30min');
  assert.equal(smartClean('My calendar link', ctx({ snippets })), 'https://cal.example.com/me/30min');
});
t('casual drops trailing period on one-liners', () => assert.equal(smartClean('sounds good see you then.', ctx({ tone: 'casual' })), 'Sounds good see you then'));
t('very casual lower-cases but keeps I', () => assert.equal(smartClean('Yes. I can come tonight.', ctx({ tone: 'very-casual' })), 'yes. I can come tonight'));
t('code mode keeps text literal (no tone)', () => assert.equal(smartClean('rename getUser to fetchUser', ctx({ tone: 'very-casual', codeMode: true })), 'Rename getUser to fetchUser'));
t('drops whisper hallucinations on silence', () => {
  assert.equal(smartClean('Thank you.', ctx()), '');
  assert.equal(smartClean('[BLANK_AUDIO]', ctx()), '');
  assert.equal(isLikelyHallucination('Thanks for watching!'), true);
  assert.equal(smartClean('Thank you for the update on the budget.', ctx()), 'Thank you for the update on the budget.');
});
t('does not eat words containing filler letters', () => assert.equal(smartClean('The umbrella and the hummus are here.', ctx()), 'The umbrella and the hummus are here.'));
t('keeps non-English text intact', () => assert.equal(smartClean('estoy empezando con el proyecto.', ctx({ language: 'es' })), 'Estoy empezando con el proyecto.'));
t('raw mode only applies dictionary/snippets', () => {
  const dictionary = [{ id: '1', word: 'GitHub', sayAs: [], addedAt: 0 }];
  assert.equal(rawClean(' um open github ', ctx({ dictionary })), 'um open GitHub');
});
t('counts words incl. CJK', () => {
  assert.equal(countWords('Hello there, world!'), 3);
  assert.equal(countWords('你好世界'), 2);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
