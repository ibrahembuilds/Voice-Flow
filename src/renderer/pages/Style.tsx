import { CATEGORY_LABELS, type AppCategory, type Tone } from '../../shared/types';
import { Seg } from '../components';
import { useApp } from '../lib/state';

const APPS: Record<AppCategory, string> = {
  personal: 'WhatsApp, Telegram, Discord, Messenger, Signal',
  work: 'Slack, Microsoft Teams, Zoom chat, Google Chat',
  email: 'Outlook, Thunderbird, Gmail and Outlook in the browser',
  code: 'VS Code, Cursor, JetBrains IDEs, Windows Terminal, PowerShell',
  other: 'Word, Notion, browsers, AI chats and every other app',
};

const SAMPLE: Record<AppCategory, Record<Tone, string>> = {
  personal: {
    formal: 'Are you free for dinner on Friday? I can book the place near the station.',
    casual: 'Are you free for dinner on Friday? I can book the place near the station',
    'very-casual': 'are you free for dinner on friday? i can book the place near the station',
  },
  work: {
    formal: "I've pushed the fix to staging. Can someone review it before 3 PM?",
    casual: "I've pushed the fix to staging. Can someone review it before 3 PM?",
    'very-casual': "i've pushed the fix to staging. can someone review it before 3 PM?",
  },
  email: {
    formal: 'Hi Sara, thank you for the update. I will send the signed contract by Thursday.',
    casual: 'Hi Sara, thanks for the update. I will send the signed contract by Thursday',
    'very-casual': 'hi sara, thanks for the update. will send the signed contract by thursday',
  },
  code: {
    formal: 'Refactor the useAuth hook so it returns the session and a loading flag.',
    casual: 'Refactor the useAuth hook so it returns the session and a loading flag.',
    'very-casual': 'Refactor the useAuth hook so it returns the session and a loading flag.',
  },
  other: {
    formal: 'The quarterly numbers look strong. Revenue grew twelve percent compared with last year.',
    casual: 'The quarterly numbers look strong. Revenue grew twelve percent compared with last year',
    'very-casual': 'the quarterly numbers look strong. revenue grew twelve percent compared with last year',
  },
};

const TONES: { value: Tone; label: string }[] = [
  { value: 'formal', label: 'Formal' },
  { value: 'casual', label: 'Casual' },
  { value: 'very-casual', label: 'Very casual' },
];

export function Style() {
  const { state } = useApp();
  const tones = state.settings.tones;
  const set = (cat: AppCategory, t: Tone) => window.vf.setSettings({ tones: { ...tones, [cat]: t } });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Style</h1>
          <p>Voice Flow sees which app you're typing in and matches how you write there. Your words never change, only capitalisation and punctuation.</p>
        </div>
      </div>
      <div className="grid g2">
        {(Object.keys(CATEGORY_LABELS) as AppCategory[]).map((cat) => (
          <div className="card tone-card" key={cat}>
            <div>
              <h2 style={{ marginBottom: 4 }}>{CATEGORY_LABELS[cat]}</h2>
              <div className="apps">{APPS[cat]}</div>
            </div>
            {cat === 'code' ? (
              <div className="badge">Literal: identifiers and casing kept exactly</div>
            ) : (
              <Seg value={tones[cat]} options={TONES} onChange={(t) => set(cat, t)} />
            )}
            <div className="preview">{SAMPLE[cat][tones[cat]]}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
