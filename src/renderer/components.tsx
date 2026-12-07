import { Keyboard } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { vkName, type Hotkey, type HotkeyId } from '../shared/types';
import { useApp } from './lib/state';

const MOD_ORDER = [0x11, 0x5b, 0x5c, 0x12, 0x10];

export function Keys({ hotkey, large }: { hotkey: Hotkey | undefined; large?: boolean }) {
  if (!hotkey || hotkey.keys.length === 0) return <span className="muted">Not set</span>;
  const keys = [...hotkey.keys].sort((a, b) => {
    const ia = MOD_ORDER.indexOf(a), ib = MOD_ORDER.indexOf(b);
    return (ia < 0 ? 9 : ia) - (ib < 0 ? 9 : ib);
  });
  return (
    <span className={`kbd ${large ? 'lg' : ''}`}>
      {keys.map((k, i) => (
        <span key={i}>{vkName(k)}</span>
      )).reduce<React.ReactNode[]>((acc, el, i) => (i ? [...acc, <i key={`p${i}`}>+</i>, el] : [el]), [])}
    </span>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange(v: boolean): void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />;
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange(v: T): void }) {
  return (
    <div className="seg" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function HotkeyRecorder({ id }: { id: HotkeyId }) {
  const { state, toast } = useApp();
  const [recording, setRecording] = useState(false);
  const record = async () => {
    setRecording(true);
    const keys = await window.vf.captureHotkey(id);
    setRecording(false);
    if (keys) toast('Shortcut saved');
  };
  return (
    <div className="row">
      {recording ? <span className="badge accent">Press your shortcut, then release…</span> : <Keys hotkey={state.settings.hotkeys[id]} />}
      <button className="btn sm" onClick={record} disabled={recording}>
        <Keyboard /> {recording ? 'Listening' : 'Change'}
      </button>
    </div>
  );
}

/** Live microphone level, used in onboarding and settings to check the right mic is picked. */
export function MicMeter({ deviceId }: { deviceId: string }) {
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const raf = useRef(0);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let cancelled = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId && deviceId !== 'default' ? { deviceId: { exact: deviceId } } : true });
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        ctx = new AudioContext();
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Float32Array(an.fftSize);
        const loop = () => {
          an.getFloatTimeDomainData(buf);
          let s = 0;
          for (const v of buf) s += v * v;
          setLevel(Math.min(1, Math.sqrt(s / buf.length) * 7));
          raf.current = requestAnimationFrame(loop);
        };
        loop();
        setError('');
      } catch (e: any) {
        setError(e?.name === 'NotAllowedError' ? 'Microphone access is blocked. Open Windows Settings → Privacy → Microphone and allow desktop apps.' : 'No microphone found. Plug one in or pick another device.');
      }
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf.current);
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close();
    };
  }, [deviceId]);
  if (error) return <div className="notice warn">{error}</div>;
  return (
    <div className="meter" aria-label="Microphone level">
      <div style={{ width: `${Math.round(level * 100)}%` }} />
    </div>
  );
}

export function useMics() {
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const load = async () => {
      try {
        // Labels are only available after permission has been granted once.
        const s = await navigator.mediaDevices.getUserMedia({ audio: true });
        s.getTracks().forEach((t) => t.stop());
      } catch {
        /* handled by MicMeter */
      }
      const all = await navigator.mediaDevices.enumerateDevices();
      setMics(all.filter((d) => d.kind === 'audioinput'));
    };
    load();
    navigator.mediaDevices.addEventListener('devicechange', load);
    return () => navigator.mediaDevices.removeEventListener('devicechange', load);
  }, []);
  return mics;
}

export function MicPicker() {
  const { state } = useApp();
  const mics = useMics();
  const isBluetooth = (label: string) => /hands-?free|headset|airpods|buds|bluetooth|bt /i.test(label);
  const current = mics.find((m) => m.deviceId === state.settings.micDeviceId);
  return (
    <div className="stack">
      <select className="select" value={state.settings.micDeviceId} onChange={(e) => window.vf.setSettings({ micDeviceId: e.target.value })}>
        {mics.length === 0 && <option value="default">System default</option>}
        {mics.map((m) => (
          <option key={m.deviceId} value={m.deviceId}>
            {m.deviceId === 'default' ? `System default${m.label ? ` (${m.label.replace(/^Default - /, '')})` : ''}` : m.label || 'Microphone'}
          </option>
        ))}
      </select>
      <MicMeter deviceId={state.settings.micDeviceId} />
      {current && isBluetooth(current.label) && (
        <div className="notice warn">
          Bluetooth headset mics switch your headphones into low-quality "call" mode while recording. For the best accuracy, pick your laptop's built-in microphone.
        </div>
      )}
    </div>
  );
}

export function timeAgo(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (sameDay) return time;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
