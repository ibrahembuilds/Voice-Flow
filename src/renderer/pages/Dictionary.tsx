import { BookA, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { useApp } from '../lib/state';

export function Dictionary() {
  const { state, toast } = useApp();
  const [word, setWord] = useState('');
  const [sayAs, setSayAs] = useState('');

  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!word.trim()) return;
    await window.vf.addWord(word, sayAs.split(',').map((s) => s.trim()).filter(Boolean));
    toast(`Added "${word.trim()}"`);
    setWord('');
    setSayAs('');
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Dictionary</h1>
          <p>Names, brands and jargon you use. Voice Flow gives these to the speech engine as hints and fixes their spelling afterwards.</p>
        </div>
      </div>

      <form className="card" onSubmit={add}>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1.3fr auto', alignItems: 'end' }}>
          <label className="field">
            Word or phrase
            <input className="input" value={word} onChange={(e) => setWord(e.target.value)} placeholder="e.g. Kubernetes, Aisha, GitHub" />
          </label>
          <label className="field">
            Often misheard as (optional, comma separated)
            <input className="input" value={sayAs} onChange={(e) => setSayAs(e.target.value)} placeholder="e.g. cooper netties, cube ernetes" />
          </label>
          <button className="btn primary" type="submit" disabled={!word.trim()}>
            <Plus /> Add
          </button>
        </div>
      </form>

      <div className="card">
        <h2>
          Your words <span className="muted small">({state.dictionary.length})</span>
        </h2>
        {state.dictionary.length === 0 ? (
          <div className="empty">
            <BookA />
            <b>No words yet</b>
            <span>Add the names and terms the engine gets wrong. They're fixed in every dictation from then on.</span>
          </div>
        ) : (
          <div className="chips">
            {state.dictionary.map((d) => (
              <div className="chip" key={d.id}>
                <span>
                  <b>{d.word}</b>
                  {d.sayAs.length > 0 && <small> ← {d.sayAs.join(', ')}</small>}
                </span>
                <button className="icon-btn" aria-label={`Remove ${d.word}`} onClick={() => window.vf.removeWord(d.id)}>
                  <X />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
