// Type-as-you-speak: keeps the text typed into the focused app equal to the live transcript.
// Each update types only the difference (usually just new words; occasionally a backspace or
// two when a word is corrected, or a sentence after "scratch that").
//
// Safety: it only ever types into the window that was focused when dictation started. If the
// user switches windows, live typing stops for this dictation and nothing is deleted anywhere else.
import { anyModifierDown, foregroundHandle, typeText } from './win32';

/** Number of leading characters (code points) two strings share. */
export function commonPrefix(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
}

/** What to send to turn `typed` into `target`: backspaces, then new text. */
export function diffEdit(typed: string, target: string): { backspaces: number; text: string } {
  const p = commonPrefix(typed, target);
  return { backspaces: Array.from(typed).length - p, text: Array.from(target).slice(p).join('') };
}

export class LiveTyper {
  typed = '';
  lost = false;
  private pending: string | null = null;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly window: bigint) {}

  /** True while the original window still has focus. */
  stillFocused(): boolean {
    if (this.lost) return false;
    if (foregroundHandle() !== this.window) this.lost = true;
    return !this.lost;
  }

  /** Brings the app's text in line with `target`. Waits while the user holds a modifier key. */
  update(target: string) {
    this.pending = target;
    this.flush();
  }

  private flush() {
    if (this.pending === null || !this.stillFocused()) return;
    if (anyModifierDown()) {
      // Typing now would turn letters into shortcuts (Ctrl+S, Win+L...). Try again shortly.
      if (!this.retry) this.retry = setTimeout(() => ((this.retry = null), this.flush()), 40);
      return;
    }
    const target = this.pending;
    this.pending = null;
    const { backspaces, text } = diffEdit(this.typed, target);
    if (backspaces === 0 && !text) return;
    typeText(backspaces, text);
    this.typed = target;
  }

  /**
   * Final text. Waits (up to 1.5 s) for modifier keys to be released, since the hands-free
   * shortcut may still be held. Returns false if the text could not be typed here.
   */
  async finish(target: string): Promise<boolean> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const t0 = Date.now();
    while (anyModifierDown() && Date.now() - t0 < 1500) await new Promise((r) => setTimeout(r, 15));
    if (!this.stillFocused() || anyModifierDown()) return false;
    this.pending = target;
    this.flush();
    return this.typed === target;
  }

  /** Removes everything typed in this dictation (on cancel). Only in the original window. */
  undo() {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.pending = null;
    if (!this.typed || !this.stillFocused() || anyModifierDown()) return;
    typeText(Array.from(this.typed).length, '');
    this.typed = '';
  }
}
