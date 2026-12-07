import { BookA, History as HistoryIcon, Home as HomeIcon, Palette, Settings as SettingsIcon, ShieldCheck, Cloud, Zap } from 'lucide-react';
import { useState } from 'react';
import { Keys } from './components';
import { StateProvider, useApp } from './lib/state';
import { Dictionary } from './pages/Dictionary';
import { History } from './pages/History';
import { Home } from './pages/Home';
import { Onboarding } from './pages/Onboarding';
import { Settings } from './pages/Settings';
import { Snippets } from './pages/Snippets';
import { Style } from './pages/Style';

export type Page = 'home' | 'history' | 'dictionary' | 'snippets' | 'style' | 'settings';

const NAV: { id: Page; label: string; icon: typeof HomeIcon }[] = [
  { id: 'home', label: 'Home', icon: HomeIcon },
  { id: 'history', label: 'History', icon: HistoryIcon },
  { id: 'dictionary', label: 'Dictionary', icon: BookA },
  { id: 'snippets', label: 'Snippets', icon: Zap },
  { id: 'style', label: 'Style', icon: Palette },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

function EngineCard() {
  const { state } = useApp();
  const s = state.settings;
  const local = s.engine === 'local';
  const aiOn = s.cleanup === 'ai' && state.keys[s.polishProvider];
  const fullyPrivate = local && !aiOn;
  return (
    <div className="engine-card">
      <div className="row">
        {fullyPrivate ? <ShieldCheck size={15} color="var(--ok)" /> : <Cloud size={15} color="var(--warn)" />}
        {local ? 'Offline engine' : s.engine === 'groq' ? 'Groq cloud' : 'OpenAI cloud'}
      </div>
      <p>{fullyPrivate ? 'Your voice never leaves this PC.' : aiOn && local ? 'Speech stays local; text is polished by AI.' : 'Audio is sent to your cloud provider.'}</p>
      <p style={{ marginTop: 10 }}>
        <Keys hotkey={s.hotkeys.hold} /> <span style={{ marginLeft: 4 }}>to talk</span>
      </p>
    </div>
  );
}

function Shell() {
  const { state } = useApp();
  const [page, setPage] = useState<Page>('home');
  const [onboardingDone, setOnboardingDone] = useState(state.settings.onboarded);

  if (!onboardingDone) return <Onboarding onDone={() => setOnboardingDone(true)} />;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src="./logo.svg" alt="" />
          <b>Voice Flow</b>
        </div>
        <nav className="nav" aria-label="Main">
          {NAV.map(({ id, label, icon: Icon }) => (
            <button key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}>
              <Icon /> {label}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <EngineCard />
        </div>
      </aside>
      <div className="main">
        <div className="titlebar" />
        <div className="content">
          {page === 'home' && <Home go={setPage} />}
          {page === 'history' && <History />}
          {page === 'dictionary' && <Dictionary />}
          {page === 'snippets' && <Snippets />}
          {page === 'style' && <Style />}
          {page === 'settings' && <Settings />}
        </div>
      </div>
    </div>
  );
}

export function App() {
  return (
    <StateProvider>
      <Shell />
    </StateProvider>
  );
}
