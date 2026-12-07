import { Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { useState } from 'react';
import type { Snippet } from '../../shared/types';
import { useApp } from '../lib/state';

export function Snippets() {
  const { state, toast } = useApp();
  const [editing, setEditing] = useState<Partial<Snippet> | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.trigger?.trim() || !editing.text?.trim()) return;
    await window.vf.saveSnippet({ ...editing, trigger: editing.trigger, text: editing.text });
    toast('Snippet saved');
    setEditing(null);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Snippets</h1>
          <p>Say a short trigger phrase and Voice Flow types the full text: your email signature, a calendar link, your address or a canned reply.</p>
        </div>
        {!editing && (
          <button className="btn primary" onClick={() => setEditing({ trigger: '', text: '' })}>
            <Plus /> New snippet
          </button>
        )}
      </div>

      {editing && (
        <form className="card" onSubmit={save}>
          <div className="stack">
            <label className="field">
              When I say
              <input className="input" autoFocus value={editing.trigger} onChange={(e) => setEditing({ ...editing, trigger: e.target.value })} placeholder="e.g. my calendar link" />
            </label>
            <label className="field">
              Type this
              <textarea className="textarea" value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} placeholder="https://cal.example.com/you/30min" />
            </label>
            <div className="row">
              <button className="btn primary" type="submit" disabled={!editing.trigger?.trim() || !editing.text?.trim()}>
                Save snippet
              </button>
              <button className="btn ghost" type="button" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="card">
        {state.snippets.length === 0 ? (
          <div className="empty">
            <Zap />
            <b>No snippets yet</b>
            <span>Try one for your email sign-off: say "my sign off" and get the whole thing typed.</span>
          </div>
        ) : (
          <div>
            {state.snippets.map((s) => (
              <div className="snippet" key={s.id}>
                <div className="trigger">“{s.trigger}”</div>
                <div className="expansion">{s.text}</div>
                <div className="row" style={{ gap: 2 }}>
                  <button className="icon-btn" aria-label="Edit" onClick={() => setEditing(s)}>
                    <Pencil />
                  </button>
                  <button className="icon-btn" aria-label="Delete" onClick={() => window.vf.removeSnippet(s.id)}>
                    <Trash2 />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
