import { Copy, FileText, History as HistoryIcon, Search, Trash2, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CATEGORY_LABELS } from '../../shared/types';
import { timeAgo } from '../components';
import { useApp } from '../lib/state';

export function History() {
  const { state, toast } = useApp();
  const [q, setQ] = useState('');
  const [showRaw, setShowRaw] = useState<Record<string, boolean>>({});
  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? state.history.filter((h) => (h.text + ' ' + h.raw + ' ' + h.app).toLowerCase().includes(s)) : state.history;
  }, [q, state.history]);

  const retention = state.settings.historyRetentionDays;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>History</h1>
          <p>
            Every dictation is saved here before it's pasted, so nothing is lost. Stored only on this PC{retention > 0 ? `, deleted after ${retention} days` : ''}.
          </p>
        </div>
        {state.history.length > 0 && (
          <button
            className="btn danger"
            onClick={() => {
              if (confirm('Delete all dictation history? This cannot be undone.')) window.vf.clearHistory().then(() => toast('History cleared'));
            }}
          >
            <Trash2 /> Clear all
          </button>
        )}
      </div>

      {retention === 0 && <div className="notice warn" style={{ marginBottom: 16 }}>History is turned off in Settings → Privacy. New dictations are not saved.</div>}

      <div className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <Search size={16} className="muted" />
          <input className="input" placeholder="Search your dictations" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search history" />
        </div>
        {items.length === 0 ? (
          <div className="empty">
            <HistoryIcon />
            <b>{q ? 'No matches' : 'No dictations yet'}</b>
            <span>{q ? 'Try another word.' : 'Hold your shortcut in any app and start talking.'}</span>
          </div>
        ) : (
          <div className="list">
            {items.map((h) => {
              const raw = showRaw[h.id];
              return (
                <div className="item" key={h.id}>
                  <div className="when">{timeAgo(h.at)}</div>
                  <div className="body">
                    <div className={`text ${raw ? 'raw' : ''}`}>{raw ? h.raw || '(empty)' : h.text || <span className="muted">{h.error ?? 'No words detected'}</span>}</div>
                    <div className="meta">
                      {h.app && <span className="badge">{h.app}</span>}
                      {h.mode === 'command' ? <span className="badge accent">Command</span> : <span className="badge">{CATEGORY_LABELS[h.category]}</span>}
                      {h.polished && <span className="badge accent"><Wand2 /> AI polished</span>}
                      {h.status === 'copied' && <span className="badge warn">Copied, not pasted</span>}
                      {h.status === 'error' && <span className="badge danger">Error</span>}
                      {h.words > 0 && <span className="badge">{h.words} words</span>}
                      <span className="badge">{h.engine || '—'}</span>
                    </div>
                    {h.error && h.status !== 'error' && <div className="muted small" style={{ marginTop: 6 }}>{h.error}</div>}
                  </div>
                  <div className="actions">
                    {h.raw && (
                      <button className="icon-btn" aria-label={raw ? 'Show cleaned text' : 'Show raw transcript'} title={raw ? 'Show cleaned text' : 'Show raw transcript'} onClick={() => setShowRaw((s) => ({ ...s, [h.id]: !raw }))}>
                        <FileText />
                      </button>
                    )}
                    {(raw ? h.raw : h.text) && (
                      <button className="icon-btn" aria-label="Copy" title="Copy" onClick={() => window.vf.copy(raw ? h.raw : h.text).then(() => toast('Copied'))}>
                        <Copy />
                      </button>
                    )}
                    <button className="icon-btn" aria-label="Delete" title="Delete" onClick={() => window.vf.removeHistory(h.id)}>
                      <Trash2 />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
