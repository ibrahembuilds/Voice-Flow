import { ArrowRight, Gauge, Infinity as InfinityIcon, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Keys, MicPicker } from '../components';
import { useApp } from '../lib/state';
import { EnginePicker, KeyInput, ModelManager } from './Settings';

const STEPS = ['Welcome', 'Speech engine', 'Microphone', 'Try it'];

export function Onboarding({ onDone }: { onDone(): void }) {
  const { state } = useApp();
  const [step, setStep] = useState(0);
  const s = state.settings;
  const engineReady = s.engine === 'local' ? state.models.some((m) => m.installed) : state.keys[s.engine];
  const tryRef = useRef<HTMLTextAreaElement>(null);
  const [tried, setTried] = useState('');

  useEffect(() => {
    if (step === 3) tryRef.current?.focus();
  }, [step]);

  const finish = async () => {
    await window.vf.setSettings({ onboarded: true });
    onDone();
  };

  return (
    <div className="onboard">
      <aside>
        <img src="./logo.svg" alt="" width={44} height={44} style={{ borderRadius: 12, position: 'relative', zIndex: 1 }} />
        <h1 style={{ position: 'relative', zIndex: 1 }}>Write at the speed you talk.</h1>
        <p style={{ position: 'relative', zIndex: 1 }}>Voice Flow turns your voice into clean, ready-to-send text in every app on your PC.</p>
        <ol className="steps">
          {STEPS.map((t, i) => (
            <li key={t} className={i === step ? 'on' : i < step ? 'done' : ''}>
              <span>{i + 1}</span>
              {t}
            </li>
          ))}
        </ol>
      </aside>
      <main>
        <div className="inner">
          {step === 0 && (
            <>
              <h2>Welcome to Voice Flow</h2>
              <p className="muted">Three promises, built from what people dislike about other dictation apps:</p>
              <div className="card" style={{ marginTop: 20 }}>
                <div className="promise">
                  <ShieldCheck />
                  <div>
                    <b>Private by default</b>
                    <span>Speech recognition runs offline on your PC. No screenshots, no keystroke logging, no account, no tracking.</span>
                  </div>
                </div>
                <div className="promise">
                  <InfinityIcon />
                  <div>
                    <b>Free with no word limits</b>
                    <span>No subscription and no weekly cap. Cloud engines are optional and use your own key.</span>
                  </div>
                </div>
                <div className="promise">
                  <Gauge />
                  <div>
                    <b>Light and in control</b>
                    <span>Lives in the tray, holds nothing in memory when idle, and never rewrites your words without your say.</span>
                  </div>
                </div>
              </div>
              <button className="btn accent" style={{ marginTop: 24 }} onClick={() => setStep(1)}>
                Get started <ArrowRight />
              </button>
            </>
          )}

          {step === 1 && (
            <>
              <h2>Choose your speech engine</h2>
              <p className="muted">You can change this any time in Settings.</p>
              <div style={{ marginTop: 20 }}>
                <EnginePicker />
              </div>
              <div className="card" style={{ marginTop: 16 }}>
                {s.engine === 'local' ? (
                  <>
                    <h2>Download a model (one time)</h2>
                    <ModelManager />
                  </>
                ) : (
                  <KeyInput name={s.engine} />
                )}
              </div>
              <div className="row" style={{ marginTop: 24 }}>
                <button className="btn ghost" onClick={() => setStep(0)}>
                  Back
                </button>
                <button className="btn accent" disabled={!engineReady} onClick={() => setStep(2)}>
                  Continue <ArrowRight />
                </button>
                {!engineReady && <span className="muted small">{s.engine === 'local' ? 'Download a model to continue.' : 'Save a key to continue.'}</span>}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <h2>Check your microphone</h2>
              <p className="muted">Say something. The bar should move. If Windows asks, allow microphone access.</p>
              <div className="card" style={{ marginTop: 20 }}>
                <MicPicker />
              </div>
              <div className="row" style={{ marginTop: 24 }}>
                <button className="btn ghost" onClick={() => setStep(1)}>
                  Back
                </button>
                <button className="btn accent" onClick={() => setStep(3)}>
                  Continue <ArrowRight />
                </button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <h2>Try it now</h2>
              <p className="muted">
                Click in the box, then <b>hold</b> <Keys hotkey={s.hotkeys.hold} />, say a sentence, and <b>release</b>. Try saying “um, let's meet at 3, no, 4 o'clock”.
              </p>
              <textarea ref={tryRef} className="textarea" style={{ marginTop: 16, minHeight: 140 }} placeholder="Your words will appear here…" value={tried} onChange={(e) => setTried(e.target.value)} />
              <p className="muted small">
                For long messages, press <Keys hotkey={s.hotkeys.handsFree} /> once to start hands-free, and again to finish.
              </p>
              <div className="row" style={{ marginTop: 20 }}>
                <button className="btn ghost" onClick={() => setStep(2)}>
                  Back
                </button>
                <button className="btn accent" onClick={finish}>
                  {tried ? 'Finish' : 'Skip and finish'} <ArrowRight />
                </button>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
