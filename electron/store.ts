// Local-only persistence. Everything lives in %APPDATA%\Voice Flow as JSON.
// API keys are encrypted with Windows DPAPI via Electron safeStorage.
import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { DictionaryEntry, HistoryItem, Settings, Snippet, Stats } from '../src/shared/types';

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  engine: 'local',
  localModel: 'base.en-q5_1',
  language: 'en',
  cleanup: 'smart',
  polishProvider: 'groq',
  polishModels: { groq: 'llama-3.3-70b-versatile', openai: 'gpt-5-mini', anthropic: 'claude-opus-5-5' },
  cloudModels: { groq: 'whisper-large-v3-turbo', openai: 'gpt-4o-mini-transcribe' },
  hotkeys: {
    hold: { keys: [0x11, 0x5b] }, // Ctrl + Win (push-to-talk)
    handsFree: { keys: [0x11, 0x5b, 0x20] }, // Ctrl + Win + Space (toggle)
    command: { keys: [0x11, 0x5b, 0x12] }, // Ctrl + Win + Alt (edit selection by voice)
    pasteLast: { keys: [0x12, 0x10, 0x5a] }, // Alt + Shift + Z
  },
  micDeviceId: 'default',
  sounds: true,
  launchAtLogin: true,
  keepClipboard: false,
  historyRetentionDays: -1,
  tones: { personal: 'casual', work: 'casual', email: 'formal', code: 'casual', other: 'formal' },
  showOverlay: true,
  theme: 'system',
  liveCaption: true,
  liveTyping: true,
  engineAlwaysReady: true,
};

interface DataFile {
  dictionary: DictionaryEntry[];
  snippets: Snippet[];
  history: HistoryItem[];
  stats: Stats;
}

const EMPTY_DATA: DataFile = {
  dictionary: [],
  snippets: [],
  history: [],
  stats: { totalWords: 0, totalSessions: 0, totalSpeakingMs: 0, days: {} },
};

type SecretName = 'groq' | 'openai' | 'anthropic';

function dir() {
  return app.getPath('userData');
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir(), file), 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, value: unknown) {
  const target = path.join(dir(), file);
  const tmp = target + '.tmp';
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

function mergeSettings(saved: Partial<Settings>): Settings {
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    polishModels: { ...DEFAULT_SETTINGS.polishModels, ...(saved.polishModels ?? {}) },
    cloudModels: { ...DEFAULT_SETTINGS.cloudModels, ...(saved.cloudModels ?? {}) },
    hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...(saved.hotkeys ?? {}) },
    tones: { ...DEFAULT_SETTINGS.tones, ...(saved.tones ?? {}) },
  };
}

class Store {
  settings: Settings = DEFAULT_SETTINGS;
  data: DataFile = structuredClone(EMPTY_DATA);
  private secrets: Partial<Record<SecretName, string>> = {};
  private timers = new Map<string, NodeJS.Timeout>();

  load() {
    this.settings = mergeSettings(readJson<Partial<Settings>>('settings.json', {}));
    const d = readJson<Partial<DataFile>>('data.json', {});
    this.data = { ...structuredClone(EMPTY_DATA), ...d, stats: { ...EMPTY_DATA.stats, ...(d.stats ?? {}) } };
    this.secrets = readJson('secrets.json', {});
    this.pruneHistory();
  }

  private schedule(name: string, fn: () => void) {
    clearTimeout(this.timers.get(name));
    this.timers.set(name, setTimeout(fn, 250));
  }

  saveSettings() {
    this.schedule('settings', () => writeJsonAtomic('settings.json', this.settings));
  }

  saveData() {
    this.schedule('data', () => writeJsonAtomic('data.json', this.data));
  }

  flush() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    writeJsonAtomic('settings.json', this.settings);
    writeJsonAtomic('data.json', this.data);
  }

  updateSettings(patch: Partial<Settings>) {
    this.settings = mergeSettings({ ...this.settings, ...patch });
    this.saveSettings();
    if ('historyRetentionDays' in patch) {
      this.pruneHistory();
      this.saveData();
    }
  }

  pruneHistory() {
    const days = this.settings.historyRetentionDays;
    if (days < 0) return;
    if (days === 0) {
      this.data.history = [];
      return;
    }
    const cutoff = Date.now() - days * 86400_000;
    this.data.history = this.data.history.filter((h) => h.at >= cutoff);
  }

  getSecret(name: SecretName): string {
    const enc = this.secrets[name];
    if (!enc) return '';
    try {
      if (enc.startsWith('enc:') && safeStorage.isEncryptionAvailable()) {
        return safeStorage.decryptString(Buffer.from(enc.slice(4), 'base64'));
      }
      if (enc.startsWith('b64:')) return Buffer.from(enc.slice(4), 'base64').toString('utf8');
    } catch {
      /* unreadable secret: treat as missing */
    }
    return '';
  }

  setSecret(name: SecretName, value: string) {
    const v = value.trim();
    if (!v) delete this.secrets[name];
    else if (safeStorage.isEncryptionAvailable()) this.secrets[name] = 'enc:' + safeStorage.encryptString(v).toString('base64');
    else this.secrets[name] = 'b64:' + Buffer.from(v).toString('base64');
    writeJsonAtomic('secrets.json', this.secrets);
  }

  hasSecret(name: SecretName) {
    return !!this.secrets[name];
  }

  eraseEverything() {
    this.data = structuredClone(EMPTY_DATA);
    this.secrets = {};
    writeJsonAtomic('secrets.json', {});
    this.saveData();
  }
}

export const store = new Store();
export type { SecretName };
