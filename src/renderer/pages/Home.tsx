import { Copy, Flame, Gauge, Mic, Timer, Type, AlertTriangle } from 'lucide-react';
import type { Page } from '../App';
import { Keys, timeAgo } from '../components';
import { useApp } from '../lib/state';

const TYPING_WPM = 40;

function dayKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export function Home({ go }: { go(p: Page): void }) {
  const { state, toast } = useApp();
  const { stats, settings, history } = state;

  const today = new Date();
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (6 - i));
    return { label: d.toLocaleDateString([], { weekday: 'short' }), words: stats.days[dayKey(d)] ?? 0 };
  });
  const weekWords = week.reduce((n, d) => n + d.words, 0);
  const maxDay = Math.max(1, ...week.map((d) => d.words));
  const minutes = stats.totalSpeakingMs / 60000;
  const wpm = minutes > 0.2 ? Math.round(stats.totalWords / minutes) : 0;
  const savedMin = Math.max(0, Math.round(stats.totalWords / TYPING_WPM - minutes));
  let streak = 0;
  for (let i = 0; ; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    if (stats.days[dayKey(d)]) streak++;
    else if (i > 0) break;
    if (i > 3650) break;
  }

  const recent = history.slice(0, 5);
  const engineMissing = settings.engine === 'local' && !state.models.some((m) => m.installed);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{greeting()}</h1>
          <p>Dictate into any app: email, chat, docs, your code editor or an AI prompt.</p>
        </div>
      </div>

      {engineMissing && (
        <div className="notice warn" style={{ marginBottom: 16 }}>
          <AlertTriangle />
          <div className="spacer">No offline speech model is installed yet, so dictation can't run.</div>
          <button className="btn sm" onClick={() => go('settings')}>
            Set up engine
          </button>
        </div>
      )}

      <section className="hero">
        <div style={{ flex: 1, position: 'relative', zIndex: 1 }}>
          <h2>Hold, speak, release.</h2>
          <p>
            Hold the shortcut in any text box and talk naturally. Voice Flow types clean, punctuated text where your cursor is. Add <b>Space</b> for hands-free mode.
          </p>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 14, position: 'relative', zIndex: 1 }}>
          <Keys hotkey={settings.hotkeys.hold} large />
          <button className="btn accent" onClick={() => window.vf.toggleDictation()} title="Starts hands-free dictation. Click into a text box first, or the text is copied to your clipboard.">
            <Mic /> {state.status === 'recording' ? 'Stop' : 'Start hands-free'}
          </button>
        </div>
      </section>

      <div className="grid g4" style={{ marginTop: 16 }}>
        <div className="card stat">
          <div className="label">
            <Type /> Words this week
          </div>
          <div className="value">{weekWords.toLocaleString()}</div>
        </div>
        <div className="card stat">
          <div className="label">
            <Gauge /> Speaking speed
          </div>
          <div className="value">
            {wpm || '—'}
            {wpm ? <small>wpm</small> : null}
          </div>
        </div>
        <div className="card stat">
          <div className="label">
            <Timer /> Time saved
          </div>
          <div className="value">
            {savedMin >= 60 ? (savedMin / 60).toFixed(1) : savedMin}
            <small>{savedMin >= 60 ? 'hours' : 'min'}</small>
          </div>
        </div>
        <div className="card stat">
          <div className="label">
            <Flame /> Day streak
          </div>
          <div className="value">
            {streak}
            <small>{streak === 1 ? 'day' : 'days'}</small>
          </div>
        </div>
      </div>

      <div className="grid g2" style={{ marginTop: 16, gridTemplateColumns: '1fr 1.4fr' }}>
        <div className="card">
          <h2>This week</h2>
          <div className="week" aria-label="Words dictated per day this week">
            {week.map((d, i) => (
              <div className="col" key={i} title={`${d.words} words`}>
                <div className={`bar ${d.words ? 'has' : ''}`} style={{ height: `${Math.max(4, (d.words / maxDay) * 92)}%` }} />
                <span className="day">{d.label}</span>
              </div>
            ))}
          </div>
          <p className="muted small" style={{ margin: '12px 0 0' }}>
            {stats.totalWords.toLocaleString()} words dictated in total, no limits.
          </p>
        </div>

        <div className="card">
          <div className="row" style={{ marginBottom: 6 }}>
            <h2 style={{ margin: 0 }}>Recent</h2>
            <span className="spacer" />
            {history.length > 0 && (
              <button className="btn ghost sm" onClick={() => go('history')}>
                View all
              </button>
            )}
          </div>
          {recent.length === 0 ? (
            <div className="empty">
              <Mic />
              <b>Nothing here yet</b>
              <span>Your dictations appear here, stored only on this PC.</span>
            </div>
          ) : (
            <div className="list">
              {recent.map((h) => (
                <div className="item" key={h.id}>
                  <div className="when">{timeAgo(h.at)}</div>
                  <div className="body">
                    <div className="text" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                      {h.text || <span className="muted">{h.error ?? 'No words detected'}</span>}
                    </div>
                  </div>
                  {h.text && (
                    <div className="actions">
                      <button className="icon-btn" aria-label="Copy" onClick={() => window.vf.copy(h.text).then(() => toast('Copied'))}>
                        <Copy />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
