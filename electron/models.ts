// Offline speech models (whisper.cpp ggml format), downloaded once into %APPDATA%\Voice Flow\models.
import { app } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DownloadProgress, LocalModelInfo } from '../src/shared/types';

const CATALOG: Omit<LocalModelInfo, 'installed' | 'recommended'>[] = [
  { id: 'base.en-q5_1', file: 'ggml-base.en-q5_1.bin', label: 'Fast (English)', description: 'Real-time: words appear as you speak, text ready ~0.3 s after you stop on a typical laptop. Best fast model for English.', sizeMB: 57, englishOnly: true },
  { id: 'base-q5_1', file: 'ggml-base-q5_1.bin', label: 'Fast', description: 'Real-time on a typical laptop, 99 languages. Accurate for clear speech.', sizeMB: 57, englishOnly: false },
  { id: 'small-q5_1', file: 'ggml-small-q5_1.bin', label: 'Balanced', description: 'Better with accents, names and noisy rooms. About 3x slower than Fast: live text lags on 4-core laptops.', sizeMB: 181, englishOnly: false },
  { id: 'small.en-q5_1', file: 'ggml-small.en-q5_1.bin', label: 'Balanced (English)', description: 'Balanced, tuned for English. About 3x slower than Fast: live text lags on 4-core laptops.', sizeMB: 181, englishOnly: true },
  { id: 'large-v3-turbo-q5_0', file: 'ggml-large-v3-turbo-q5_0.bin', label: 'Best accuracy', description: 'Highest accuracy, 99 languages. Slower than real time on laptops (~20 s for a 12 s sentence on a 4-core i7): for desktops with 12+ cores.', sizeMB: 547, englishOnly: false },
];

const BASE_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/';

export function modelsDir() {
  // VOICEFLOW_MODELS_DIR: lets tests with a separate data folder reuse already downloaded models.
  const d = process.env.VOICEFLOW_MODELS_DIR || path.join(app.getPath('userData'), 'models');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

export function modelPath(id: string): string | null {
  const m = CATALOG.find((c) => c.id === id);
  if (!m) return null;
  const p = path.join(modelsDir(), m.file);
  return fs.existsSync(p) ? p : null;
}

/**
 * Fast model on 4-core laptops (keeps live text real-time), Balanced on stronger CPUs.
 * English speakers get the English-only variant: same speed, fewer mistakes.
 */
export function recommendedModelId(language: string): string {
  const en = language === 'en';
  if (os.cpus().length >= 12) return en ? 'small.en-q5_1' : 'small-q5_1';
  return en ? 'base.en-q5_1' : 'base-q5_1';
}

export function isEnglishOnly(id: string): boolean {
  return CATALOG.find((c) => c.id === id)?.englishOnly ?? false;
}

export function listModels(language = 'en'): LocalModelInfo[] {
  const rec = recommendedModelId(language);
  return CATALOG.map((m) => ({ ...m, installed: fs.existsSync(path.join(modelsDir(), m.file)), recommended: m.id === rec }));
}

export function firstInstalledModel(language = 'en'): string | null {
  const installed = listModels(language).filter((m) => m.installed);
  // Prefer a model that fits the language (no English-only model for other languages), then the recommended one.
  const fits = installed.filter((m) => language === 'en' || !m.englishOnly);
  return (fits.find((m) => m.recommended) ?? fits[0] ?? installed[0])?.id ?? null;
}

/** The model to use: the chosen one if it is installed, otherwise the best installed fallback. */
export function resolveModel(chosen: string, language: string): { id: string; file: string; englishOnly: boolean } | null {
  const id = modelPath(chosen) ? chosen : firstInstalledModel(language);
  const file = id ? modelPath(id) : null;
  return id && file ? { id, file, englishOnly: isEnglishOnly(id) } : null;
}

const active = new Map<string, AbortController>();

export async function downloadModel(id: string, onProgress: (p: DownloadProgress) => void) {
  const m = CATALOG.find((c) => c.id === id);
  if (!m) throw new Error('Unknown model');
  if (active.has(id)) return;
  const ctrl = new AbortController();
  active.set(id, ctrl);
  const dest = path.join(modelsDir(), m.file);
  const part = dest + '.part';
  try {
    const res = await fetch(BASE_URL + m.file, { signal: ctrl.signal, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`);
    const total = Number(res.headers.get('content-length') ?? m.sizeMB * 1e6);
    const out = fs.createWriteStream(part);
    let received = 0;
    let lastEmit = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      if (Date.now() - lastEmit > 150) {
        lastEmit = Date.now();
        onProgress({ id, received, total, done: false });
      }
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    if (received < total * 0.98) throw new Error('Download was incomplete. Please try again.');
    fs.renameSync(part, dest);
    onProgress({ id, received, total, done: true });
  } catch (e: any) {
    try { fs.rmSync(part, { force: true }); } catch { /* ignore */ }
    const msg = ctrl.signal.aborted ? 'Cancelled' : e?.message ?? String(e);
    onProgress({ id, received: 0, total: 0, done: true, error: msg });
  } finally {
    active.delete(id);
  }
}

export function cancelDownload(id: string) {
  active.get(id)?.abort();
}

export function deleteModel(id: string) {
  const p = modelPath(id);
  if (p) fs.rmSync(p, { force: true });
}
