// Types shared between the Electron main process and the renderer windows.

export type Engine = 'local' | 'groq' | 'openai';
export type PolishProvider = 'groq' | 'openai' | 'anthropic';
export type CleanupLevel = 'raw' | 'smart' | 'ai';
export type Tone = 'formal' | 'casual' | 'very-casual';
export type AppCategory = 'personal' | 'work' | 'email' | 'code' | 'other';
export type HotkeyId = 'hold' | 'handsFree' | 'command' | 'pasteLast';

export interface Hotkey {
  /** Windows virtual-key codes that must all be held. */
  keys: number[];
}

export interface Settings {
  onboarded: boolean;
  engine: Engine;
  localModel: string;
  language: string; // 'auto' or ISO code
  cleanup: CleanupLevel;
  polishProvider: PolishProvider;
  polishModels: Record<PolishProvider, string>;
  cloudModels: { groq: string; openai: string };
  hotkeys: Record<HotkeyId, Hotkey>;
  micDeviceId: string;
  sounds: boolean;
  launchAtLogin: boolean;
  keepClipboard: boolean;
  historyRetentionDays: number; // -1 = forever, 0 = do not save
  tones: Record<AppCategory, Tone>;
  showOverlay: boolean;
  theme: 'system' | 'light' | 'dark';
  /** Show the words in the overlay while you speak (offline engine). */
  liveCaption: boolean;
  /** Hands-free mode: type settled words into the app while you speak (offline engine). */
  liveTyping: boolean;
  /** Keep the offline model loaded so dictation starts instantly (~150 MB RAM). Off: unloaded 2 min after use. */
  engineAlwaysReady: boolean;
}

export interface DictionaryEntry {
  id: string;
  word: string;
  /** Spellings the engine tends to produce instead (e.g. "get hub" for "GitHub"). */
  sayAs: string[];
  addedAt: number;
}

export interface Snippet {
  id: string;
  trigger: string;
  text: string;
  addedAt: number;
}

export interface HistoryItem {
  id: string;
  at: number;
  raw: string;
  text: string;
  app: string;
  category: AppCategory;
  durationMs: number;
  words: number;
  engine: string;
  mode: 'dictation' | 'command';
  status: 'pasted' | 'copied' | 'error' | 'empty';
  error?: string;
  polished: boolean;
}

export interface Stats {
  totalWords: number;
  totalSessions: number;
  totalSpeakingMs: number;
  /** words per local day, keyed YYYY-MM-DD */
  days: Record<string, number>;
}

export interface LocalModelInfo {
  id: string;
  file: string;
  label: string;
  description: string;
  sizeMB: number;
  englishOnly: boolean;
  installed: boolean;
  recommended: boolean;
}

export interface DownloadProgress {
  id: string;
  received: number;
  total: number;
  done: boolean;
  error?: string;
}

export interface AppState {
  settings: Settings;
  dictionary: DictionaryEntry[];
  snippets: Snippet[];
  history: HistoryItem[];
  stats: Stats;
  models: LocalModelInfo[];
  keys: Record<'groq' | 'openai' | 'anthropic', boolean>;
  version: string;
  status: DictationStatus;
  isPackaged: boolean;
  dataDir: string;
}

export type DictationStatus = 'idle' | 'recording' | 'processing';

/** Messages from main to the overlay window. */
export type OverlayCommand =
  | { type: 'start'; mode: 'hold' | 'handsFree' | 'command'; deviceId: string; sounds: boolean; show: boolean; session: number; live: boolean }
  | { type: 'stop' }
  | { type: 'cancel' }
  | { type: 'processing' }
  | { type: 'done'; text: string; status: HistoryItem['status'] }
  | { type: 'error'; message: string }
  | { type: 'mode'; mode: 'hold' | 'handsFree' | 'command' }
  | { type: 'hide' }
  /** Live transcript while recording: settled text, then words that may still change. */
  | { type: 'live'; text: string; tentative: string; typing: boolean };

export const VK_NAMES: Record<number, string> = {
  0x08: 'Backspace', 0x09: 'Tab', 0x0d: 'Enter', 0x10: 'Shift', 0x11: 'Ctrl', 0x12: 'Alt', 0x13: 'Pause',
  0x14: 'CapsLock', 0x1b: 'Esc', 0x20: 'Space', 0x21: 'PgUp', 0x22: 'PgDn', 0x23: 'End', 0x24: 'Home',
  0x25: 'Left', 0x26: 'Up', 0x27: 'Right', 0x28: 'Down', 0x2c: 'PrtSc', 0x2d: 'Insert', 0x2e: 'Delete',
  0x5b: 'Win', 0x5c: 'Win', 0x5d: 'Menu', 0xa0: 'Shift', 0xa1: 'RShift', 0xa2: 'Ctrl', 0xa3: 'RCtrl',
  0xa4: 'Alt', 0xa5: 'RAlt', 0xc0: '`', 0xba: ';', 0xbb: '=', 0xbc: ',', 0xbd: '-', 0xbe: '.', 0xbf: '/',
  0xdb: '[', 0xdc: '\\', 0xdd: ']', 0xde: "'",
};

export function vkName(vk: number): string {
  if (VK_NAMES[vk]) return VK_NAMES[vk];
  if (vk >= 0x30 && vk <= 0x39) return String.fromCharCode(vk);
  if (vk >= 0x41 && vk <= 0x5a) return String.fromCharCode(vk);
  if (vk >= 0x70 && vk <= 0x87) return `F${vk - 0x6f}`;
  if (vk >= 0x60 && vk <= 0x69) return `Num${vk - 0x60}`;
  return `Key${vk}`;
}

const MOD_ORDER = [0x11, 0xa2, 0xa3, 0x5b, 0x5c, 0x12, 0xa4, 0xa5, 0x10, 0xa0, 0xa1];
export function hotkeyLabel(h: Hotkey | undefined): string {
  if (!h || h.keys.length === 0) return 'Not set';
  const sorted = [...h.keys].sort((a, b) => {
    const ia = MOD_ORDER.indexOf(a), ib = MOD_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  return sorted.map(vkName).join(' + ');
}

export const CATEGORY_LABELS: Record<AppCategory, string> = {
  personal: 'Personal messages',
  work: 'Work chat',
  email: 'Email',
  code: 'Code & terminals',
  other: 'Everything else',
};

export const LANGUAGES: { code: string; name: string }[] = [
  { code: 'auto', name: 'Auto-detect' }, { code: 'en', name: 'English' }, { code: 'ar', name: 'Arabic' },
  { code: 'zh', name: 'Chinese' }, { code: 'nl', name: 'Dutch' }, { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' }, { code: 'hi', name: 'Hindi' }, { code: 'id', name: 'Indonesian' },
  { code: 'it', name: 'Italian' }, { code: 'ja', name: 'Japanese' }, { code: 'ko', name: 'Korean' },
  { code: 'ms', name: 'Malay' }, { code: 'fa', name: 'Persian' }, { code: 'pl', name: 'Polish' },
  { code: 'pt', name: 'Portuguese' }, { code: 'ru', name: 'Russian' }, { code: 'es', name: 'Spanish' },
  { code: 'sv', name: 'Swedish' }, { code: 'th', name: 'Thai' }, { code: 'tr', name: 'Turkish' },
  { code: 'uk', name: 'Ukrainian' }, { code: 'ur', name: 'Urdu' }, { code: 'vi', name: 'Vietnamese' },
];
