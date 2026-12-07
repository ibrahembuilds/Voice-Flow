// Narrow, typed bridge between the renderer windows and the main process.
import { contextBridge, ipcRenderer } from 'electron';
import type { AppState, DownloadProgress, HotkeyId, OverlayCommand, PolishProvider, Settings, Snippet } from '../src/shared/types';

type Unsub = () => void;
function on<T>(channel: string, cb: (v: T) => void): Unsub {
  const listener = (_: unknown, v: T) => cb(v);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  getState: (): Promise<AppState> => ipcRenderer.invoke('state:get'),
  onState: (cb: (s: AppState) => void) => on('state', cb),
  setSettings: (patch: Partial<Settings>) => ipcRenderer.invoke('settings:set', patch),
  setSecret: (name: 'groq' | 'openai' | 'anthropic', value: string) => ipcRenderer.invoke('secret:set', name, value),
  testKey: (name: 'groq' | 'openai' | 'anthropic'): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('key:test', name),
  testAI: (p: PolishProvider): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('ai:test', p),
  addWord: (word: string, sayAs: string[]) => ipcRenderer.invoke('dict:add', word, sayAs),
  removeWord: (id: string) => ipcRenderer.invoke('dict:remove', id),
  saveSnippet: (s: Partial<Snippet> & { trigger: string; text: string }) => ipcRenderer.invoke('snip:save', s),
  removeSnippet: (id: string) => ipcRenderer.invoke('snip:remove', id),
  removeHistory: (id: string) => ipcRenderer.invoke('history:remove', id),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  copy: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  downloadModel: (id: string) => ipcRenderer.invoke('models:download', id),
  cancelModel: (id: string) => ipcRenderer.invoke('models:cancel', id),
  deleteModel: (id: string) => ipcRenderer.invoke('models:delete', id),
  onModelProgress: (cb: (p: DownloadProgress) => void) => on('model-progress', cb),
  captureHotkey: (id: HotkeyId): Promise<number[] | null> => ipcRenderer.invoke('hotkey:capture', id),
  resetHotkeys: () => ipcRenderer.invoke('hotkey:reset'),
  toggleDictation: () => ipcRenderer.invoke('dictation:toggle'),
  openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url),
  openDataFolder: () => ipcRenderer.invoke('app:open-data'),
  eraseData: () => ipcRenderer.invoke('data:erase'),
  quit: () => ipcRenderer.invoke('app:quit'),
  // overlay window
  onOverlay: (cb: (c: OverlayCommand) => void) => on('overlay', cb),
  sendAudio: (data: ArrayBuffer, durationMs: number, speechMs: number) => ipcRenderer.invoke('overlay:audio', data, durationMs, speechMs),
  sendChunk: (session: number, pcm: ArrayBuffer) => ipcRenderer.send('overlay:chunk', session, pcm),
  recordingFailed: (message: string) => ipcRenderer.invoke('overlay:failed', message),
  hideOverlay: () => ipcRenderer.invoke('overlay:hide'),
  debug: (msg: string) => ipcRenderer.send('overlay:debug', msg),
};

contextBridge.exposeInMainWorld('vf', api);
export type VoiceFlowApi = typeof api;
