// Voice Flow: main process. Owns the tray, the windows, hotkeys and the dictation pipeline.
import Anthropic from '@anthropic-ai/sdk';
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, screen, session, shell, Tray } from 'electron';
import path from 'node:path';
import type { AppState, HotkeyId, OverlayCommand, PolishProvider, Settings, Snippet } from '../src/shared/types';
import { hotkeyLabel } from '../src/shared/types';
import { testProvider } from './ai';
import { applyWakeTask } from './autostart';
import { Dictation } from './dictation';
import { HotkeyEngine } from './hotkeys';
import { cancelDownload, deleteModel, downloadModel, listModels, resolveModel } from './models';
import { DEFAULT_SETTINGS, store, type SecretName } from './store';
import { engine, enginePidFile } from './transcribe';
import { pcmFromWav, WhisperServer } from './whisperServer';

// Tests run with their own data folder so they never touch the user's history or settings
// (and get their own single-instance lock, so they can run next to the installed app).
if (process.env.VOICEFLOW_USERDATA) app.setPath('userData', process.env.VOICEFLOW_USERDATA);

// Lean by design: software rendering avoids a GPU process (~100 MB) for a mostly idle tray app.
app.disableHardwareAcceleration();
app.setAppUserModelId('app.voiceflow.desktop');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const startHidden = process.argv.includes('--hidden');
const rendererDir = path.join(__dirname, '..', 'dist');
const preload = path.join(__dirname, 'preload.cjs');

let mainWin: BrowserWindow | null = null;
let overlayWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

function resource(name: string) {
  return app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), 'build', name);
}

// ---------- state broadcast ----------
function buildState(): AppState {
  return {
    settings: store.settings,
    dictionary: store.data.dictionary,
    snippets: store.data.snippets,
    history: store.data.history.slice(0, 500),
    stats: store.data.stats,
    models: listModels(store.settings.language),
    keys: { groq: store.hasSecret('groq'), openai: store.hasSecret('openai'), anthropic: store.hasSecret('anthropic') },
    version: app.getVersion(),
    status: dictation.status,
    isPackaged: app.isPackaged,
    dataDir: app.getPath('userData'),
  };
}

let broadcastTimer: NodeJS.Timeout | null = null;
function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('state', buildState());
    updateTray();
  }, 50);
}

// ---------- dictation ----------
const dictation = new Dictation({
  overlay: (cmd: OverlayCommand) => {
    if (process.env.VOICEFLOW_DEBUG) console.log('[overlay]', JSON.stringify(cmd));
    if (!overlayWin || overlayWin.isDestroyed()) createOverlay();
    if (cmd.type === 'start' && cmd.show) showOverlay();
    overlayWin!.webContents.send('overlay', cmd);
  },
  changed: broadcast,
  notify: (title, body) => {
    if (Notification.isSupported()) new Notification({ title, body, silent: true }).show();
  },
});

const hotkeys = new HotkeyEngine(() => store.settings.hotkeys, {
  isBusy: () => dictation.busy(),
  onHoldStart: () => dictation.start('hold'),
  onHoldEnd: (ms) => (ms < 250 ? dictation.cancel() : dictation.stop()),
  onHandsFreeToggle: () => {
    const b = dictation.busy();
    if (b === 'idle') dictation.start('handsFree');
    else if (b === 'hold') dictation.switchMode('handsFree');
    else if (b === 'handsFree') dictation.stop();
  },
  onCommandStart: () => {
    const b = dictation.busy();
    if (b === 'idle') dictation.start('command');
    else if (b === 'hold') dictation.switchMode('command');
  },
  onCommandEnd: (ms) => (ms < 250 ? dictation.cancel() : dictation.stop()),
  onPasteLast: () => void dictation.pasteLast(),
  onEscape: () => dictation.cancel(),
});

// ---------- windows ----------
function themeColors() {
  const dark = nativeTheme.shouldUseDarkColors;
  return dark ? { bg: '#111114', fg: '#ECEBE7' } : { bg: '#F7F6F2', fg: '#17171C' };
}

function createMainWindow() {
  if (mainWin && !mainWin.isDestroyed()) {
    if (mainWin.isMinimized()) mainWin.restore();
    mainWin.show();
    mainWin.focus();
    return;
  }
  const c = themeColors();
  const area = screen.getPrimaryDisplay().workAreaSize;
  mainWin = new BrowserWindow({
    width: Math.min(1120, area.width - 40),
    height: Math.min(780, area.height - 24),
    minWidth: Math.min(900, area.width - 40),
    minHeight: Math.min(600, area.height - 24),
    show: false,
    title: 'Voice Flow',
    backgroundColor: c.bg,
    icon: resource('icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: c.bg, symbolColor: c.fg, height: 44 },
    webPreferences: { preload, contextIsolation: true, sandbox: false, nodeIntegration: false, spellcheck: false },
  });
  mainWin.removeMenu();
  mainWin.loadFile(path.join(rendererDir, 'index.html'));
  mainWin.once('ready-to-show', () => (process.env.VOICEFLOW_UITEST ? mainWin?.showInactive() : mainWin?.show()));
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWin.webContents.on('will-navigate', (e) => e.preventDefault());
  // Closing the window frees its memory; Voice Flow keeps running in the tray.
  mainWin.on('closed', () => (mainWin = null));
}

function createOverlay() {
  overlayWin = new BrowserWindow({
    // Room for the live text above the pill. The window is transparent and click-through.
    width: 680,
    height: 210,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    fullscreenable: false,
    webPreferences: { preload, contextIsolation: true, sandbox: false, backgroundThrottling: false },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setIgnoreMouseEvents(true);
  overlayWin.setVisibleOnAllWorkspaces(true);
  overlayWin.loadFile(path.join(rendererDir, 'overlay.html'));
}

function showOverlay() {
  if (!overlayWin) return;
  const point = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(point).workArea;
  const [w, h] = overlayWin.getSize();
  overlayWin.setBounds({ x: Math.round(area.x + (area.width - w) / 2), y: Math.round(area.y + area.height - h - 12), width: w, height: h });
  overlayWin.showInactive();
}

// ---------- tray ----------
function updateTray() {
  if (!tray) return;
  const s = store.settings;
  const recording = dictation.status === 'recording';
  tray.setImage(nativeImage.createFromPath(resource(recording ? 'tray-rec.png' : 'tray.png')));
  tray.setToolTip(recording ? 'Voice Flow: listening…' : `Voice Flow: hold ${hotkeyLabel(s.hotkeys.hold)} to dictate`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Voice Flow', click: () => createMainWindow() },
      { type: 'separator' },
      { label: `Push to talk: ${hotkeyLabel(s.hotkeys.hold)}`, enabled: false },
      { label: recording ? 'Stop dictation' : 'Start hands-free dictation', click: () => (recording ? dictation.stop() : dictation.start('handsFree')) },
      { label: 'Paste last transcript', click: () => void dictation.pasteLast(), enabled: dictation.status === 'idle' },
      { type: 'separator' },
      {
        label: 'Engine',
        submenu: [
          { label: 'Offline (private)', type: 'radio', checked: s.engine === 'local', click: () => applySettings({ engine: 'local' }) },
          { label: 'Groq cloud', type: 'radio', checked: s.engine === 'groq', enabled: store.hasSecret('groq'), click: () => applySettings({ engine: 'groq' }) },
          { label: 'OpenAI cloud', type: 'radio', checked: s.engine === 'openai', enabled: store.hasSecret('openai'), click: () => applySettings({ engine: 'openai' }) },
        ],
      },
      { label: 'Launch at login', type: 'checkbox', checked: s.launchAtLogin, click: (i) => applySettings({ launchAtLogin: i.checked }) },
      { type: 'separator' },
      { label: 'Quit Voice Flow', click: () => { quitting = true; app.quit(); } },
    ]),
  );
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(resource('tray.png')));
  tray.on('click', () => createMainWindow());
  updateTray();
}

// ---------- settings side-effects ----------
function applyLoginItem() {
  if (!app.isPackaged) return; // never register the dev electron.exe as a startup app
  // enabled: true also re-enables it if it was switched off in Task Manager → Startup apps.
  app.setLoginItemSettings({ openAtLogin: store.settings.launchAtLogin, enabled: store.settings.launchAtLogin, path: process.execPath, args: ['--hidden'] });
  void applyWakeTask(store.settings.launchAtLogin);
}

function applyTheme() {
  nativeTheme.themeSource = store.settings.theme;
  if (mainWin && !mainWin.isDestroyed()) {
    const c = themeColors();
    mainWin.setTitleBarOverlay({ color: c.bg, symbolColor: c.fg, height: 44 });
    mainWin.setBackgroundColor(c.bg);
  }
}

// ---------- offline engine ----------
/** Keeps the speech model loaded (when enabled) so the first words appear right away. */
function applyEngine() {
  const s = store.settings;
  const usable = s.engine === 'local' && !!resolveModel(s.localModel, s.language);
  if (!usable) return engine.stop();
  if (s.engineAlwaysReady) void engine.ensure().catch((e) => console.warn('[engine]', e?.message));
  else if (engine.running) void engine.ensure().catch(() => undefined); // picks up model/language changes
}

/** "Free memory when idle": unload the model 2 minutes after the last dictation. */
setInterval(() => {
  if (!store.settings.engineAlwaysReady && engine.running && dictation.status === 'idle' && Date.now() - engine.lastUsed > 120_000) engine.stop();
}, 30_000).unref();

function applySettings(patch: Partial<Settings>) {
  store.updateSettings(patch);
  if ('launchAtLogin' in patch) applyLoginItem();
  if ('theme' in patch) applyTheme();
  if (['engine', 'localModel', 'language', 'engineAlwaysReady'].some((k) => k in patch)) applyEngine();
  broadcast();
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('state:get', () => buildState());
  ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => applySettings(patch));
  ipcMain.handle('secret:set', (_e, name: SecretName, value: string) => {
    store.setSecret(name, value);
    broadcast();
  });
  ipcMain.handle('key:test', async (_e, name: SecretName) => {
    try {
      const key = store.getSecret(name);
      if (!key) return { ok: false, message: 'No key saved.' };
      if (name === 'anthropic') {
        const client = new Anthropic({ apiKey: key, timeout: 15_000 });
        await client.models.list({ limit: 1 });
        return { ok: true, message: 'Key works.' };
      }
      const url = name === 'groq' ? 'https://api.groq.com/openai/v1/models' : 'https://api.openai.com/v1/models';
      const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
      return r.ok ? { ok: true, message: 'Key works.' } : { ok: false, message: `Rejected (HTTP ${r.status}).` };
    } catch (e: any) {
      return { ok: false, message: e?.message ?? String(e) };
    }
  });
  ipcMain.handle('ai:test', async (_e, provider: PolishProvider) => {
    try {
      return { ok: true, message: await testProvider(provider) };
    } catch (e: any) {
      return { ok: false, message: e?.message ?? String(e) };
    }
  });

  ipcMain.handle('dict:add', (_e, word: string, sayAs: string[]) => {
    const w = word.trim();
    if (!w) return;
    const existing = store.data.dictionary.find((d) => d.word.toLowerCase() === w.toLowerCase());
    if (existing) existing.sayAs = [...new Set([...existing.sayAs, ...sayAs.map((s) => s.trim()).filter(Boolean)])];
    else store.data.dictionary.unshift({ id: Math.random().toString(36).slice(2, 10), word: w, sayAs: sayAs.map((s) => s.trim()).filter(Boolean), addedAt: Date.now() });
    store.saveData();
    broadcast();
  });
  ipcMain.handle('dict:remove', (_e, id: string) => {
    store.data.dictionary = store.data.dictionary.filter((d) => d.id !== id);
    store.saveData();
    broadcast();
  });
  ipcMain.handle('snip:save', (_e, s: Snippet) => {
    const i = store.data.snippets.findIndex((x) => x.id === s.id);
    const clean = { ...s, trigger: s.trigger.trim(), text: s.text };
    if (i >= 0) store.data.snippets[i] = clean;
    else store.data.snippets.unshift({ ...clean, id: Math.random().toString(36).slice(2, 10), addedAt: Date.now() });
    store.saveData();
    broadcast();
  });
  ipcMain.handle('snip:remove', (_e, id: string) => {
    store.data.snippets = store.data.snippets.filter((d) => d.id !== id);
    store.saveData();
    broadcast();
  });
  ipcMain.handle('history:remove', (_e, id: string) => {
    store.data.history = store.data.history.filter((d) => d.id !== id);
    store.saveData();
    broadcast();
  });
  ipcMain.handle('history:clear', () => {
    store.data.history = [];
    store.saveData();
    broadcast();
  });
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(text));

  ipcMain.handle('models:download', (_e, id: string) => {
    void downloadModel(id, (p) => {
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('model-progress', p);
      if (p.done) {
        if (!p.error && !listModels().some((m) => m.installed && m.id === store.settings.localModel)) applySettings({ localModel: id });
        applyEngine();
        broadcast();
      }
    });
  });
  ipcMain.handle('models:cancel', (_e, id: string) => cancelDownload(id));
  ipcMain.handle('models:delete', (_e, id: string) => {
    engine.stop(); // release the file; restarted below with whatever model is left
    deleteModel(id);
    applyEngine();
    broadcast();
  });

  ipcMain.handle('hotkey:capture', async (_e, id: HotkeyId) => {
    const keys = await hotkeys.capture();
    if (keys.length === 0 || (keys.length === 1 && keys[0] === 0x1b)) return null; // nothing or Esc = cancel
    applySettings({ hotkeys: { ...store.settings.hotkeys, [id]: { keys } } });
    return keys;
  });
  ipcMain.handle('hotkey:reset', () => applySettings({ hotkeys: DEFAULT_SETTINGS.hotkeys }));

  ipcMain.handle('dictation:toggle', () => {
    if (dictation.status === 'idle') dictation.start('handsFree');
    else if (dictation.status === 'recording') dictation.stop();
  });

  ipcMain.handle('app:open-external', (_e, url: string) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
  });
  ipcMain.handle('app:open-data', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('data:erase', () => {
    store.eraseEverything();
    broadcast();
  });
  ipcMain.handle('app:quit', () => {
    quitting = true;
    app.quit();
  });

  // Overlay → main
  ipcMain.handle('overlay:audio', (_e, data: ArrayBuffer, durationMs: number, speechMs: number) =>
    dictation.handleAudio(Buffer.from(data), durationMs, speechMs),
  );
  ipcMain.on('overlay:chunk', (_e, session: number, data: ArrayBuffer) => dictation.pushAudio(session, Buffer.from(data)));
  ipcMain.handle('overlay:failed', (_e, message: string) => dictation.recordingFailed(message));
  ipcMain.handle('overlay:hide', () => overlayWin?.hide());
  ipcMain.on('overlay:debug', (_e, msg: string) => {
    if (process.env.VOICEFLOW_DEBUG) console.log('[overlay-debug]', msg);
  });
}

// ---------- lifecycle ----------
// Opening Voice Flow again shows the window; the wake task's quiet "--hidden" start does not.
app.on('second-instance', (_e, argv) => {
  if (!argv.includes('--hidden')) createMainWindow();
});
app.on('window-all-closed', () => {
  /* stay alive in the tray */
});
app.on('before-quit', () => {
  quitting = true;
  hotkeys.stop();
  engine.stop();
  store.flush();
});

app.whenReady().then(() => {
  store.load();
  nativeTheme.themeSource = store.settings.theme;
  nativeTheme.on('updated', applyTheme);

  // Microphone is the only permission Voice Flow ever asks for.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media' || permission === 'clipboard-sanitized-write'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  registerIpc();
  WhisperServer.killStale(enginePidFile());
  if (process.env.VOICEFLOW_SELFTEST) return void runSelfTest(process.env.VOICEFLOW_SELFTEST);
  // UI test (separate data folder only): just the window, shown without taking the focus. No
  // hotkeys, tray or engine, so it can never record or type while the real app is in use.
  if (process.env.VOICEFLOW_UITEST && process.env.VOICEFLOW_USERDATA) return void createMainWindow();
  createOverlay();
  createTray();
  applyLoginItem();
  hotkeys.start();
  applyEngine();
  // Laptop lid opened (wake from sleep) or screen unlocked: make sure everything is ready to dictate.
  const ready = () => {
    hotkeys.start();
    if (!overlayWin || overlayWin.isDestroyed()) createOverlay();
    applyEngine();
  };
  powerMonitor.on('resume', ready);
  powerMonitor.on('unlock-screen', ready);
  if (!startHidden || !store.settings.onboarded) createMainWindow();
});

/**
 * Developer self-test (only when VOICEFLOW_SELFTEST=<wav path> is set). Feeds a WAV file through
 * the real live pipeline at real-time speed, exactly like the microphone would, and logs timings.
 * VOICEFLOW_DRYRUN=1 never pastes or types anything (except into a window titled "VF Test Target").
 * VOICEFLOW_SELFTEST_MODE=handsFree tests type-as-you-speak; VOICEFLOW_SELFTEST_ONESHOT=1 the old path.
 */
async function runSelfTest(wavPath: string) {
  const fs = await import('node:fs');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wav = fs.readFileSync(wavPath);
  const pcm = pcmFromWav(wav);
  const audioMs = Math.round((pcm.length / 16000) * 1000);
  dictation.dryRun = !!process.env.VOICEFLOW_DRYRUN;
  const tLoad = Date.now();
  await engine.ensure().catch((e) => console.log('SELFTEST engine error', e?.message));
  const loadMs = Date.now() - tLoad;
  const mode = process.env.VOICEFLOW_SELFTEST_MODE === 'handsFree' ? 'handsFree' : 'hold';
  const t0 = Date.now();
  if (process.env.VOICEFLOW_SELFTEST_ONESHOT) {
    store.updateSettings({ engine: 'local' });
    dictation.beginExternal(mode);
    (dictation as any).stream = null; // force the one-shot path
  } else {
    const session = dictation.beginExternal(mode);
    const CHUNK = 2048; // 128 ms, like the recorder
    // VOICEFLOW_SELFTEST_CANCEL_AT=<ms>: cancel (Esc) at that point. ..._KILL_ENGINE_AT=<ms>: stop the
    // engine mid-dictation, as if it crashed.
    const cancelAt = Number(process.env.VOICEFLOW_SELFTEST_CANCEL_AT || 0);
    const killAt = Number(process.env.VOICEFLOW_SELFTEST_KILL_ENGINE_AT || 0);
    let killed = false;
    for (let i = 0; i < pcm.length; i += CHUNK) {
      const at = (i / 16000) * 1000;
      if (killAt && !killed && at >= killAt) {
        killed = true;
        engine.stop();
        console.log('SELFTEST engine stopped at', Math.round(at), 'ms');
      }
      if (cancelAt && at >= cancelAt) {
        await sleep(800); // let the words heard so far get typed first
        dictation.cancel();
        await sleep(300);
        console.log('SELFTEST ' + JSON.stringify({ mode, cancelledAtMs: Math.round(at), status: dictation.status, history: store.data.history.length }));
        engine.stop();
        store.flush();
        setTimeout(() => app.exit(0), 300);
        return;
      }
      const n = Math.min(CHUNK, pcm.length - i);
      dictation.pushAudio(session, Buffer.from(pcm.buffer, pcm.byteOffset + i * 2, n * 2));
      await sleep((n / 16000) * 1000);
    }
  }
  const tRelease = Date.now();
  dictation.stopExternal();
  await dictation.handleAudio(wav, audioMs, audioMs);
  const h = store.data.history[0];
  console.log('SELFTEST ' + JSON.stringify({ mode, engineLoadMs: loadMs, audioMs, releaseToTextMs: Date.now() - tRelease, wallMs: Date.now() - t0, status: h?.status, engine: h?.engine, raw: h?.raw, text: h?.text, error: h?.error }));
  engine.stop();
  store.flush();
  setTimeout(() => app.exit(0), 300);
}

export { quitting };
