import { Check, Download, ExternalLink, FolderOpen, KeyRound, Lock, RotateCcw, ShieldCheck, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { hotkeyLabel, LANGUAGES, type CleanupLevel, type Engine, type PolishProvider } from '../../shared/types';
import { HotkeyRecorder, MicPicker, Seg, Switch } from '../components';
import { useApp } from '../lib/state';

type Tab = 'general' | 'shortcuts' | 'microphone' | 'transcription' | 'ai' | 'privacy';
const TABS: { id: Tab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'shortcuts', label: 'Shortcuts' },
  { id: 'microphone', label: 'Microphone' },
  { id: 'transcription', label: 'Speech engine' },
  { id: 'ai', label: 'Cleanup & AI' },
  { id: 'privacy', label: 'Privacy' },
];

const set = window.vf?.setSettings;

function Row({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="setting">
      <div className="text">
        <b>{title}</b>
        {desc && <span>{desc}</span>}
      </div>
      {children}
    </div>
  );
}

export function ModelManager() {
  const { state, downloads } = useApp();
  return (
    <div>
      {state.models.map((m) => {
        const dl = downloads[m.id];
        const downloading = dl && !dl.done;
        const pct = dl && dl.total ? Math.round((dl.received / dl.total) * 100) : 0;
        const inUse = state.settings.localModel === m.id && m.installed;
        return (
          <div className="model" key={m.id}>
            <div className="info">
              <div className="row" style={{ gap: 8 }}>
                <b>{m.label}</b>
                <span className="muted small">{m.sizeMB} MB</span>
                {m.recommended && <span className="badge accent">Recommended for this PC</span>}
                {inUse && <span className="badge ok"><Check /> In use</span>}
              </div>
              <div className="muted small">{m.description}</div>
              {downloading && (
                <div className="progress" style={{ marginTop: 8 }}>
                  <div style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
            {downloading ? (
              <>
                <span className="muted small" style={{ width: 40, textAlign: 'right' }}>{pct}%</span>
                <button className="icon-btn" aria-label="Cancel download" onClick={() => window.vf.cancelModel(m.id)}>
                  <X />
                </button>
              </>
            ) : m.installed ? (
              <>
                {!inUse && (
                  <button className="btn sm" onClick={() => set({ localModel: m.id })}>
                    Use
                  </button>
                )}
                <button className="icon-btn" aria-label={`Delete ${m.label} model`} onClick={() => window.vf.deleteModel(m.id)}>
                  <Trash2 />
                </button>
              </>
            ) : (
              <button className="btn sm" onClick={() => window.vf.downloadModel(m.id)}>
                <Download /> Download
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

const KEY_HELP: Record<'groq' | 'openai' | 'anthropic', { name: string; url: string; note: string }> = {
  groq: { name: 'Groq', url: 'https://console.groq.com/keys', note: 'Very fast Whisper and Llama. Has a free tier.' },
  openai: { name: 'OpenAI', url: 'https://platform.openai.com/api-keys', note: 'Whisper / GPT-4o transcription and GPT models.' },
  anthropic: { name: 'Anthropic (Claude)', url: 'https://console.anthropic.com/settings/keys', note: 'Claude for AI polish and Command mode.' },
};

export function KeyInput({ name }: { name: 'groq' | 'openai' | 'anthropic' }) {
  const { state, toast } = useApp();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const info = KEY_HELP[name];
  const saved = state.keys[name];
  const save = async () => {
    setBusy(true);
    await window.vf.setSecret(name, value);
    const r = await window.vf.testKey(name);
    setBusy(false);
    setValue('');
    toast(r.ok ? `${info.name} key saved and working` : `${info.name}: ${r.message}`, r.ok ? 'info' : 'error');
  };
  return (
    <div className="stack" style={{ padding: '12px 0', borderTop: '1px solid var(--line-2)' }}>
      <div className="row">
        <KeyRound size={16} />
        <b>{info.name}</b>
        {saved ? <span className="badge ok"><Lock /> Saved, encrypted</span> : <span className="badge">Not set</span>}
        <span className="spacer" />
        <button className="btn ghost sm" onClick={() => window.vf.openExternal(info.url)}>
          Get a key <ExternalLink />
        </button>
      </div>
      <div className="muted small" style={{ marginTop: 4 }}>{info.note}</div>
      <div className="row" style={{ marginTop: 8 }}>
        <input className="input" type="password" autoComplete="off" spellCheck={false} placeholder={saved ? '•••••••••••• (paste a new key to replace)' : 'Paste API key'} value={value} onChange={(e) => setValue(e.target.value)} aria-label={`${info.name} API key`} />
        <button className="btn primary" disabled={!value.trim() || busy} onClick={save}>
          {busy ? 'Checking…' : 'Save'}
        </button>
        {saved && (
          <button className="btn ghost" onClick={() => window.vf.setSecret(name, '').then(() => toast('Key removed'))}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

export function EnginePicker() {
  const { state } = useApp();
  const s = state.settings;
  const opts: { id: Engine; title: string; desc: string; badge?: string }[] = [
    { id: 'local', title: 'Offline on this PC', desc: 'Free, private and works without internet. Audio never leaves your computer.', badge: 'Private' },
    { id: 'groq', title: 'Groq cloud (your key)', desc: 'Whisper Large v3 Turbo. Fastest and most accurate on slow laptops. Audio is sent to Groq.' },
    { id: 'openai', title: 'OpenAI cloud (your key)', desc: 'OpenAI transcription models. Audio is sent to OpenAI.' },
  ];
  return (
    <div className="stack">
      {opts.map((o) => (
        <button key={o.id} type="button" className={`option ${s.engine === o.id ? 'on' : ''}`} onClick={() => set({ engine: o.id })} aria-pressed={s.engine === o.id}>
          <span className="radio" />
          <span className="body">
            <b>
              {o.title} {o.badge && <span className="badge ok"><ShieldCheck /> {o.badge}</span>}
              {o.id !== 'local' && !state.keys[o.id] && <span className="badge warn">Needs key</span>}
            </b>
            <span>{o.desc}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

export function Settings() {
  const { state, toast } = useApp();
  const s = state.settings;
  const [tab, setTab] = useState<Tab>('general');
  const [testing, setTesting] = useState(false);

  const testAI = async (p: PolishProvider) => {
    setTesting(true);
    const r = await window.vf.testAI(p);
    setTesting(false);
    toast(r.ok ? `AI says: "${r.message.slice(0, 80)}"` : r.message, r.ok ? 'info' : 'error');
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>Voice Flow {state.version}. Everything is stored on this PC.</p>
        </div>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <div className="card">
          <Row title="Start Voice Flow automatically" desc="Runs quietly in the tray when you log in, and comes back by itself when you open the laptop or unlock it, so the shortcut always works.">
            <Switch label="Launch at login" on={s.launchAtLogin} onChange={(v) => set({ launchAtLogin: v })} />
          </Row>
          {!state.isPackaged && <div className="muted small">Launch at login is applied in the installed app (not in development mode).</div>}
          <Row title="Sound cues" desc="A soft tone when recording starts and stops.">
            <Switch label="Sound cues" on={s.sounds} onChange={(v) => set({ sounds: v })} />
          </Row>
          <Row title="Show the recording bar" desc="The small pill at the bottom of the screen while you speak.">
            <Switch label="Show overlay" on={s.showOverlay} onChange={(v) => set({ showOverlay: v })} />
          </Row>
          <Row title="Keep dictated text on the clipboard" desc="Off: your clipboard is restored after pasting. On: the text stays there too.">
            <Switch label="Keep on clipboard" on={s.keepClipboard} onChange={(v) => set({ keepClipboard: v })} />
          </Row>
          <Row title="Appearance">
            <Seg value={s.theme} onChange={(v) => set({ theme: v })} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </Row>
          <Row title="Quit Voice Flow" desc="Closing the window keeps Voice Flow in the tray. This stops it completely.">
            <button className="btn" onClick={() => window.vf.quit()}>
              Quit
            </button>
          </Row>
        </div>
      )}

      {tab === 'shortcuts' && (
        <div className="card">
          <Row title="Push to talk" desc="Hold to record, release to type. A quick tap is ignored.">
            <HotkeyRecorder id="hold" />
          </Row>
          <Row title="Hands-free" desc="Press once to start, again to finish. Good for long messages. Esc cancels.">
            <HotkeyRecorder id="handsFree" />
          </Row>
          <Row title="Command mode" desc="Select text, hold this and say what to do: “make this friendlier”, “translate to Spanish”. Needs an AI key.">
            <HotkeyRecorder id="command" />
          </Row>
          <Row title="Paste last dictation" desc="Lost your text? Paste the last result again.">
            <HotkeyRecorder id="pasteLast" />
          </Row>
          <div className="row" style={{ marginTop: 12 }}>
            <span className="muted small spacer">Any key or combination works, including single keys like F9 or Right Alt. Esc always cancels a recording.</span>
            <button className="btn sm" onClick={() => window.vf.resetHotkeys().then(() => toast('Shortcuts reset'))}>
              <RotateCcw /> Reset to defaults
            </button>
          </div>
        </div>
      )}

      {tab === 'microphone' && (
        <div className="card">
          <h2>Input device</h2>
          <p className="muted small" style={{ marginTop: -6 }}>Speak and watch the bar move. The microphone is only opened while you dictate.</p>
          <MicPicker />
        </div>
      )}

      {tab === 'transcription' && (
        <div className="stack">
          <div className="card">
            <h2>Speech engine</h2>
            <EnginePicker />
          </div>
          {s.engine === 'local' && (
            <div className="card">
              <h2>Offline models</h2>
              <p className="muted small" style={{ marginTop: -6 }}>Downloaded once, then used offline. Bigger models are more accurate but slower.</p>
              <ModelManager />
            </div>
          )}
          {s.engine === 'local' && (
            <div className="card">
              <h2>Real-time</h2>
              <Row title="Show words as you speak" desc="Your words appear above the recording bar while you talk, so you can see what Voice Flow heard.">
                <Switch label="Show words as you speak" on={s.liveCaption} onChange={(v) => set({ liveCaption: v })} />
              </Row>
              <Row
                title="Type as you speak (hands-free)"
                desc={`In hands-free mode (${hotkeyLabel(s.hotkeys.handsFree)}), words are typed into the app while you talk. Push to talk types when you let go, because the held keys would act as shortcuts.${s.cleanup === 'ai' ? ' Not used with AI polish, which needs the whole text first.' : ''}`}
              >
                <Switch label="Type as you speak" on={s.liveTyping} onChange={(v) => set({ liveTyping: v })} />
              </Row>
              <Row title="Keep the speech engine ready" desc="On: dictation starts instantly (uses about 150 MB of memory). Off: the model is unloaded 2 minutes after you finish and reloads in about half a second.">
                <Switch label="Keep the speech engine ready" on={s.engineAlwaysReady} onChange={(v) => set({ engineAlwaysReady: v })} />
              </Row>
            </div>
          )}
          {s.engine !== 'local' && (
            <div className="card">
              <h2>API key</h2>
              <KeyInput name={s.engine} />
              <label className="field" style={{ marginTop: 12 }}>
                Model
                <input className="input" value={s.cloudModels[s.engine]} onChange={(e) => set({ cloudModels: { ...s.cloudModels, [s.engine]: e.target.value } })} />
              </label>
              <p className="muted small">If the cloud is unreachable, Voice Flow falls back to an installed offline model so you never lose a dictation.</p>
            </div>
          )}
          <div className="card">
            <Row title="Language" desc={s.engine === 'local' ? 'Choosing your language is faster offline. Auto-detect handles switching languages but adds a moment per dictation.' : 'Auto-detect handles switching between languages. Pick one if detection gets it wrong.'}>
              <select className="select" style={{ width: 200 }} value={s.language} onChange={(e) => set({ language: e.target.value })}>
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.name}
                  </option>
                ))}
              </select>
            </Row>
          </div>
        </div>
      )}

      {tab === 'ai' && (
        <div className="stack">
          <div className="card">
            <h2>How much should Voice Flow clean up?</h2>
            <div className="stack">
              {(
                [
                  { id: 'raw', title: 'Raw', desc: 'Exactly what the engine heard, plus your dictionary and snippets.' },
                  { id: 'smart', title: 'Smart (offline)', desc: 'Removes um/uh and stutters, handles “scratch that”, “new line”, fixes spacing and capitals. Never rewrites your words.' },
                  { id: 'ai', title: 'AI polish', desc: 'Also fixes grammar, applies self-corrections (“3pm, no, 4pm”) and formats lists. Guarded: if the AI rewrites too much, the Smart result is used.' },
                ] as { id: CleanupLevel; title: string; desc: string }[]
              ).map((o) => (
                <button key={o.id} type="button" className={`option ${s.cleanup === o.id ? 'on' : ''}`} onClick={() => set({ cleanup: o.id })} aria-pressed={s.cleanup === o.id}>
                  <span className="radio" />
                  <span className="body">
                    <b>
                      {o.title}
                      {o.id === 'smart' && <span className="badge ok">Default</span>}
                    </b>
                    <span>{o.desc}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="card">
            <h2>AI provider</h2>
            <p className="muted small" style={{ marginTop: -6 }}>Used for AI polish and Command mode. Only the text transcript is sent, never audio or screenshots.</p>
            <Row title="Provider">
              <Seg value={s.polishProvider} onChange={(v) => set({ polishProvider: v })} options={[{ value: 'groq', label: 'Groq' }, { value: 'openai', label: 'OpenAI' }, { value: 'anthropic', label: 'Claude' }]} />
            </Row>
            <Row title="Model" desc={s.polishProvider === 'anthropic' ? 'Default claude-opus-5-5. claude-haiku-5-5 is faster and cheaper.' : undefined}>
              {s.polishProvider === 'anthropic' ? (
                <select className="select" style={{ width: 240 }} value={s.polishModels.anthropic} onChange={(e) => set({ polishModels: { ...s.polishModels, anthropic: e.target.value } })}>
                  {['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              ) : (
                <input className="input" style={{ width: 240 }} value={s.polishModels[s.polishProvider]} onChange={(e) => set({ polishModels: { ...s.polishModels, [s.polishProvider]: e.target.value } })} />
              )}
            </Row>
            <KeyInput name={s.polishProvider} />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn sm" disabled={!state.keys[s.polishProvider] || testing} onClick={() => testAI(s.polishProvider)}>
                {testing ? 'Testing…' : 'Test AI cleanup'}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'privacy' && (
        <div className="stack">
          <div className="notice ok">
            <ShieldCheck />
            <div>
              <b>What Voice Flow never does:</b> take screenshots, read your screen, log your keystrokes, track usage or require an account. In offline mode with Smart cleanup, nothing leaves this PC.
            </div>
          </div>
          <div className="card">
            <Row title="Keep dictation history" desc="History lets you recover text if a paste goes to the wrong place.">
              <select className="select" style={{ width: 180 }} value={s.historyRetentionDays} onChange={(e) => set({ historyRetentionDays: Number(e.target.value) })}>
                <option value={-1}>Forever</option>
                <option value={30}>30 days</option>
                <option value={7}>7 days</option>
                <option value={1}>24 hours</option>
                <option value={0}>Don't save</option>
              </select>
            </Row>
            <Row title="Your data folder" desc={state.dataDir}>
              <button className="btn sm" onClick={() => window.vf.openDataFolder()}>
                <FolderOpen /> Open
              </button>
            </Row>
            <Row title="Erase everything" desc="Deletes history, dictionary, snippets, statistics and saved API keys.">
              <button
                className="btn sm danger"
                onClick={() => {
                  if (confirm('Erase all Voice Flow data and API keys? This cannot be undone.')) window.vf.eraseData().then(() => toast('All data erased'));
                }}
              >
                <Trash2 /> Erase
              </button>
            </Row>
          </div>
        </div>
      )}
    </div>
  );
}
