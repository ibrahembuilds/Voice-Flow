# How Voice Flow works

Voice Flow is an Electron app for Windows. A small main process does the work: it watches the keyboard, records through a hidden overlay window, transcribes with a local whisper.cpp engine while you speak, cleans up the text and puts it into whatever app you are using. Everything below runs on your PC unless you choose a cloud engine or AI polish.

- [The parts](#the-parts)
- [One dictation, step by step](#one-dictation-step-by-step)
- [Real-time transcription](#real-time-transcription)
- [Putting text into other apps](#putting-text-into-other-apps)
- [Cleanup](#cleanup)
- [Starting automatically](#starting-automatically)
- [Where things are stored](#where-things-are-stored)
- [Source map](#source-map)
- [Tests](#tests)

## The parts

```mermaid
flowchart LR
  subgraph Windows
    KB["Keyboard<br/>(GetAsyncKeyState)"]
    APP["The app you type in<br/>(Slack, Word, VS Code...)"]
    CLIP["Clipboard"]
  end

  subgraph Main["Voice Flow main process (Node.js)"]
    HK["hotkeys.ts<br/>shortcut watcher, every 15 ms"]
    DIC["dictation.ts<br/>runs each dictation"]
    STR["streaming.ts<br/>live transcription"]
    WS["whisperServer.ts<br/>keeps the engine warm"]
    CL["cleanup.ts<br/>offline text cleanup"]
    AI["ai.ts<br/>optional AI polish"]
    LT["livetype.ts / insert.ts<br/>typing and pasting"]
    ST["store.ts<br/>settings, history, stats"]
  end

  subgraph Overlay["Overlay window (hidden, click-through)"]
    REC["recorder.ts + AudioWorklet<br/>microphone, 16 kHz"]
    BAR["Recording bar<br/>and live words"]
  end

  UI["Main window (React)<br/>Home, History, Dictionary,<br/>Snippets, Style, Settings"]
  ENG["voiceflow-engine.exe<br/>whisper.cpp server on 127.0.0.1"]
  CLOUD["Groq / OpenAI / Claude<br/>(only with your key)"]

  KB --> HK --> DIC
  DIC <-->|"start / stop / live text"| BAR
  REC -->|"audio every 128 ms"| DIC
  DIC --> STR --> WS <-->|"HTTP"| ENG
  DIC --> CL
  CL -.-> AI -.-> CLOUD
  DIC --> LT --> APP
  LT <--> CLIP
  DIC --> ST <--> UI
```

| Part | What it does |
|---|---|
| **Shortcut watcher** (`hotkeys.ts`) | Reads the key state every 15 ms through the Windows API. Unlike normal global shortcuts this sees a key being *released* (needed for push to talk) and allows combos made only of modifiers, such as `Ctrl + Win`. It stops the Start menu from opening when Win is part of a shortcut. |
| **Overlay** (`overlay.tsx`, `lib/recorder.ts`) | A transparent, always-on-top window that never takes the focus. It records the microphone with an AudioWorklet at 16 kHz, draws the level bars and shows the words as they are recognised. |
| **Dictation** (`dictation.ts`) | One dictation from start to finish: remembers which app you were in, streams the audio into live transcription, cleans the text, inserts it and saves it to history. |
| **Live transcription** (`streaming.ts`) | Turns the growing recording into text while you speak (see below). |
| **Engine** (`whisperServer.ts`, `transcribe.ts`) | Starts `voiceflow-engine.exe` (whisper.cpp's server) once and keeps the model loaded, so each request only pays for the audio. The command-line `whisper-cli.exe` is the fallback. Groq and OpenAI can be used instead, with your own key. |
| **Cleanup and AI** (`cleanup.ts`, `ai.ts`) | Offline cleanup is always on (Smart) or minimal (Raw). AI polish (Groq, OpenAI or Claude) is optional; if it rewrites too much, the offline result is used. |
| **Typing and pasting** (`livetype.ts`, `insert.ts`, `win32.ts`) | Types Unicode text with `SendInput`, or pastes with `Ctrl + V` and then restores your clipboard. |
| **Store** (`store.ts`) | Settings, history, dictionary, snippets and stats as JSON files; API keys encrypted with Windows DPAPI. |
| **Main window** (`src/renderer`) | The React app. It can be closed to free memory; Voice Flow keeps running in the tray. |

## One dictation, step by step

```mermaid
sequenceDiagram
  autonumber
  actor You
  participant HK as Shortcut watcher
  participant D as Dictation
  participant O as Overlay (mic)
  participant S as Live transcription
  participant E as Offline engine
  participant A as Your app

  You->>HK: hold Ctrl + Win
  HK->>D: start
  D->>D: remember the focused app (window handle, exe name)
  D->>O: start recording
  loop while you speak
    O->>D: audio chunk (128 ms)
    D->>S: push audio
    S->>E: transcribe the current phrase
    E-->>S: text
    S-->>D: committed + confirmed + tentative words
    D-->>O: live words for the bar
    D-->>A: hands-free only: type the settled words
  end
  You->>HK: release
  HK->>D: stop
  O->>D: full recording (WAV)
  D->>S: finish: transcribe only the last few words
  S-->>D: full transcript
  D->>D: cleanup, snippets, dictionary, tone
  D->>D: save to history (before inserting, so nothing is lost)
  D->>A: paste (push to talk) or type the rest (hands-free)
  D-->>O: done
```

If you switch to another window while dictating, typing stops and the full text goes to the clipboard instead. `Esc` cancels and removes anything already typed.

## Real-time transcription

Whisper is not a streaming model: it transcribes a clip of audio. Voice Flow makes it feel live by transcribing the **current phrase** over and over as it grows, and **committing** the phrase when you pause, so each pass stays short.

```mermaid
flowchart TD
  A["New audio from the mic"] --> B{"Did you pause?<br/>(0.5 s of silence; 0.2-0.3 s once<br/>the phrase is long)"}
  B -- yes --> C["Transcribe the phrase up to the pause<br/>and commit it: it never changes again"]
  C --> D["Next phrase starts after the pause"]
  B -- no --> E{"At least 1 s of phrase<br/>and 0.3 s of new speech?"}
  E -- no --> A
  E -- yes --> F["Transcribe the phrase so far<br/>(engine window sized to the clip + 2 s)"]
  F --> G["Words two passes agree on are 'confirmed';<br/>the rest is 'tentative' (grey)"]
  G --> A
  D --> A
```

The details that make it accurate and fast:

- **Agreement before confirming.** A word is confirmed only when two passes in a row agree on it, and the last word of a pass never is (it may be cut off mid-word). Confirmed words are what hands-free mode types, so typed text rarely needs correcting.
- **Context.** Each pass gets the end of what was already said as a prompt, which keeps punctuation and capitals consistent across phrases.
- **Small encoder window.** Whisper normally processes 30 s of audio every time. Voice Flow sets `audio_ctx` to the clip length plus 2 s, which makes short passes several times faster.
- **Pause detection from the audio itself.** Pauses are found from the loudness of 20 ms frames, so commits happen at the right place however long the passes take.
- **Repairs.** Whisper sometimes repeats a phrase, echoes its prompt, or invents "Thanks for watching!" on silence. These are detected and removed. A period that only came from a pause ("I think we should. Move the launch") is joined back into one sentence.
- **Crash-safe.** If the engine stops, it is restarted and the pass retried. If live transcription fails completely, the whole recording is transcribed in one go.

The result: on a 2019 laptop (i7-8665U, base.en model), words appear about a second after you start talking, and the text is ready 0 to 0.3 s after you stop, instead of 2 to 3 s for transcribing the whole recording at the end.

## Putting text into other apps

| Mode | How text gets in |
|---|---|
| Push to talk (`Ctrl + Win`) | When you let go: the text is put on the clipboard, `Ctrl + V` is sent, and your previous clipboard (text, images, files) is restored half a second later. |
| Hands-free (`Ctrl + Win + Space`) | While you speak: the difference between what is typed and what is now settled is typed with `SendInput` (Unicode), usually just the new words, sometimes a backspace or two for a correction. It waits while you hold a modifier key, so letters never turn into shortcuts. |

Safety rules: Voice Flow only types into the window that had the focus when you started. If no text box has the focus (the desktop, the taskbar), the text goes to the clipboard and you get a notification. `Alt + Shift + Z` pastes the last dictation again.

## Cleanup

Smart cleanup runs offline on every dictation, in this order:

1. Drop non-speech tags (`[BLANK_AUDIO]`, `(music)`) and known Whisper hallucinations.
2. "Scratch that" deletes the sentence before it.
3. Remove fillers (um, uh, er) and stutters ("I I think").
4. Spoken commands: "new line", "new paragraph".
5. Dictionary: fix the spelling of your names and jargon (they are also given to the engine as hints).
6. Snippets: a trigger phrase becomes its full text.
7. Spacing and capitals.
8. Style for the app category: formal, casual or very casual for personal chat, work chat, email and everything else. Code editors and terminals keep the text literal.

Optional **AI polish** then sends only the text (never audio) to the provider you chose, to fix grammar, apply self-corrections ("at 3, no, 4 pm") and format lists. Its answer is length-checked against the original; if it changed too much, the offline result is used.

## Starting automatically

- At login: a normal Windows startup entry runs `Voice Flow.exe --hidden` (tray only).
- After sleep or unlock: a scheduled task "Voice Flow (wake)" starts it if it is not running, and the running app re-arms its shortcut watcher and engine when Windows resumes.
- Only one copy runs at a time; starting it again opens the window.

## Where things are stored

`%APPDATA%\Voice Flow`:

| File | Contents |
|---|---|
| `settings.json` | Settings |
| `data.json` | History, dictionary, snippets, stats |
| `secrets.json` | API keys, encrypted with Windows DPAPI |
| `models\` | Downloaded speech models (`ggml-*.bin`) |

Nothing is sent anywhere with the offline engine and Smart cleanup. There is no telemetry, no account and no screenshots.

## Source map

```
electron/            main process
  main.ts            app start, windows, tray, IPC, auto-start, self-test
  hotkeys.ts         shortcut watcher (key state polling)
  dictation.ts       one dictation from start to finish
  streaming.ts       live transcription (phrases, agreement, repairs)
  whisperServer.ts   warm whisper.cpp server, WAV helpers, repetition checks
  transcribe.ts      engine choice: offline, Groq, OpenAI, fallbacks
  models.ts          speech model list and downloads
  cleanup.ts         offline cleanup
  ai.ts              optional AI polish and Command mode
  livetype.ts        type-as-you-speak
  insert.ts          paste and clipboard restore
  win32.ts           Windows API calls through koffi
  autostart.ts       wake/unlock scheduled task
  store.ts           settings and data files
  preload.ts         bridge between the windows and the main process
src/renderer/        user interface (React)
  App.tsx, pages/    main window
  overlay.tsx        recording bar and live words
  lib/recorder.ts    microphone capture (AudioWorklet)
src/shared/types.ts  types shared by both sides
resources/whisper/   whisper.cpp engine binaries (Windows x64)
build/               icons and installer script
scripts/             build, icons, tests, screenshots
```

## Tests

| Command | What it checks |
|---|---|
| `npm test` | Unit tests for cleanup and live transcription (with a simulated engine) |
| `npm run test:engine` | Streams test recordings through the real offline engine at real-time speed: accuracy (word error rate), time to first words, wait after you stop |
| `npm run test:app` | The real app end to end in a private test window: paste, type as you speak, cancel, switching windows, engine crash, silence, clipboard restored |
| `npm run test:ui` | Every page and Settings tab: script errors, layout at the smallest window size, dark theme, first-run setup |

`node scripts/screenshots.mjs` regenerates the screenshots in `docs/screenshots`.
