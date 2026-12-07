// Microphone capture at 16 kHz mono (what speech models expect) → 16-bit WAV.
const SAMPLE_RATE = 16000;

const MIC_WARM_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Low-latency recorder. The audio engine is prepared once up front, and the microphone
 * stays open for 20 s after a dictation so back-to-back dictations start instantly;
 * after that it is fully released (the Windows mic indicator turns off).
 */
export class Recorder {
  private ctx: AudioContext | null = null;
  private ready: Promise<void> | null = null;
  private node: AudioWorkletNode | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private streamDevice = '';
  private recording = false;
  private chunks: Float32Array[] = [];
  private frameRms: number[] = [];
  private started = 0;
  private releaseTimer = 0;
  private pending: Float32Array[] = [];
  private pendingLen = 0;
  onLevel: (level: number) => void = () => {};
  /** Receives the audio while recording, in ~128 ms chunks (16 kHz, 16-bit), for live transcription. */
  onChunk: ((pcm: Int16Array) => void) | null = null;

  get active() {
    return this.recording;
  }

  private async engine() {
    if (!this.ctx) {
      const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
      this.ctx = ctx;
      this.ready = ctx.audioWorklet.addModule('./recorder-worklet.js').then(() => {
        this.node = new AudioWorkletNode(ctx, 'vf-recorder');
        this.node.port.onmessage = (e: MessageEvent<Float32Array>) => this.onFrame(e.data);
        const mute = ctx.createGain();
        mute.gain.value = 0;
        this.node.connect(mute).connect(ctx.destination);
      });
    }
    await this.ready;
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  /** Warm up the audio engine (no microphone access) so the first dictation starts fast. */
  async prepare() {
    await this.engine();
    if (!this.stream) await this.ctx?.suspend();
  }

  private onFrame(frame: Float32Array) {
    if (!this.recording) return;
    this.chunks.push(frame);
    if (this.onChunk) {
      this.pending.push(frame);
      this.pendingLen += frame.length;
      if (this.pendingLen >= 2048) this.flushChunk();
    }
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    this.frameRms.push(rms);
    this.onLevel(Math.min(1, rms * 6));
  }

  private flushChunk() {
    if (!this.pendingLen || !this.onChunk) return;
    const out = new Int16Array(this.pendingLen);
    let o = 0;
    for (const f of this.pending) for (let i = 0; i < f.length; i++, o++) {
      const s = Math.max(-1, Math.min(1, f[i]));
      out[o] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    this.pending = [];
    this.pendingLen = 0;
    this.onChunk(out);
  }

  async start(deviceId: string) {
    window.clearTimeout(this.releaseTimer);
    await this.engine();
    const live = this.stream?.getAudioTracks().some((t) => t.readyState === 'live');
    if (!live || this.streamDevice !== deviceId) {
      this.closeStream();
      const constraints = (id?: string): MediaStreamConstraints => ({
        audio: {
          deviceId: id && id !== 'default' ? { exact: id } : undefined,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      try {
        this.stream = await navigator.mediaDevices.getUserMedia(constraints(deviceId));
      } catch (e) {
        // Chosen mic unplugged? Fall back to the system default rather than failing.
        if (deviceId && deviceId !== 'default') this.stream = await navigator.mediaDevices.getUserMedia(constraints());
        else throw e;
      }
      this.streamDevice = deviceId;
      this.source = this.ctx!.createMediaStreamSource(this.stream);
      this.source.connect(this.node!);
    }
    this.chunks = [];
    this.frameRms = [];
    this.pending = [];
    this.pendingLen = 0;
    this.recording = true;
    this.started = performance.now();
  }

  levels(): number[] {
    return this.frameRms.map((r) => Math.round(r * 1000) / 1000);
  }

  /**
   * Simple voice-activity estimate: milliseconds of audio clearly above the room's own
   * noise floor. Stops Whisper from "hearing" phantom phrases in silent clips, while a
   * relative threshold still accepts quiet, whispered speech in a quiet room.
   */
  private speechMs(): number {
    if (this.frameRms.length === 0) return 0;
    const sorted = [...this.frameRms].sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length * 0.15)];
    // Capped so a clip that is speech from start to end still counts as speech.
    const threshold = Math.max(0.012, Math.min(floor * 3, 0.04));
    const frameMs = (1024 / SAMPLE_RATE) * 1000;
    return Math.round(this.frameRms.filter((r) => r > threshold).length * frameMs);
  }

  async stop(): Promise<{ wav: ArrayBuffer; durationMs: number; speechMs: number }> {
    const durationMs = Math.round(performance.now() - this.started);
    await sleep(90); // let the last worklet batch arrive
    this.recording = false;
    this.flushChunk();
    const speechMs = this.speechMs();
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const pcm = new Float32Array(total);
    let off = 0;
    for (const c of this.chunks) {
      pcm.set(c, off);
      off += c.length;
    }
    this.chunks = [];
    this.keepWarm();
    return { wav: encodeWav(pcm, SAMPLE_RATE), durationMs, speechMs };
  }

  /** Discard the current recording but keep the mic warm briefly. */
  cancel() {
    this.recording = false;
    this.chunks = [];
    this.pending = [];
    this.pendingLen = 0;
    this.keepWarm();
  }

  private keepWarm() {
    window.clearTimeout(this.releaseTimer);
    this.releaseTimer = window.setTimeout(() => this.releaseMic(), MIC_WARM_MS);
  }

  private closeStream() {
    this.source?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.source = null;
    this.stream = null;
    this.streamDevice = '';
  }

  /** Close the microphone completely and idle the audio engine. */
  releaseMic() {
    if (this.recording) return;
    this.closeStream();
    if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => undefined);
  }
}

export function encodeWav(samples: Float32Array, rate: number): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

/** Short, soft UI sounds synthesised on the fly (no audio files to ship). */
export function chime(kind: 'start' | 'stop' | 'error') {
  const ctx = new AudioContext();
  const notes = kind === 'start' ? [660, 880] : kind === 'stop' ? [880, 620] : [300, 220];
  notes.forEach((f, i) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = f;
    const t = ctx.currentTime + i * 0.07;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.14);
  });
  setTimeout(() => ctx.close(), 500);
}
