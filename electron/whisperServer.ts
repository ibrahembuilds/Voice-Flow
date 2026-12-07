// Keeps the offline speech model loaded in a local whisper.cpp server process so each
// transcription pass costs only the compute (no process start, no model load).
// Listens on 127.0.0.1 on a random port; audio never leaves the PC.
// No Electron imports: this module is also used by the streaming test script.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const SAMPLE_RATE = 16000;
/** File name of the bundled server binary (renamed so it is recognisable in Task Manager). */
export const ENGINE_EXE = 'voiceflow-engine.exe';

export interface ServerConfig {
  exe: string;
  model: string;
  language: string;
  threads: number;
}

export interface InferOptions {
  prompt?: string;
  /** Final pass: allow temperature fallback for hard audio. */
  final?: boolean;
  /** Use the full 30 s encoder window (retry after a repetition loop). */
  fullContext?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function wavFromPcm(pcm: Int16Array): Buffer {
  const b = Buffer.alloc(44 + pcm.length * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + pcm.length * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(SAMPLE_RATE, 24);
  b.writeUInt32LE(SAMPLE_RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(pcm.length * 2, 40);
  Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2).copy(b, 44);
  return b;
}

/** Reads 16 kHz mono 16-bit PCM out of a WAV file buffer. */
export function pcmFromWav(wav: Buffer): Int16Array {
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4);
    const size = wav.readUInt32LE(off + 4);
    if (id === 'data') {
      const bytes = Math.min(size, wav.length - off - 8) & ~1;
      const copy = new Uint8Array(bytes);
      copy.set(wav.subarray(off + 8, off + 8 + bytes));
      return new Int16Array(copy.buffer);
    }
    off += 8 + size + (size & 1);
  }
  return new Int16Array(0);
}

/**
 * Whisper encodes a 30 s window by default. For short phrases we shrink the encoder window
 * to the clip + 2 s: 3-6x faster. Smaller margins make Whisper loop ("so, so, so...").
 */
export function audioCtxFor(samples: number): number {
  const secs = samples / SAMPLE_RATE;
  if (secs > 27) return 0; // full window
  return Math.max(256, Math.min(1500, Math.ceil((((secs + 2) / 30) * 1500) / 64) * 64));
}

const tokens = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/**
 * Detects Whisper's decoding loops: one word 5+ times in a row, or a phrase of 2-15 words 3+
 * times in a row. Normal speech ("no no no", "very very") stays below that.
 */
export function isRepetitive(text: string): boolean {
  const w = tokens(text);
  if (w.length < 5) return false;
  for (let n = 1; n <= 15; n++) {
    const needed = n === 1 ? 5 : 3;
    for (let phase = 0; phase < n; phase++) {
      let run = 1;
      for (let i = phase + n; i + n <= w.length; i += n) {
        let same = true;
        for (let k = 0; k < n; k++) if (w[i + k] !== w[i - n + k]) same = false;
        run = same ? run + 1 : 1;
        if (run >= needed) return true;
      }
    }
  }
  return false;
}

/** Cuts a looping transcript right after the first copy of the repeated phrase. */
export function trimRepetition(text: string): string {
  const words = text.split(/ +/).filter(Boolean);
  const key = words.map((x) => tokens(x).join(' '));
  let cut = words.length;
  for (let n = 1; n <= 15; n++) {
    const needed = n === 1 ? 5 : 3;
    for (let i = 0; i + n <= words.length; i++) {
      let copies = 1;
      for (let j = i + n; j + n <= words.length; j += n) {
        let same = true;
        for (let k = 0; k < n; k++) if (key[j + k] !== key[i + k]) same = false;
        if (!same) break;
        copies++;
      }
      if (copies >= needed) cut = Math.min(cut, i + n);
    }
  }
  return words.slice(0, cut).join(' ');
}

async function freePort(): Promise<number> {
  const srv = net.createServer();
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (srv.address() as net.AddressInfo).port;
  await new Promise((r) => srv.close(r));
  return port;
}

export class WhisperServer {
  private proc: ChildProcess | null = null;
  private port = 0;
  private key = '';
  private starting: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  lastUsed = 0;
  lastError = '';

  constructor(private config: () => ServerConfig | null, private pidFile?: () => string) {}

  get running() {
    return !!this.proc && this.proc.exitCode === null;
  }

  /** Starts the server (or restarts it if the model/language changed). Resolves when it accepts requests. */
  ensure(): Promise<void> {
    const cfg = this.config();
    if (!cfg) return Promise.reject(new Error('No offline model installed yet. Open Voice Flow → Settings → Transcription to download one.'));
    const key = JSON.stringify(cfg);
    if (this.starting && this.key === key && (this.running || !this.proc)) return this.starting;
    this.stop();
    this.key = key;
    const p = this.launch(cfg);
    this.starting = p;
    p.catch((e) => {
      this.lastError = e?.message ?? String(e);
      if (this.starting === p) this.stop();
    });
    return p;
  }

  private async launch(cfg: ServerConfig) {
    if (!fs.existsSync(cfg.exe)) throw new Error('Offline engine files are missing. Please reinstall Voice Flow.');
    this.port = await freePort();
    const args = ['-m', cfg.model, '-t', String(cfg.threads), '-l', cfg.language, '-bs', '1', '-bo', '1', '-nt', '-sns', '--host', '127.0.0.1', '--port', String(this.port)];
    const child = spawn(cfg.exe, args, { cwd: path.dirname(cfg.exe), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = child;
    let log = '';
    const keep = (d: Buffer) => (log = (log + d.toString('utf8')).slice(-3000));
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.on('error', (e) => (log += `\n${e.message}`));
    child.on('exit', () => {
      if (this.proc === child) {
        this.proc = null;
        this.starting = null;
        this.key = '';
      }
    });
    if (this.pidFile && child.pid) {
      try {
        fs.writeFileSync(this.pidFile(), String(child.pid));
      } catch {
        /* best effort */
      }
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      if (child.exitCode !== null || this.proc !== child) {
        throw new Error(`The offline engine stopped while starting. ${log.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ')}`);
      }
      try {
        const r = await fetch(`http://127.0.0.1:${this.port}/`, { signal: AbortSignal.timeout(1000) });
        if (r.status < 500) return;
      } catch {
        /* not listening yet */
      }
      await sleep(40);
    }
    throw new Error('The offline engine did not start in time.');
  }

  /** Transcribes 16 kHz mono PCM. Requests run one at a time, in order. */
  infer(pcm: Int16Array, o: InferOptions = {}): Promise<string> {
    const run = async () => {
      await this.ensure();
      const fd = new FormData();
      fd.append('file', new Blob([new Uint8Array(wavFromPcm(pcm))], { type: 'audio/wav' }), 'speech.wav');
      fd.append('response_format', 'json');
      fd.append('temperature', '0');
      fd.append('temperature_inc', o.final ? '0.2' : '0');
      fd.append('no_timestamps', 'true');
      fd.append('audio_ctx', String(o.fullContext ? 0 : audioCtxFor(pcm.length)));
      if (o.prompt) fd.append('prompt', o.prompt);
      const res = await fetch(`http://127.0.0.1:${this.port}/inference`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`Offline engine error (HTTP ${res.status}).`);
      const json = (await res.json()) as { text?: string; error?: string };
      if (json.error) throw new Error(`Offline engine error: ${json.error}`);
      this.lastUsed = Date.now();
      return (json.text ?? '').replace(/\s+/g, ' ').trim();
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  stop() {
    const child = this.proc;
    this.proc = null;
    this.starting = null;
    this.key = '';
    if (child && child.exitCode === null) child.kill();
    if (this.pidFile) fs.rm(this.pidFile(), { force: true }, () => undefined);
  }

  /** Kills an engine left running by a previous Voice Flow that crashed or was force-closed. */
  static killStale(pidFile: string) {
    try {
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (!pid) return;
      const row = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true }).toString().toLowerCase();
      if (row.includes(ENGINE_EXE)) process.kill(pid);
    } catch {
      /* no stale engine */
    }
    fs.rm(pidFile, { force: true }, () => undefined);
  }
}
