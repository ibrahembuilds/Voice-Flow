// Put text into whatever app has focus, then put the user's clipboard back.
// (Electron 45 clipboard API: async, W3C-style ClipboardItem.)
import { clipboard, ClipboardItem } from 'electron';
import { getForegroundApp, isDesktopOrShell, sendChord, VK, waitForModifiersReleased } from './win32';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Snapshot = Record<string, any>[];

async function snapshot(): Promise<Snapshot> {
  try {
    const items = await clipboard.read();
    const out: Snapshot = [];
    for (const item of items) {
      const data: Record<string, any> = {};
      for (const type of item.types) {
        try {
          data[type] = await item.getType(type);
        } catch {
          /* format vanished while reading; skip it */
        }
      }
      if (Object.keys(data).length) out.push(data);
    }
    return out;
  } catch {
    return [];
  }
}

async function restore(s: Snapshot) {
  try {
    if (s.length === 0) clipboard.clear();
    else await clipboard.write(s.map((d) => new ClipboardItem(d)));
  } catch {
    /* restoring is best-effort */
  }
}

export type PasteResult = 'pasted' | 'copied';

/**
 * Types `text` into the focused app via the clipboard + Ctrl+V (fast, and works with
 * every input including Unicode/emoji, which synthesised keystrokes do not).
 * If nothing that accepts text has focus, the text is left on the clipboard instead.
 */
export async function insertText(text: string, keepOnClipboard: boolean): Promise<PasteResult> {
  await waitForModifiersReleased();
  const target = getForegroundApp();
  if (isDesktopOrShell(target)) {
    await clipboard.writeText(text);
    return 'copied';
  }
  const saved = keepOnClipboard ? [] : await snapshot();
  await clipboard.writeText(text);
  await sleep(30);
  sendChord(VK.CONTROL, VK.V);
  if (!keepOnClipboard) {
    // Give the target app time to read the clipboard before restoring it.
    await sleep(450);
    if ((await clipboard.readText()) === text) await restore(saved);
  }
  return 'pasted';
}

/** Copies the current selection of the focused app (for Command mode), then restores the clipboard. */
export async function readSelection(): Promise<string> {
  await waitForModifiersReleased();
  const saved = await snapshot();
  const marker = `⁣vf-${Date.now()}`;
  await clipboard.writeText(marker);
  sendChord(VK.CONTROL, VK.C);
  let selection = '';
  for (let i = 0; i < 20; i++) {
    await sleep(25);
    const now = await clipboard.readText();
    if (now !== marker) {
      selection = now;
      break;
    }
  }
  await restore(saved);
  return selection;
}
