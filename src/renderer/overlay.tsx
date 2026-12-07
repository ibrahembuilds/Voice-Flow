import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { OverlayCommand } from '../shared/types';
import { chime, Recorder } from './lib/recorder';
import './overlay.css';

type View =
  | { kind: 'hidden' }
  | { kind: 'listening'; mode: 'hold' | 'handsFree' | 'command' }
  | { kind: 'processing'; mode: 'hold' | 'handsFree' | 'command' }
  | { kind: 'done'; status: 'pasted' | 'copied' | 'error' | 'empty' }
  | { kind: 'error'; message: string };

const BARS = 15;
const recorder = new Recorder();
const MAX_CAPTION = 190;

type Live = { text: string; tentative: string; typing: boolean };

/** Keeps the end of the live text (what you just said) and drops the oldest words. */
function tail(live: Live): { lead: boolean; text: string; tentative: string } {
  let text = live.text.replace(/\s+/g, ' ').trim();
  let tentative = live.tentative.replace(/\s+/g, ' ').trim();
  if (tentative.length > MAX_CAPTION) tentative = tentative.slice(-MAX_CAPTION).replace(/^\S*\s/, '');
  const room = MAX_CAPTION - tentative.length;
  let lead = false;
  if (text.length > room) {
    text = text.slice(-room).replace(/^\S*\s?/, '');
    lead = true;
  }
  return { lead, text, tentative };
}

function Overlay() {
  const [view, setView] = useState<View>({ kind: 'hidden' });
  const [levels, setLevels] = useState<number[]>(() => Array(BARS).fill(0));
  const [elapsed, setElapsed] = useState(0);
  const [micReady, setMicReady] = useState(false);
  const [live, setLive] = useState<Live | null>(null);
  const sessionRef = useRef(0);
  const captionRef = useRef(true);
  const modeRef = useRef<'hold' | 'handsFree' | 'command'>('hold');
  const soundsRef = useRef(true);
  const hideTimer = useRef<number>(0);
  const tickTimer = useRef<number>(0);

  const scheduleHide = (ms: number) => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      setView({ kind: 'hidden' });
      window.vf.hideOverlay();
    }, ms);
  };

  useEffect(() => {
    recorder.onLevel = (l) => setLevels((prev) => [...prev.slice(1), l]);
    // Audio goes to the main process while you speak, so the words are ready when you stop.
    recorder.onChunk = (pcm) => window.vf.sendChunk(sessionRef.current, pcm.buffer as ArrayBuffer);
    void recorder.prepare();
    return window.vf.onOverlay(async (cmd: OverlayCommand) => {
      switch (cmd.type) {
        case 'start': {
          window.clearTimeout(hideTimer.current);
          modeRef.current = cmd.mode;
          soundsRef.current = cmd.sounds;
          sessionRef.current = cmd.session;
          captionRef.current = cmd.live;
          setLive(null);
          setLevels(Array(BARS).fill(0));
          setElapsed(0);
          setMicReady(false);
          setView({ kind: 'listening', mode: cmd.mode });
          const t0 = Date.now();
          window.clearInterval(tickTimer.current);
          tickTimer.current = window.setInterval(() => setElapsed(Date.now() - t0), 250);
          try {
            await recorder.start(cmd.deviceId);
            setMicReady(true);
            if (cmd.sounds) chime('start');
          } catch (e: any) {
            window.clearInterval(tickTimer.current);
            const msg = e?.name === 'NotAllowedError' ? 'Microphone blocked. Allow it in Windows Privacy settings.' : 'No microphone found.';
            window.vf.recordingFailed(msg);
          }
          break;
        }
        case 'mode':
          modeRef.current = cmd.mode;
          setView((v) => (v.kind === 'listening' ? { kind: 'listening', mode: cmd.mode } : v));
          break;
        case 'stop': {
          window.clearInterval(tickTimer.current);
          setView({ kind: 'processing', mode: modeRef.current });
          if (soundsRef.current) chime('stop');
          if (!recorder.active) {
            window.vf.sendAudio(new ArrayBuffer(0), 0, 0);
            break;
          }
          window.vf.debug(JSON.stringify(recorder.levels()));
          const { wav, durationMs, speechMs } = await recorder.stop();
          window.vf.sendAudio(wav, durationMs, speechMs);
          break;
        }
        case 'live':
          if (captionRef.current && (cmd.text || cmd.tentative)) setLive({ text: cmd.text, tentative: cmd.tentative, typing: cmd.typing });
          break;
        case 'cancel':
          window.clearInterval(tickTimer.current);
          setLive(null);
          recorder.cancel();
          setView({ kind: 'error', message: 'Cancelled' });
          scheduleHide(700);
          break;
        case 'processing':
          setView({ kind: 'processing', mode: modeRef.current });
          break;
        case 'done':
          setLive((l) => (l && captionRef.current ? { text: cmd.text, tentative: '', typing: l.typing } : null));
          setView({ kind: 'done', status: cmd.status });
          scheduleHide(cmd.status === 'copied' ? 1800 : 900);
          break;
        case 'error':
          window.clearInterval(tickTimer.current);
          setLive(null);
          recorder.cancel();
          if (soundsRef.current) chime('error');
          setView({ kind: 'error', message: cmd.message });
          scheduleHide(2800);
          break;
        case 'hide':
          setView({ kind: 'hidden' });
          break;
      }
    });
  }, []);

  if (view.kind === 'hidden') return null;
  const secs = Math.floor(elapsed / 1000);
  const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  const caption = live && view.kind !== 'error' ? tail(live) : null;

  return (
    <div className="stage">
      {caption && (caption.text || caption.tentative) && (
        <div className="caption" aria-hidden>
          {caption.lead && <span className="fade">… </span>}
          <span className="settled">{caption.text}</span>
          {caption.tentative && <span className="tentative">{caption.text ? ' ' : ''}{caption.tentative}</span>}
        </div>
      )}
      <div className={`pill pill-${view.kind}`} role="status" aria-live="polite">
        {view.kind === 'listening' && (
          <>
            <span className={`rec-dot ${micReady ? '' : 'wait'}`} title={micReady ? 'Recording' : 'Opening microphone'} />
            <div className="bars" aria-hidden>
              {levels.map((l, i) => (
                <span key={i} style={{ transform: `scaleY(${0.12 + l * 0.88})` }} />
              ))}
            </div>
            <span className="meta">
              {view.mode === 'command' ? 'Command' : view.mode === 'handsFree' ? (live?.typing ? 'Typing as you speak' : 'Hands-free') : 'Listening'} · {time}
            </span>
          </>
        )}
        {view.kind === 'processing' && (
          <>
            <div className="dots" aria-hidden>
              <span />
              <span />
              <span />
            </div>
            <span className="meta">{view.mode === 'command' ? 'Editing…' : 'Writing…'}</span>
          </>
        )}
        {view.kind === 'done' && (
          <>
            <svg className="tick" viewBox="0 0 24 24" aria-hidden>
              <path d="M5 12.5l4.2 4.2L19 7" />
            </svg>
            <span className="meta">{view.status === 'copied' ? 'Copied: press Ctrl+V' : 'Done'}</span>
          </>
        )}
        {view.kind === 'error' && <span className="meta err">{view.message}</span>}
      </div>
      {view.kind === 'listening' && view.mode !== 'hold' && <div className="hint">Esc to cancel</div>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Overlay />);
