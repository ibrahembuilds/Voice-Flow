# Third-party software

Voice Flow is MIT licensed (see [LICENSE](LICENSE)). It includes or is built with the following software.

## Bundled with the app

| Software | Used for | License |
|---|---|---|
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) b5907 and [ggml](https://github.com/ggml-org/ggml) | Offline speech engine. The files in `resources/whisper` are its unmodified Windows x64 release binaries; `voiceflow-engine.exe` is `whisper-server.exe` renamed. | MIT, Copyright (c) 2023-2024 The ggml authors |
| [Electron](https://www.electronjs.org/) | Desktop app runtime | MIT, Copyright (c) Electron contributors, Copyright (c) 2013-2020 GitHub Inc. |
| [React](https://react.dev/) and React DOM | User interface | MIT, Copyright (c) Meta Platforms, Inc. and affiliates |
| [koffi](https://koffi.dev/) | Calls into Windows (keyboard state, typing, paste, active window) | MIT, Copyright (C) Niels Martignène |
| [Lucide](https://lucide.dev/) icons (lucide-react) | Icons | ISC, Copyright (c) Lucide Contributors |
| [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) | Optional AI polish with Claude (your own key) | Apache-2.0, Copyright Anthropic, PBC |

Speech models (downloaded by the app on first use, not stored in this repository) are OpenAI Whisper models converted to the ggml format, published at [huggingface.co/ggerganov/whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp) under the MIT license.

## Build tools

Vite, esbuild, TypeScript, electron-builder and sharp are used to build the app and are not shipped in it. Their licenses are in their packages under `node_modules`.

The full license texts of npm packages are included in their folders under `node_modules` after `npm install`. The MIT license text of whisper.cpp:

```
MIT License

Copyright (c) 2023-2024 The ggml authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
