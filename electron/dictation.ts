// The dictation pipeline: record → transcribe (live, while speaking) → clean → insert → remember.
import { clipboard } from 'electron';
import type { AppCategory, HistoryItem, OverlayCommand } from '../src/shared/types';
import { aiAvailable, polish, runCommand } from './ai';
import { countWords, rawClean, smartClean, type CleanupContext } from './cleanup';
import { insertText, readSelection } from './insert';
import { LiveTyper } from './livetype';
import { resolveModel } from './models';
import { store } from './store';
import { StreamSession, type LiveUpdate } from './streaming';
import { engine, engineLabel, transcribe, vocabularyPrompt } from './transcribe';
import { pcmFromWav } from './whisperServer';
import { getForegroundApp, isDesktopOrShell, type ForegroundApp } from './win32';

type Mode = 'hold' | 'handsFree' | 'command';

const CATEGORY_RULES: { cat: AppCategory; exe: RegExp; title?: RegExp }[] = [
  { cat: 'code', exe: /^(code|code - insiders|cursor|windsurf|zed|devenv|idea64|pycharm64|webstorm64|rider64|clion64|goland64|phpstorm64|studio64|sublime_text|windowsterminal|wt|powershell|pwsh|cmd|conhost|warp|alacritty|wezterm-gui|kitty)\.exe$/ },
  { cat: 'email', exe: /^(outlook|olk|hxoutlook|thunderbird|mailspring|em client|mailbird)\.exe$/, title: /\b(gmail|outlook|inbox|yahoo mail|proton mail|compose)\b/i },
  { cat: 'work', exe: /^(slack|teams|ms-teams|zoom|webex|mattermost|lark|feishu)\.exe$/, title: /\b(slack|microsoft teams|google chat|mattermost)\b/i },
  { cat: 'personal', exe: /^(whatsapp|telegram|discord|signal|messenger|line|viber|wechat|instagram)\.exe$/, title: /\b(whatsapp|messenger|telegram|discord|instagram|signal)\b/i },
];

export function categorize(app: ForegroundApp): AppCategory {
  for (const r of CATEGORY_RULES) if (r.exe.test(app.exe)) return r.cat;
  for (const r of CATEGORY_RULES) if (r.title && r.title.test(app.title)) return r.cat;
  return 'other';
}

// Proper names for apps whose file name reads badly ("msedge" → "Edge").
const APP_NAMES: Record<string, string> = {
  code: 'VS Code', 'code - insiders': 'VS Code Insiders', msedge: 'Edge', chrome: 'Chrome', firefox: 'Firefox', brave: 'Brave',
  whatsapp: 'WhatsApp', winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', onenote: 'OneNote', olk: 'Outlook',
  outlook: 'Outlook', hxoutlook: 'Mail', 'ms-teams': 'Teams', teams: 'Teams', notepad: 'Notepad', windowsterminal: 'Terminal',
  wt: 'Terminal', chatgpt: 'ChatGPT', claude: 'Claude', devenv: 'Visual Studio', idea64: 'IntelliJ IDEA', pycharm64: 'PyCharm',
  sublime_text: 'Sublime Text', obs64: 'OBS', telegram: 'Telegram', discord: 'Discord', slack: 'Slack', zoom: 'Zoom', notion: 'Notion',
};

function appLabel(app: ForegroundApp): string {
  if (!app.exe) return '';
  const base = app.exe.replace(/\.exe$/, '');
  return APP_NAMES[base] ?? base.charAt(0).toUpperCase() + base.slice(1);
}

function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export interface DictationDeps {
  overlay(cmd: OverlayCommand): void;
  changed(): void;
  notify(title: string, body: string): void;
}

const MAX_HANDS_FREE_MS = 10 * 60_000;
/** The only window a self-test (dry run) may type or paste into. */
const TEST_WINDOW = 'VF Test Target';

export class Dictation {
  status: 'idle' | 'recording' | 'processing' = 'idle';
  mode: Mode | null = null;
  private target: ForegroundApp | null = null;
  private startedAt = 0;
  private maxTimer: NodeJS.Timeout | null = null;
  lastText = '';

  // Live (streaming) state for the current dictation.
  private sessionId = 0;
  private stream: StreamSession | null = null;
  private typer: LiveTyper | null = null;
  private ctx: CleanupContext | null = null;
  /** Self-test: never paste or type, except into the private test window. */
  dryRun = false;

  constructor(private deps: DictationDeps) {}

  busy(): 'idle' | Mode | 'processing' {
    if (this.status === 'processing') return 'processing';
    if (this.status === 'recording') return this.mode ?? 'hold';
    return 'idle';
  }

  private cleanupContext(category: AppCategory): CleanupContext {
    const s = store.settings;
    return { dictionary: store.data.dictionary, snippets: store.data.snippets, tone: s.tones[category], language: s.language, codeMode: category === 'code' };
  }

  /** Sets up live transcription (offline engine only). Returns true when the dictation is live. */
  private begin(mode: Mode): boolean {
    this.sessionId++;
    this.status = 'recording';
    this.mode = mode;
    this.target = getForegroundApp();
    this.startedAt = Date.now();
    this.ctx = this.cleanupContext(mode === 'command' ? 'other' : categorize(this.target));
    this.stream = null;
    this.typer = null;
    const s = store.settings;
    if (s.engine === 'local' && resolveModel(s.localModel, s.language)) {
      void engine.ensure().catch(() => undefined); // loads in parallel with the microphone if it was unloaded
      this.stream = new StreamSession((pcm, o) => engine.infer(pcm, o), {
        vocabulary: vocabularyPrompt,
        keepCase: (w) => store.data.dictionary.some((d) => d.word.toLowerCase() === w.toLowerCase()),
        onUpdate: (u) => this.onLive(u),
        log: process.env.VOICEFLOW_DEBUG ? (m) => console.log('[live]', m) : undefined,
      });
      if (mode === 'handsFree') this.startTyping();
    }
    return !!this.stream;
  }

  start(mode: Mode) {
    if (this.status !== 'idle') return;
    const live = this.begin(mode);
    const s = store.settings;
    this.deps.overlay({ type: 'start', mode, deviceId: s.micDeviceId, sounds: s.sounds, show: s.showOverlay, session: this.sessionId, live: live && s.liveCaption });
    clearTimeout(this.maxTimer!);
    this.maxTimer = setTimeout(() => this.stop(), MAX_HANDS_FREE_MS);
    this.deps.changed();
  }

  /**
   * Hands-free mode types settled words straight into the app while you talk. Not in
   * push-to-talk: the held shortcut keys would turn typed letters into shortcuts.
   */
  private startTyping() {
    const s = store.settings;
    const t = this.target;
    if (this.typer || !this.stream || !t || !s.liveTyping || s.cleanup === 'ai' || isDesktopOrShell(t)) return;
    if (this.dryRun && t.title !== TEST_WINDOW) return;
    this.typer = new LiveTyper(t.handle);
    this.onLive(this.stream.snapshot());
  }

  switchMode(mode: Mode) {
    if (this.status !== 'recording') return;
    this.mode = mode;
    if (mode === 'handsFree') this.startTyping();
    this.deps.overlay({ type: 'mode', mode });
  }

  /** Audio from the recorder while it is still recording (16 kHz mono PCM). */
  pushAudio(session: number, data: Buffer) {
    if (session !== this.sessionId || !this.stream || this.status === 'idle') return;
    const copy = new Uint8Array(data.length & ~1);
    copy.set(data.subarray(0, copy.length));
    this.stream.push(new Int16Array(copy.buffer));
  }

  private liveText(rawText: string): string {
    if (!this.ctx || !rawText.trim()) return '';
    return store.settings.cleanup === 'raw' ? rawClean(rawText, this.ctx) : smartClean(rawText, this.ctx, { partial: true });
  }

  private onLive(u: LiveUpdate) {
    if (this.status === 'idle') return;
    const settled = this.liveText(`${u.committed} ${u.confirmed}`);
    if (this.typer && this.mode === 'handsFree' && this.status === 'recording') this.typer.update(settled);
    if (store.settings.liveCaption && this.mode !== 'command') {
      this.deps.overlay({ type: 'live', text: settled, tentative: u.tentative, typing: !!this.typer && !this.typer.lost });
    }
  }

  /** Ends recording; the overlay replies with the audio via handleAudio(). */
  stop() {
    if (this.status !== 'recording') return;
    clearTimeout(this.maxTimer!);
    this.status = 'processing';
    this.deps.overlay({ type: 'stop' });
    this.deps.changed();
  }

  cancel() {
    if (this.status === 'idle') return;
    clearTimeout(this.maxTimer!);
    this.stream?.cancel();
    this.typer?.undo(); // "cancel" means nothing gets written
    this.deps.overlay({ type: 'cancel' });
    this.reset();
  }

  private reset() {
    this.status = 'idle';
    this.mode = null;
    this.target = null;
    this.stream = null;
    this.typer = null;
    this.ctx = null;
    this.deps.changed();
  }

  /** Developer self-test: a dictation fed from a WAV file instead of the microphone. */
  beginExternal(mode: Mode = 'hold'): number {
    this.begin(mode);
    return this.sessionId;
  }

  stopExternal() {
    this.status = 'processing';
  }

  /** Recording failed in the overlay (no mic permission, device unplugged...). */
  recordingFailed(message: string) {
    clearTimeout(this.maxTimer!);
    this.stream?.cancel();
    this.deps.overlay({ type: 'error', message });
    this.reset();
  }

  async handleAudio(wav: Buffer, durationMs: number, speechMs: number) {
    if (this.status !== 'processing') return;
    const mode = this.mode ?? 'hold';
    const target = this.target ?? getForegroundApp();
    const stream = this.stream;
    const typer = this.typer;
    const releasedAt = Date.now();
    this.deps.overlay({ type: 'processing' });
    const s = store.settings;
    const category = mode === 'command' ? 'other' : categorize(target);
    const item: HistoryItem = {
      id: Math.random().toString(36).slice(2, 10),
      at: Date.now(),
      raw: '',
      text: '',
      app: appLabel(target),
      category,
      durationMs,
      words: 0,
      engine: '',
      mode: mode === 'command' ? 'command' : 'dictation',
      status: 'empty',
      polished: false,
    };

    try {
      if (durationMs < 350 || speechMs < 220) {
        stream?.cancel();
        typer?.undo();
        this.deps.overlay({ type: 'error', message: "Didn't hear anything. Check your mic." });
        return;
      }
      let raw = '';
      if (stream) {
        try {
          raw = await stream.finish(pcmFromWav(wav));
          item.engine = `${engineLabel()} · live`;
        } catch (e) {
          // The live engine failed: transcribe the whole recording in one go instead.
          if (process.env.VOICEFLOW_DEBUG) console.log('[live] failed, falling back:', (e as Error)?.message);
          ({ text: raw, engine: item.engine } = await transcribe(wav, durationMs));
        }
      } else {
        ({ text: raw, engine: item.engine } = await transcribe(wav, durationMs));
      }
      item.raw = raw;
      const ctx = this.ctx ?? this.cleanupContext(category);

      let text: string;
      if (mode === 'command') {
        const instruction = rawClean(raw, ctx);
        if (!instruction) throw new Error("Didn't catch the instruction.");
        const selection = await readSelection();
        text = await runCommand(instruction, selection);
        item.polished = true;
      } else if (s.cleanup === 'raw') {
        text = rawClean(raw, ctx);
      } else {
        const smart = smartClean(raw, ctx);
        if (s.cleanup === 'ai' && smart && aiAvailable()) {
          const p = await polish(raw, smart, { tone: ctx.tone, app: item.app, codeMode: !!ctx.codeMode });
          text = p.text;
          item.polished = p.polished;
          if (p.note) item.error = p.note;
        } else {
          text = smart;
        }
      }

      item.text = text;
      if (!text) {
        typer?.undo();
        this.deps.overlay({ type: 'error', message: "Didn't catch any words." });
        return;
      }

      // Remember before inserting so a crash or a lost focus can never lose a dictation.
      this.lastText = text;
      item.words = countWords(text);
      if (typer && typer.typed && mode === 'handsFree') {
        // Most of it is already typed: only the last words (and any corrections) remain.
        if (await typer.finish(text)) item.status = 'pasted';
        else {
          if (!this.dryRun) await clipboard.writeText(text);
          item.status = 'copied';
          this.deps.notify('Copied to clipboard', 'You switched windows while dictating, so the full text is on your clipboard. Press Ctrl+V to paste.');
        }
      } else if (this.dryRun) {
        // Self-test: paste for real only into the private test window, and only while it has focus.
        const fg = getForegroundApp();
        const intoTestWindow = fg.title === TEST_WINDOW && !!target && fg.handle === target.handle;
        item.status = intoTestWindow ? await insertText(text, s.keepClipboard) : 'pasted';
      } else {
        item.status = await insertText(text, s.keepClipboard);
        if (item.status === 'copied') this.deps.notify('Copied to clipboard', 'No text box was focused, so Voice Flow copied your words. Press Ctrl+V to paste.');
      }
      this.deps.overlay({ type: 'done', text, status: item.status });
      if (process.env.VOICEFLOW_DEBUG) console.log('[live] text ready', Date.now() - releasedAt, 'ms after release');

      const st = store.data.stats;
      st.totalWords += item.words;
      st.totalSessions += 1;
      st.totalSpeakingMs += durationMs;
      st.days[dayKey()] = (st.days[dayKey()] ?? 0) + item.words;
    } catch (e: any) {
      item.status = 'error';
      item.error = e?.message ?? String(e);
      this.deps.overlay({ type: 'error', message: item.error!.slice(0, 140) });
    } finally {
      if (process.env.VOICEFLOW_DEBUG) console.log('[dictation]', JSON.stringify({ status: item.status, durationMs, speechMs, ms: Date.now() - releasedAt, raw: item.raw, text: item.text, error: item.error }));
      if (store.settings.historyRetentionDays !== 0 && (item.raw || item.status === 'error')) {
        store.data.history.unshift(item);
        if (store.data.history.length > 2000) store.data.history.length = 2000;
      }
      store.saveData();
      this.reset();
    }
  }

  async pasteLast() {
    if (!this.lastText) {
      const last = store.data.history.find((h) => h.text);
      if (!last) return;
      this.lastText = last.text;
    }
    await insertText(this.lastText, store.settings.keepClipboard);
  }
}
