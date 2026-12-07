# Voice Flow

[![CI](https://github.com/ibrahembuilds/Voice-Flow/actions/workflows/ci.yml/badge.svg)](https://github.com/ibrahembuilds/Voice-Flow/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ibrahembuilds/Voice-Flow)](https://github.com/ibrahembuilds/Voice-Flow/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Private, offline-first voice dictation for Windows. Hold a shortcut in any app, speak, release, and clean, punctuated text is typed where your cursor is. Free and open source: no account, no subscription, no word limits, and with the offline engine your voice never leaves your PC.

<p align="center">
  <img src="docs/screenshots/recording-live.png" alt="The Voice Flow recording bar: your words appear above it while you speak" width="760">
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Voice Flow home screen with weekly stats and recent dictations" width="880">
</p>

## Install

1. Download **`VoiceFlow-Setup-<version>.exe`** from the [latest release](https://github.com/ibrahembuilds/Voice-Flow/releases/latest).
2. Run it. The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC": click **More info → Run anyway**.

Requirements: Windows 10 or 11, 64-bit. About 300 MB of disk space including a speech model.

The installer installs for your Windows user (no admin needed), adds Start menu and desktop shortcuts, starts Voice Flow, and sets it to start quietly in the tray each time you log in. You can turn that off in Settings → General or from the tray menu.

On first launch, a short setup:

1. Pick a speech engine. **Offline** is recommended: download a model once (57 MB "Fast (English)" / "Fast", or 181 MB "Balanced"). The app marks the right one for your PC. Groq or OpenAI work with your own API key.
2. Check your microphone.
3. Try it.

## Using it

| Action | Default shortcut |
|---|---|
| Push to talk: hold, speak, release | `Ctrl + Win` |
| Hands-free: press to start, press again to finish | `Ctrl + Win + Space` |
| Command mode: select text, hold, say what to change ("make this friendlier", "translate to Spanish"). Needs an AI key. | `Ctrl + Win + Alt` |
| Paste the last dictation again | `Alt + Shift + Z` |
| Cancel a recording | `Esc` |

Every shortcut can be changed in Settings → Shortcuts, including single keys such as `F9` or `Right Alt`.

Spoken commands: "new line", "new paragraph", "scratch that" (deletes the previous sentence).

## Real time (offline engine)

- **Words appear while you speak.** The bar at the bottom of the screen shows what Voice Flow heard: settled words in white, words that may still change in grey.
- **Hands-free types as you speak.** With `Ctrl + Win + Space`, settled words are typed straight into the app while you talk. Push to talk types when you let go, because the keys you are holding would otherwise act as shortcuts.
- **Text is ready the moment you stop.** Each phrase is transcribed while you speak, so only the last few words are left when you let go: about 0.3 s after a 12-second sentence on a 2019 laptop (i7-8665U), instead of 2-3 s.
- Live typing only types into the window you started in. Switch windows and the full text goes to the clipboard instead. `Esc` removes what was typed.
- Settings → Transcription → Real-time turns each part on or off.

## Features

- Works in every app: the text is pasted at the cursor (or typed, in hands-free mode), and your clipboard is restored afterwards.
- Smart cleanup that runs offline: removes um/uh and stutters, handles "scratch that", fixes spacing and capitals.
- Optional AI polish through Groq, OpenAI or Claude (your key). It fixes grammar, applies self-corrections ("3, no, 4 pm") and formats lists. If the AI rewrites too much, the local result is used instead.
- Dictionary: names and jargon are given to the engine as hints and their spelling is fixed afterwards.
- Snippets: say a trigger phrase and the full text is typed.
- Style per app: formal, casual or very casual for personal chat, work chat, email and everything else. Code editors and terminals keep text literal.
- History of every dictation (cleaned and raw), with a retention setting.
- Stats: words, speaking speed, time saved, day streak.

## Screenshots

| | |
|---|---|
| ![History: every dictation with the app it went to](docs/screenshots/history.png) | ![Dictionary: names and jargon spelled your way](docs/screenshots/dictionary.png) |
| **History.** Every dictation is saved before it is pasted, with the app it went to. | **Dictionary.** Names and jargon, spelled your way. |
| ![Style: formal, casual or very casual per kind of app](docs/screenshots/style.png) | ![Real-time settings: show words as you speak, type as you speak](docs/screenshots/settings-realtime.png) |
| **Style.** Formal, casual or very casual, per kind of app. | **Real-time.** Offline models and live typing. |
| ![Dark theme](docs/screenshots/home-dark.png) | ![The recording bar when the text is in](docs/screenshots/recording-done.png) |
| **Dark theme.** Follows Windows, or pick one. | **Done.** The text is in your app as soon as you stop. |

## How it works

```mermaid
flowchart LR
  K["Hold Ctrl + Win"] --> M["Microphone<br/>16 kHz"]
  M -->|"every 128 ms"| L["Live transcription<br/>phrase by phrase"]
  L <-->|"local HTTP"| E["whisper.cpp engine<br/>model kept loaded"]
  L --> C["Offline cleanup<br/>fillers, commands,<br/>dictionary, snippets, style"]
  C -.->|"optional, your key"| P["AI polish"]
  C --> T["Typed or pasted<br/>into your app"]
  C --> H["History"]
```

1. A shortcut watcher reads the keyboard every 15 ms, so it sees the moment you press **and** release the shortcut, and allows combos like `Ctrl + Win`.
2. A hidden overlay records the microphone and sends audio to the main process every 128 ms.
3. While you speak, the current phrase is transcribed again and again by a whisper.cpp engine running on your PC. When you pause, the phrase is committed and the next one starts, so each pass stays short. Words two passes agree on are settled; the rest are shown in grey.
4. When you stop, only the last few words are left to transcribe, so the text is ready in a fraction of a second.
5. The text is cleaned offline (fillers, stutters, "scratch that", "new line", your dictionary and snippets, the style for that app), saved to history, then pasted (your clipboard is put back) or typed as you speak in hands-free mode.

The full guide, with diagrams of every part, is in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Why Voice Flow

Built to fix the most common complaints about voice dictation apps.

| Common complaint | Voice Flow |
|---|---|
| Screenshots of the active window sent to the cloud; no offline mode | No screenshots, no keystroke logging, no telemetry, no account. The bundled whisper.cpp engine runs offline. |
| ~800 MB RAM / ~8% CPU while idle | Tray app with software rendering; the main window is freed when closed. The speech engine keeps its model ready (about 150 MB, no CPU while idle); turn off "Keep the speech engine ready" to unload it 2 minutes after use. |
| $12–15/month and a ~2,000-words/week free cap | Free, no word limits. Cloud engines are optional and use your own key. |
| Over-aggressive auto-cleanup changes your words | Three cleanup levels (Raw / Smart / AI). AI output is length-checked. History keeps the raw transcript. |
| Text lost when the paste goes wrong | Saved to history before pasting. If no text box is focused, the text goes to the clipboard and you get a notification. `Alt+Shift+Z` pastes it again. |
| Windows has no Fn key; Ctrl+Win opens the Start menu | Any shortcut works, in hold or hands-free mode, and the Start menu is suppressed. |
| Bluetooth headset switches to low-quality call mode | Microphone picker with a live level meter and a warning for Bluetooth headset mics. |
| Slow transcription | Real-time offline engine: words show while you speak and the text is ready about 0.3 s after you stop (12 s sentence, 2019 i7). The model stays loaded, each phrase is transcribed during the pause after it, and the encoder window is sized to the phrase. Falls back to the offline engine if the cloud is unreachable. |
| Phantom text on silence | Voice-activity gate plus a filter for known Whisper hallucinations. |

## Privacy

- Offline engine with Smart cleanup: nothing leaves your PC.
- Cloud engine: audio goes only to the provider you chose, with your key.
- AI polish: only the text transcript is sent, never audio.
- API keys are encrypted with Windows DPAPI. All data is in `%APPDATA%\Voice Flow` (Settings → Privacy → Open). "Erase everything" deletes it.

## Build from source

You need Windows 10/11 x64, [Node.js](https://nodejs.org/) 22 or newer and Git.

```bash
git clone https://github.com/ibrahembuilds/Voice-Flow.git
cd Voice-Flow
npm install
npm start           # build and run
npm run dist        # build the installer: release/VoiceFlow-Setup-<version>.exe
```

The offline engine binaries (whisper.cpp) are included in `resources/whisper`, so no extra setup is needed. Speech models are downloaded by the app on first launch.

## Development

```bash
npm run typecheck
npm test            # cleanup + live transcription unit tests
npm run test:speech # make the test recordings (Windows text-to-speech), once
npm run test:engine # stream each recording through the real offline engine: accuracy and speed
npm run test:app    # real app E2E: paste, type-as-you-speak, cancel, window switch, engine crash, silence
npm run test:ui     # every page and Settings tab: script errors, layout, screenshots
npm run screenshots # regenerate the images in docs/screenshots
node scripts/test-streaming.mjs --live speech.wav   # stream a recording through the real engine, with timings
```

Stack: Electron 45, React 19, TypeScript, Vite, esbuild. koffi provides Win32 FFI for global key state, paste, typing (SendInput) and foreground-app detection. whisper.cpp b5907 is the offline engine (in `resources/whisper`: `voiceflow-engine.exe` is its `whisper-server`, `whisper-cli.exe` the fallback). The installer is built with electron-builder (NSIS).

- `electron/`: main process (`dictation.ts` pipeline, `streaming.ts` live transcription, `whisperServer.ts` warm engine, `livetype.ts` type-as-you-speak, `hotkeys.ts`, `transcribe.ts`, `cleanup.ts`, `ai.ts`, `insert.ts`, `store.ts`, `win32.ts`)
- `src/renderer/`: UI (`App.tsx`, `pages/`) and the recording overlay (`overlay.tsx`, `lib/recorder.ts`)

Developer self-test: `VOICEFLOW_SELFTEST=path\to\speech.wav` streams a WAV through the full live pipeline at real-time speed. Add `VOICEFLOW_DRYRUN=1` to never paste or type, `VOICEFLOW_USERDATA=<folder>` to use a separate data folder, `VOICEFLOW_MODELS_DIR=<folder>` to reuse downloaded models. `VOICEFLOW_DEBUG=1` logs every live pass.

`npm run test:app` opens a small private window titled "VF Test Target" that takes the keyboard focus for a few seconds per scenario; the app under test may only type or paste into that window, never into anything else, and the test checks your clipboard is unchanged afterwards. Avoid typing while it runs.

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/ibrahembuilds/Voice-Flow/issues). Pull requests are welcome too: please run `npm run typecheck` and `npm test` first.

## License

[MIT](LICENSE) © ibrahembuilds. Voice Flow bundles whisper.cpp and other open-source software; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
