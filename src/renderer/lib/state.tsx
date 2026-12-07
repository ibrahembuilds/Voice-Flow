import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AppState, DownloadProgress } from '../../shared/types';

interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

interface Ctx {
  state: AppState;
  downloads: Record<string, DownloadProgress>;
  toast(text: string, kind?: 'info' | 'error'): void;
}

const StateCtx = createContext<Ctx | null>(null);

export function StateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState | null>(null);
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({});
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    window.vf.getState().then(setState);
    const offState = window.vf.onState(setState);
    const offProg = window.vf.onModelProgress((p) => {
      setDownloads((d) => ({ ...d, [p.id]: p }));
      if (p.done && p.error && p.error !== 'Cancelled') toast(`Download failed: ${p.error}`, 'error');
    });
    return () => {
      offState();
      offProg();
    };
  }, []);

  // Theme follows the setting, or Windows when set to "system".
  useEffect(() => {
    if (!state) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = state.settings.theme === 'dark' || (state.settings.theme === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [state?.settings.theme]);

  const toast = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 2800);
  }, []);

  if (!state) return null;
  return (
    <StateCtx.Provider value={{ state, downloads, toast }}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
            {t.text}
          </div>
        ))}
      </div>
    </StateCtx.Provider>
  );
}

export function useApp() {
  const c = useContext(StateCtx);
  if (!c) throw new Error('useApp outside provider');
  return c;
}
