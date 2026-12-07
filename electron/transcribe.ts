// Speech-to-text engines.
//  - local: whisper.cpp bundled with the app. Audio never leaves the PC. A small local server
//    keeps the model loaded (see whisperServer.ts); the one-shot CLI is the fallback.
//  - groq / openai: OpenAI-compatible /audio/transcriptions with the user's own key.
import { app } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstInstalledModel, modelPath, resolveModel } from './models';
import { store } from './store';
import { ENGINE_EXE, isRepetitive, pcmFromWav, trimRepetition, WhisperServer, type ServerConfig } from './whisperServer';

export class TranscribeError extends Error {}

function whisperDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'whisper')
    : path.join(app.getAppPath(), 'resources', 'whisper');
}

export const engineThreads = () => Math.max(2, Math.min(8, os.cpus().length));

function serverConfig(): ServerConfig | null {
  const s = store.settings;
  const m = resolveModel(s.localModel, s.language);
  if (!m) return null;
  return { exe: path.join(whisperDir(), ENGINE_EXE), model: m.file, language: m.englishOnly ? 'en' : s.language || 'auto', threads: engineThreads() };
}

/** The warm offline engine shared by live and one-shot transcription. */
export const enginePidFile = () => path.join(app.getPath('userData'), 'engine.pid');
export const engine = new WhisperServer(serverConfig, enginePidFile);

export function engineLabel(): string {
  const m = resolveModel(store.settings.localModel, store.settings.language);
  return `offline · ${m?.id ?? store.settings.localModel}`;
}

/** Words from the personal dictionary, used as a decoding hint so names and jargon come out right. */
export function vocabularyPrompt(): string {
  const words = store.data.dictionary.map((d) => d.word).slice(0, 80);
  return words.length ? `Vocabulary: ${words.join(', ')}.` : '';
}

/**
 * Whisper always encodes a 30 s window. For short dictation clips we shrink the encoder
 * context to the clip length (+ margin): 3-4x faster on laptop CPUs with the same text.
 * Clips longer than ~28 s use the full window so nothing is cut off.
 */
function audioContextFor(durationMs: number): number {
  const secs = durationMs / 1000;
  if (!secs || secs > 28) return 0;
  const ctx = Math.ceil(((secs + 1.5) / 30) * 1500 / 64) * 64;
  return Math.max(384, Math.min(1500, ctx));
}

async function transcribeLocal(wav: Buffer, modelId: string, language: string, durationMs: number): Promise<string> {
  const model = modelPath(modelId) ?? (firstInstalledModel(language) ? modelPath(firstInstalledModel(language)!) : null);
  if (!model) throw new TranscribeError('No offline model installed yet. Open Voice Flow → Settings → Transcription to download one.');
  const exe = path.join(whisperDir(), 'whisper-cli.exe');
  if (!fs.existsSync(exe)) throw new TranscribeError('Offline engine files are missing. Please reinstall Voice Flow.');

  const tmp = path.join(os.tmpdir(), `voiceflow-${process.pid}-${Date.now()}.wav`);
  fs.writeFileSync(tmp, wav);
  const threads = Math.max(2, Math.min(8, os.cpus().length));
  const englishOnly = /\.en/.test(path.basename(model));
  // Greedy decoding (-bs 1 -bo 1) keeps latency low; temperature fallback still recovers hard segments.
  const args = ['-m', model, '-f', tmp, '-nt', '-np', '-sns', '-bs', '1', '-bo', '1', '-t', String(threads), '-l', englishOnly ? 'en' : language || 'auto'];
  const ac = audioContextFor(durationMs);
  if (ac) args.push('-ac', String(ac));
  const prompt = vocabularyPrompt();
  if (prompt) args.push('--prompt', prompt);

  try {
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(exe, args, { cwd: whisperDir(), windowsHide: true });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d.toString('utf8')));
      child.stderr.on('data', (d) => (err += d.toString('utf8')));
      const timer = setTimeout(() => child.kill(), 120_000);
      child.on('error', (e) => reject(new TranscribeError(`Could not start the offline engine: ${e.message}`)));
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(out.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join(' '));
        else reject(new TranscribeError(`Offline engine failed (code ${code}). ${err.split('\n').filter(Boolean).slice(-2).join(' ')}`));
      });
    });
  } finally {
    fs.rm(tmp, { force: true }, () => undefined);
  }
}

const ENDPOINTS = {
  groq: 'https://api.groq.com/openai/v1/audio/transcriptions',
  openai: 'https://api.openai.com/v1/audio/transcriptions',
} as const;

async function transcribeCloud(provider: 'groq' | 'openai', wav: Buffer, language: string): Promise<string> {
  const key = store.getSecret(provider);
  if (!key) throw new TranscribeError(`Add your ${provider === 'groq' ? 'Groq' : 'OpenAI'} API key in Settings → Transcription.`);
  const fd = new FormData();
  fd.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
  fd.append('model', store.settings.cloudModels[provider]);
  fd.append('response_format', 'json');
  if (language && language !== 'auto') fd.append('language', language);
  const prompt = vocabularyPrompt();
  if (prompt) fd.append('prompt', prompt);
  const res = await fetch(ENDPOINTS[provider], {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}` },
    body: fd,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    if (res.status === 401) throw new TranscribeError(`${provider === 'groq' ? 'Groq' : 'OpenAI'} rejected the API key.`);
    throw new TranscribeError(`Cloud transcription failed (HTTP ${res.status}). ${body.slice(0, 160)}`);
  }
  const json = (await res.json()) as { text?: string };
  return (json.text ?? '').trim();
}

export interface TranscriptResult {
  text: string;
  engine: string;
}

/** Offline, one shot: the warm engine if it works, otherwise the CLI. */
async function transcribeOffline(wav: Buffer, durationMs: number): Promise<string> {
  const s = store.settings;
  try {
    const pcm = pcmFromWav(wav);
    let text = await engine.infer(pcm, { prompt: vocabularyPrompt(), final: true });
    if (isRepetitive(text)) text = trimRepetition(await engine.infer(pcm, { final: true, fullContext: true }));
    return text;
  } catch (e) {
    if (!serverConfig()) throw new TranscribeError('No offline model installed yet. Open Voice Flow → Settings → Transcription to download one.');
    return transcribeLocal(wav, resolveModel(s.localModel, s.language)?.id ?? s.localModel, s.language, durationMs);
  }
}

export async function transcribe(wav: Buffer, durationMs: number): Promise<TranscriptResult> {
  const s = store.settings;
  if (s.engine === 'local') {
    return { text: await transcribeOffline(wav, durationMs), engine: engineLabel() };
  }
  try {
    return { text: await transcribeCloud(s.engine, wav, s.language), engine: `${s.engine} · ${s.cloudModels[s.engine]}` };
  } catch (e) {
    // Reliability: if the cloud is unreachable but an offline model exists, fall back instead of losing the dictation.
    const fallback = firstInstalledModel(s.language);
    if (fallback) {
      return { text: await transcribeOffline(wav, durationMs), engine: `offline fallback · ${fallback}` };
    }
    throw e;
  }
}
