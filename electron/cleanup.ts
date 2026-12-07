// Deterministic, offline cleanup of a raw transcript.
// Runs in a few milliseconds and never changes the meaning of what was said:
// it only removes fillers/stutters, applies spoken edit commands, fixes spacing
// and capitalisation, applies the personal dictionary and expands snippets.
import type { DictionaryEntry, Snippet, Tone } from '../src/shared/types';

export interface CleanupContext {
  dictionary: DictionaryEntry[];
  snippets: Snippet[];
  tone: Tone;
  language: string;
  /** Code editors / terminals: keep text literal, no tone changes. */
  codeMode?: boolean;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Things whisper emits for silence or noise that should never be typed. */
const NON_SPEECH = /\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE|APPLAUSE|LAUGHTER)[^\]]*\]|\((?:music|silence|noise|inaudible|applause|laughs?|coughs?|sighs?|background noise)[^)]*\)|\*[^*]{1,30}\*/gi;

/** Common whisper hallucinations on near-silent clips. Only dropped when they are the whole transcript. */
const HALLUCINATIONS = [
  'thank you.', 'thank you', 'thanks for watching!', 'thanks for watching.', 'thank you for watching.',
  'you', 'bye.', 'bye!', '.', 'please subscribe.', 'subtitles by the amara.org community',
];

export function isLikelyHallucination(text: string): boolean {
  const t = text.trim().toLowerCase();
  return t.length === 0 || HALLUCINATIONS.includes(t);
}

const FILLERS = /(^|[\s,.;!?])(?:u+m+|u+h+m*|e+r+m+|e+h+|a+h+|h+m+|m+h*m+|mm+-?hmm)(?=$|[\s,.;!?])[,]?/gi;

/** Words that are legitimately doubled in normal speech ("had had", "that that", "very very"). */
const KEEP_DOUBLES = new Set(['had', 'that', 'is', 'very', 'really', 'so', 'no', 'bye', 'ha', 'ho', 'la', 'yeah', 'yes', 'go', 'knock', 'tut', 'well']);

function removeStutters(text: string): string {
  return text.replace(/\b([\p{L}']+)(?:[\s,]+\1\b)+/giu, (m, w: string) => (KEEP_DOUBLES.has(w.toLowerCase()) ? m : w));
}

/** "...first idea. scratch that. second idea" → "...second idea" */
function applyScratchThat(text: string): string {
  const re = /[,.]?\s*\b(?:scratch that|delete that|strike that)\b[.,!]?\s*/i;
  let out = text;
  for (let guard = 0; guard < 10; guard++) {
    const m = re.exec(out);
    if (!m) break;
    const before = out.slice(0, m.index);
    const after = out.slice(m.index + m[0].length);
    // Drop back to the end of the previous sentence (or line).
    const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '), before.lastIndexOf('\n'));
    const kept = cut >= 0 ? before.slice(0, cut + 1) : '';
    out = (kept + ' ' + after).trim();
  }
  return out;
}

function applyVoiceCommands(text: string): string {
  return text
    .replace(/\s*\bnew paragraph\b[.,]?\s*/gi, '\n\n')
    .replace(/\s*\bnew line\b[.,]?\s*/gi, '\n');
}

function applyDictionary(text: string, dict: DictionaryEntry[]): string {
  let out = text;
  for (const entry of dict) {
    const word = entry.word.trim();
    if (!word) continue;
    for (const variant of entry.sayAs) {
      const v = variant.trim();
      if (!v) continue;
      const parts = v.split(/\s+/).map(escapeRe).join('[\\s-]+');
      out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${parts}(?![\\p{L}\\p{N}])`, 'giu'), word);
    }
    // Same word, wrong casing / spacing: "github" or "git hub" → "GitHub".
    const loose = word.split(/(?=[A-Z])|\s+/).filter(Boolean).map(escapeRe).join('\\s?');
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${loose}(?![\\p{L}\\p{N}])`, 'giu'), word);
  }
  return out;
}

const SNIPPET_MARK = (i: number) => `\u0001${i}\u0001`;

function markSnippets(text: string, snippets: Snippet[]): { text: string; used: Snippet[] } {
  let out = text;
  const used: Snippet[] = [];
  // Longest trigger first so "my work email" wins over "my email".
  const sorted = [...snippets].filter((s) => s.trigger.trim()).sort((a, b) => b.trigger.length - a.trigger.length);
  for (const s of sorted) {
    const words = s.trigger.trim().toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRe).join('[\\s,.-]+')}(?![\\p{L}\\p{N}])[.!]?`, 'giu');
    if (re.test(out)) {
      used.push(s);
      out = out.replace(re, SNIPPET_MARK(used.length - 1));
    }
  }
  return { text: out, used };
}

function restoreSnippets(text: string, used: Snippet[]): string {
  return text.replace(/\u0001(\d+)\u0001/g, (_, i) => used[Number(i)]?.text ?? '');
}

function fixSpacingAndCaps(text: string, english: boolean): string {
  let out = text
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([,.;:!?%)])/g, '$1')
    .replace(/([,;:])(?=[\p{L}])/gu, '$1 ')
    .replace(/,\s*([.!?])/g, '$1')
    .replace(/([.!?]){2,}/g, '$1')
    .replace(/^[\s,.;:]+/, '')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .trim();
  // Capitalise sentence starts.
  out = out.replace(/(^|[.!?]\s+|\n+)(\p{Ll})/gu, (_, p: string, c: string) => p + c.toUpperCase());
  if (english) out = out.replace(/\bi(?=\b|')/g, 'I');
  return out;
}

/**
 * `partial`: the speaker is still talking (live text). Rules that depend on where the text
 * ends (adding or dropping the final period) wait for the end, so live text never flickers.
 */
function applyTone(text: string, tone: Tone, english: boolean, partial = false): string {
  if (!text) return text;
  if (tone === 'formal') {
    if (partial) return text;
    return /[.!?:)\]"'\u0001]$/.test(text) || text.includes('\n') ? text : text + '.';
  }
  const singleSentence = !/[.!?]\s+\S/.test(text);
  let out = text;
  if (singleSentence && !partial) out = out.replace(/\.$/, '');
  if (tone === 'very-casual') {
    // Lower-case sentence starts, except "I" and words that look like names/acronyms.
    out = out.replace(/(^|[.!?]\s+|\n+)(\p{Lu})(\p{Ll}*)/gu, (m, p: string, c: string, rest: string) => {
      const word = c + rest;
      if (english && word === 'I') return m;
      return p + c.toLowerCase() + rest;
    });
    if (!partial) out = out.replace(/\.(?=\s*$)/, '');
  }
  return out;
}

export function smartClean(raw: string, ctx: CleanupContext, opts: { partial?: boolean } = {}): string {
  const english = ctx.language === 'en' || ctx.language === 'auto';
  let t = raw.replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  if (isLikelyHallucination(t)) return '';
  t = applyScratchThat(t);
  t = t.replace(FILLERS, '$1');
  t = removeStutters(t);
  t = applyVoiceCommands(t);
  t = applyDictionary(t, ctx.dictionary);
  const marked = markSnippets(t, ctx.snippets);
  t = fixSpacingAndCaps(marked.text, english);
  if (!ctx.codeMode) t = applyTone(t, ctx.tone, english, opts.partial);
  return restoreSnippets(t, marked.used).trim();
}

/** Minimal pass for "Raw" mode: only removes non-speech tags and expands snippets/dictionary. */
export function rawClean(raw: string, ctx: CleanupContext): string {
  let t = raw.replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
  if (isLikelyHallucination(t)) return '';
  t = applyDictionary(t, ctx.dictionary);
  const marked = markSnippets(t, ctx.snippets);
  return restoreSnippets(marked.text, marked.used).trim();
}

export function countWords(text: string): number {
  const cjk = (text.match(/[぀-ヿ㐀-鿿가-힯]/g) ?? []).length;
  const latin = text.replace(/[぀-ヿ㐀-鿿가-힯]/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  return latin + Math.ceil(cjk / 2);
}
