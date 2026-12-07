// Real-time transcription of a recording while it is still being spoken.
//
// Audio arrives in small chunks. The current phrase (since the last pause) is re-transcribed
// as it grows; words that two consecutive passes agree on are "confirmed" and never change
// (LocalAgreement-2). When the speaker pauses, the phrase is committed and the next pass starts
// fresh, so every pass stays short (0.2-0.8 s on a laptop) and the text keeps up with speech.
// When the recording ends, usually nothing (or only the last phrase) is left to transcribe.
//
// Pure logic: the recognizer is injected, so this runs in tests without Electron.
import { isLikelyHallucination } from './cleanup';
import { isRepetitive, SAMPLE_RATE as SR, trimRepetition } from './whisperServer';

const FRAME = 320; // 20 ms analysis frames
const MIN_PASS_AUDIO = SR * 1.0; // Whisper guesses wildly on less than ~1 s of audio
const MIN_NEW_AUDIO = SR * 0.3; // new audio needed before another pass
const LEAD_IN = SR * 0.3; // silence kept in front of a new phrase

export type Recognizer = (pcm: Int16Array, o: { prompt: string; final: boolean; fullContext?: boolean }) => Promise<string>;

export interface LiveUpdate {
  /** Finished phrases (raw transcript). */
  committed: string;
  /** Words of the current phrase that will not change any more. */
  confirmed: string;
  /** The rest of the current phrase: may still change. */
  tentative: string;
}

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');

/** Number of leading words two hypotheses agree on (ignoring case and punctuation). */
export function agreedPrefix(a: string[], b: string[]): number {
  let i = 0;
  while (i < a.length && i < b.length && norm(a[i]) === norm(b[i])) i++;
  return i;
}

/**
 * Whisper sometimes repeats the context it was given (the end of the previous phrase) at the
 * start of the next phrase. Drops such an echo: the longest run of 2+ leading words of `next`
 * that equals the last words of `prev`.
 */
export function stripEcho(prev: string[], next: string[]): string[] {
  const max = Math.min(prev.length, next.length, 40);
  for (let k = max; k >= 2; k--) {
    let same = true;
    for (let i = 0; i < k && same; i++) same = norm(prev[prev.length - k + i]) === norm(next[i]);
    if (same) return next.slice(k);
  }
  return next;
}

/**
 * On short clips Whisper sometimes says a phrase twice in a row ("Budget is approved. Budget is
 * approved."). Removes a run of 3+ words that immediately repeats the run before it.
 */
export function collapseRepeats(words: string[]): string[] {
  let w = words;
  for (let changed = true; changed; ) {
    changed = false;
    outer: for (let k = Math.floor(w.length / 2); k >= 3; k--) {
      for (let i = 0; i + 2 * k <= w.length; i++) {
        let same = true;
        for (let j = 0; j < k && same; j++) same = norm(w[i + j]) === norm(w[i + k + j]);
        if (same) {
          w = [...w.slice(0, i + k), ...w.slice(i + 2 * k)];
          changed = true;
          break outer;
        }
      }
    }
  }
  return w;
}

// Sign-offs Whisper invents at the end of a clip (learned from video subtitles).
// Only phrases nobody dictates: a real "Thank you." at the end must stay.
const TAIL_HALLUCINATION = /\s*(?:thanks for watching[.!]?|thank you (?:so much )?for watching[.!]?|please subscribe[.!]?|subtitles by the amara\.org community\.?)\s*$/i;

/** Drops an invented sign-off ("Thanks for watching!") after real text. */
export function stripTailHallucination(text: string): string {
  const m = TAIL_HALLUCINATION.exec(text);
  if (!m || m.index === 0) return text;
  return text.slice(0, m.index).trim();
}

// Words a sentence does not end on: a period after them came from a pause, not a full stop.
const CONTINUES = new Set(
  ('a an the and or but of to for with at from about into than as if because whose whom ' +
    'i we they he she my our your their his her its is was should could would must might very really just please let\'s').split(' '),
);
// Sequence words often said as a phrase of their own: "First, ...", "Finally, ...".
const SEQUENCE = new Set('first second third fourth fifth next then finally also so well okay ok now anyway secondly thirdly lastly'.split(' '));
// Clause starters that continue the previous sentence after a comma: "..., which", "..., so I can".
// ("And", "But" and "So," also start real sentences after a pause, so they are not here.)
const CLAUSE = new Set('which who whose where while so because although though since unless whereas'.split(' '));
// Always capitalised, even mid-sentence ("... by | Friday").
const PROPER = new Set(
  ('monday tuesday wednesday thursday friday saturday sunday january february march april june july august ' +
    'september october november december').split(' '),
);
// Phrase starters that continue a sentence without a comma: "...move the launch | to next week".
const JOINS = new Set('to of for with than that as'.split(' '));

/**
 * Joins a new phrase to the text before it. When the speaker paused mid-sentence, Whisper ends
 * the first part with a period and starts the next with a capital ("I think we should. Move the
 * launch"); this repairs it to one sentence. Real sentence ends are left alone.
 */
export function joinPhrase(prev: string, next: string, keepCase: (word: string) => boolean = () => false): { prev: string; next: string } {
  const pw = prev.trim().split(/\s+/).filter(Boolean);
  // Whisper sometimes starts a continuation with its punctuation (", which should...").
  const lead = /^([,;:])\s*/.exec(next.trim());
  const nw = next.trim().replace(/^[,;:.]+\s*/, '').split(/\s+/).filter(Boolean);
  if (!pw.length || !nw.length) return { prev, next: nw.join(' ') };
  if (lead && /[.]$/.test(pw[pw.length - 1])) pw[pw.length - 1] = pw[pw.length - 1].replace(/[.]+$/, '') + lead[1];
  const last = pw[pw.length - 1];
  const lastWord = norm(last);
  const end = /[.!?]$/.test(last) ? last.slice(-1) : /[,;:]$/.test(last) ? ',' : '';
  if (end === '?' || end === '!') return { prev: pw.join(' '), next: nw.join(' ') };
  // "So, ..." with its own comma opens a new sentence; "so I can ..." continues the last one.
  const first = /,$/.test(nw[0]) ? '' : norm(nw[0]);
  const shortSequence = pw.length <= 2 && SEQUENCE.has(lastWord);
  const merge = end === ',' || end === '' || CONTINUES.has(lastWord) || shortSequence || CLAUSE.has(first) || JOINS.has(first);
  if (!merge) return { prev: pw.join(' '), next: nw.join(' ') };
  if (end !== ',') {
    const comma = shortSequence || (CLAUSE.has(first) && !CONTINUES.has(lastWord));
    pw[pw.length - 1] = last.replace(/[.]+$/, '') + (comma ? ',' : '');
  }
  const head = nw[0];
  const bare = head.replace(/[^\p{L}\p{N}'-]/gu, '');
  const protectedWord = /^I('|$)/.test(head) || (head.length > 1 && head === head.toUpperCase() && /\p{Lu}/u.test(head)) || PROPER.has(bare.toLowerCase()) || keepCase(bare);
  if (!protectedWord) nw[0] = head.charAt(0).toLowerCase() + head.slice(1);
  return { prev: pw.join(' '), next: nw.join(' ') };
}

/**
 * The same repair inside one transcription: a period after a word no sentence ends on ("we
 * should. Move the launch") came from a pause. Other sentence ends are left alone.
 */
export function repairSplitSentences(text: string, keepCase?: (word: string) => boolean): string {
  const parts = text.split(/(?<=\.)\s+/);
  let out = parts[0] ?? '';
  for (const part of parts.slice(1)) {
    const lastWord = norm(out.split(/\s+/).pop() ?? '');
    if (CONTINUES.has(lastWord)) {
      const j = joinPhrase(out, part, keepCase);
      out = `${j.prev} ${j.next}`;
    } else out += ` ${part}`;
  }
  return out;
}

export class StreamSession {
  private buf = new Int16Array(SR * 20);
  private len = 0;
  private rms: number[] = [];
  private framed = 0;
  private thresholdCache = { at: -1, value: 0.012 };

  private segStart = 0;
  private committed: string[] = [];
  private prevWords: string[] = [];
  private hypWords: string[] = [];
  private hypStart = -1;
  private hypEnd = 0;
  private confirmed: string[] = [];

  private busy = false;
  private ended = false;
  private cancelled = false;
  failed: Error | null = null;
  passes = 0;
  passMs = 0;

  constructor(
    private recognize: Recognizer,
    private opts: {
      vocabulary: () => string;
      onUpdate: (u: LiveUpdate) => void;
      log?: (msg: string) => void;
      /** Words whose capital letter must be kept when phrases are joined (names from the dictionary). */
      keepCase?: (word: string) => boolean;
    },
  ) {}

  get samples() {
    return this.len;
  }

  push(chunk: Int16Array) {
    if (this.ended || this.cancelled) return;
    this.append(chunk);
    this.kick();
  }

  cancel() {
    this.cancelled = true;
  }

  /** Raw transcript so far (finished phrases + confirmed words). */
  snapshot(): LiveUpdate {
    return { committed: this.committed.join(' '), confirmed: this.confirmed.join(' '), tentative: this.hypWords.slice(this.confirmed.length).join(' ') };
  }

  /**
   * Ends the recording and returns the full raw transcript.
   * `full` (the complete recording) fills in any audio the stream has not delivered yet.
   */
  async finish(full?: Int16Array): Promise<string> {
    if (full && full.length > this.len) this.append(full.subarray(this.len));
    this.ended = true;
    while (this.busy) await new Promise((r) => setTimeout(r, 5));
    if (this.failed) throw this.failed;
    if (this.cancelled) return '';
    const { speechMs, lastSpeechEnd } = this.speech(this.segStart, this.len);
    const current = this.hypStart === this.segStart && this.hypWords.length > 0;
    if (speechMs >= 120) {
      // Reuse the last pass if it already heard everything that was said; otherwise one final pass.
      const covered = current && this.hypEnd >= Math.min(this.len, lastSpeechEnd + SR * 0.1);
      if (!covered && this.len - this.segStart >= SR * 0.3) await this.pass(true);
      if (this.failed) throw this.failed;
      this.commit(this.len);
    } else if (current) {
      this.commit(this.len);
    }
    return this.committed.join(' ').replace(/\s+/g, ' ').trim();
  }

  // ---------- audio bookkeeping ----------

  private append(chunk: Int16Array) {
    if (this.len + chunk.length > this.buf.length) {
      const grown = new Int16Array(Math.max(this.buf.length * 2, this.len + chunk.length));
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
    this.buf.set(chunk, this.len);
    this.len += chunk.length;
    while (this.framed + FRAME <= this.len) {
      let sum = 0;
      for (let i = this.framed; i < this.framed + FRAME; i++) {
        const v = this.buf[i] / 32768;
        sum += v * v;
      }
      this.rms.push(Math.sqrt(sum / FRAME));
      this.framed += FRAME;
    }
  }

  /** Speech threshold relative to the room's noise floor (same rule as the recorder's level gate). */
  private threshold(): number {
    if (this.thresholdCache.at === this.rms.length) return this.thresholdCache.value;
    const sorted = [...this.rms].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.15)] ?? 0;
    const value = Math.max(0.012, Math.min(floor * 3, 0.04));
    this.thresholdCache = { at: this.rms.length, value };
    return value;
  }

  private speech(from: number, to: number) {
    const th = this.threshold();
    let frames = 0;
    let lastSpeechEnd = from;
    const end = Math.min(this.rms.length, Math.ceil(to / FRAME));
    for (let f = Math.floor(from / FRAME); f < end; f++) {
      if (this.rms[f] > th) {
        frames++;
        lastSpeechEnd = (f + 1) * FRAME;
      }
    }
    return { speechMs: frames * 20, lastSpeechEnd };
  }

  // ---------- scheduling ----------

  private kick(): void {
    if (this.busy || this.ended || this.cancelled || this.failed) return;
    const segLen = this.len - this.segStart;
    const { speechMs, lastSpeechEnd } = this.speech(this.segStart, this.len);

    if (speechMs < 120) {
      // Nothing said yet in this phrase: skip the silence so later passes stay short.
      if (segLen > SR * 2 && this.hypStart !== this.segStart) this.segStart = Math.max(this.segStart, this.len - LEAD_IN);
      return;
    }

    const current = this.hypStart === this.segStart && this.hypWords.length > 0;

    // The speaker paused: the phrase before the pause is finished. Commit it (transcribing exactly
    // up to the pause if the last pass does not match it), so the next passes start fresh and short.
    // Decided from the audio itself, so it works however long the passes take.
    const pause = this.findPause();
    if (pause) {
      const next = Math.max(pause.start + SR * 0.15, pause.end - LEAD_IN);
      if (current && this.hypEnd >= pause.start + SR * 0.15 && this.hypEnd <= pause.end + SR * 0.05) {
        this.commit(next);
        return this.kick();
      }
      const cutAt = Math.min(pause.end, pause.start + SR * 0.25);
      if (cutAt - this.segStart < SR * 0.3) {
        this.segStart = Math.floor(next); // a click or breath, not a phrase
        return this.kick();
      }
      void this.pass(false, cutAt).then(() => {
        if (this.hypStart === this.segStart && this.hypEnd === cutAt && !this.cancelled) this.commit(next);
        this.kick();
      });
      return;
    }
    // Very long phrase with no pause at all: commit what was heard so passes stay fast.
    if (current && segLen > SR * 25) {
      this.commit(this.hypEnd);
      return this.kick();
    }

    const fresh = current ? this.len - this.hypEnd : segLen;
    if (segLen < MIN_PASS_AUDIO || fresh < MIN_NEW_AUDIO || lastSpeechEnd <= this.segStart) return;
    // Nothing new said since the last pass (only trailing silence, where Whisper tends to loop).
    if (current && this.hypEnd >= lastSpeechEnd + SR * 0.1) return;
    void this.pass(false).then(() => this.kick());
  }

  /**
   * First pause in the current phrase: speech, then at least 0.5 s of silence (shorter once the
   * phrase is long, so passes stay fast). `end` is where speech resumes (or the end of the audio).
   */
  private findPause(): { start: number; end: number } | null {
    const th = this.threshold();
    const segLen = this.len - this.segStart;
    const need = Math.ceil((segLen > SR * 12 ? 200 : segLen > SR * 6 ? 300 : 500) / 20);
    let speechFrames = 0;
    let silent = 0;
    let pauseStart = -1;
    for (let f = Math.floor(this.segStart / FRAME); f < this.rms.length; f++) {
      if (this.rms[f] > th) {
        if (silent >= need && speechFrames >= 6) return { start: pauseStart * FRAME, end: f * FRAME };
        speechFrames++;
        silent = 0;
      } else {
        if (silent === 0) pauseStart = f;
        silent++;
      }
    }
    if (silent >= need && speechFrames >= 6) return { start: pauseStart * FRAME, end: this.len };
    return null;
  }

  private prompt(): string {
    const vocab = this.opts.vocabulary();
    // The end of what was already said keeps punctuation and capitals consistent across phrases.
    const context = this.committed.join(' ').slice(-220);
    return [vocab, context].filter(Boolean).join(' ').trim();
  }

  private async pass(final: boolean, endAt?: number) {
    this.busy = true;
    const start = this.segStart;
    const end = Math.floor(endAt ?? this.len);
    const pcm = this.buf.slice(start, end);
    const t0 = Date.now();
    // One retry: if the engine crashed it restarts on the next request, and the dictation goes on.
    const recognize: Recognizer = async (audio, o) => {
      try {
        return await this.recognize(audio, o);
      } catch (e: any) {
        if (this.cancelled) throw e;
        this.opts.log?.(`engine error, retrying: ${e?.message ?? e}`);
        return await this.recognize(audio, o);
      }
    };
    try {
      let text = await recognize(pcm, { prompt: this.prompt(), final });
      if (isRepetitive(text)) {
        // A looping partial over growing audio is just skipped; the next pass usually recovers. A
        // pass over fixed audio (up to a pause, or the final one) would loop the same way again,
        // so retry it without context and trim what still loops.
        if (!final && endAt === undefined) {
          this.opts.log?.(`pass ${((end - start) / SR).toFixed(1)}s skipped (repetitive): ${text.slice(0, 80)}`);
          return;
        }
        // Cutting the loop off usually leaves exactly what was said ("X. X. X..." → "X."). Only
        // when that is clearly too short for the speech heard, transcribe once more with the full
        // window and no context (a single decode: a looping decode runs to the token limit, so
        // retrying with temperature fallback could take 10+ seconds).
        const trimmed = trimRepetition(text);
        const speechSec = this.speech(start, end).speechMs / 1000;
        if (trimmed.split(/\s+/).filter(Boolean).length >= speechSec / 1.5) text = trimmed;
        else {
          text = await recognize(pcm, { prompt: '', final: false, fullContext: true });
          if (isRepetitive(text)) text = trimRepetition(text);
        }
        this.opts.log?.(`pass ${((end - start) / SR).toFixed(1)}s repetitive, kept: ${text}`);
      }
      if (this.cancelled || start !== this.segStart) return;
      text = stripTailHallucination(text);
      // Drop an echo of the previous phrase (Whisper repeating its context) and doubled phrases.
      const words = collapseRepeats(stripEcho(this.committed.join(' ').split(/\s+/).filter(Boolean).slice(-40), text.split(/\s+/).filter(Boolean)));
      this.prevWords = this.hypStart === start ? this.hypWords : [];
      this.hypWords = words;
      this.hypStart = start;
      this.hypEnd = end;
      // Confirm what two passes agree on, never the last word of a pass (it may be cut mid-word).
      const agreed = Math.min(agreedPrefix(this.prevWords, words), words.length - 1);
      if (agreed > this.confirmed.length) this.confirmed = words.slice(0, agreed);
      this.opts.log?.(`pass ${((end - start) / SR).toFixed(1)}s in ${Date.now() - t0}ms${final ? ' (final)' : ''}: ${text}`);
      this.emit();
    } catch (e: any) {
      this.failed = e instanceof Error ? e : new Error(String(e));
    } finally {
      this.passes++;
      this.passMs += Date.now() - t0;
      this.busy = false;
    }
  }

  private commit(nextStart: number) {
    const { speechMs } = this.speech(this.segStart, this.hypEnd || this.len);
    let text = this.hypStart === this.segStart ? this.hypWords.join(' ').trim() : '';
    // "Thank you." on a breath or a click is a Whisper hallucination, not speech.
    if (text && isLikelyHallucination(text) && speechMs < 600) text = '';
    if (text) text = repairSplitSentences(text, this.opts.keepCase);
    if (text && this.committed.length) {
      const joined = joinPhrase(this.committed[this.committed.length - 1], text, this.opts.keepCase);
      this.committed[this.committed.length - 1] = joined.prev;
      text = joined.next;
    }
    if (text) this.committed.push(text);
    this.segStart = Math.max(this.segStart, Math.floor(nextStart));
    this.prevWords = [];
    this.hypWords = [];
    this.confirmed = [];
    this.hypStart = -1;
    this.emit();
  }

  private emit() {
    this.opts.onUpdate(this.snapshot());
  }
}
