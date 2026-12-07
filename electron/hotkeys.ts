// Global shortcuts by polling key state (GetAsyncKeyState) every 15 ms.
// Unlike Electron's globalShortcut this sees key *release*, which push-to-talk needs,
// and it supports modifier-only combos like Ctrl+Win (Windows has no Fn key to use).
import type { Hotkey, HotkeyId } from '../src/shared/types';
import { isComboKeyDown, isDown, suppressStartMenu, VK } from './win32';

export interface HotkeyHandlers {
  onHoldStart(): void;
  onHoldEnd(heldMs: number): void;
  onHandsFreeToggle(): void;
  onCommandStart(): void;
  onCommandEnd(heldMs: number): void;
  onPasteLast(): void;
  onEscape(): void;
  isBusy(): 'idle' | 'hold' | 'handsFree' | 'command' | 'processing';
}

type ComboState = { down: boolean; since: number };

const usesWinOrAlt = (h: Hotkey) => h.keys.some((k) => [0x5b, 0x5c, 0x12, 0xa4, 0xa5].includes(k));

export class HotkeyEngine {
  private timer: NodeJS.Timeout | null = null;
  private state: Record<HotkeyId, ComboState> = {
    hold: { down: false, since: 0 },
    handsFree: { down: false, since: 0 },
    command: { down: false, since: 0 },
    pasteLast: { down: false, since: 0 },
  };
  private escDown = false;
  private paused = false;

  constructor(private getHotkeys: () => Record<HotkeyId, Hotkey>, private h: HotkeyHandlers) {}

  start() {
    if (process.platform !== 'win32' || this.timer) return;
    this.timer = setInterval(() => this.tick(), 15);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Pause while the settings page records a new shortcut. */
  setPaused(p: boolean) {
    this.paused = p;
  }

  private comboDown(h: Hotkey): boolean {
    return h.keys.length > 0 && h.keys.every(isComboKeyDown);
  }

  private tick() {
    if (this.paused) return;
    const keys = this.getHotkeys();
    const now = Date.now();
    const busy = this.h.isBusy();

    const down: Record<HotkeyId, boolean> = {
      hold: this.comboDown(keys.hold),
      handsFree: this.comboDown(keys.handsFree),
      command: this.comboDown(keys.command),
      pasteLast: this.comboDown(keys.pasteLast),
    };
    // A longer combo that contains a shorter one wins (Ctrl+Win+Space beats Ctrl+Win).
    const longer = (a: HotkeyId, b: HotkeyId) => keys[a].keys.length > keys[b].keys.length && keys[b].keys.every((k) => keys[a].keys.includes(k));
    const pressed = (id: HotkeyId) => down[id] && !this.state[id].down;
    const released = (id: HotkeyId) => !down[id] && this.state[id].down;

    // Hands-free toggle (edge triggered).
    if (pressed('handsFree')) {
      if (usesWinOrAlt(keys.handsFree)) suppressStartMenu();
      this.h.onHandsFreeToggle();
    }

    // Command mode (hold).
    if (pressed('command') && (busy === 'idle' || busy === 'hold')) {
      if (usesWinOrAlt(keys.command)) suppressStartMenu();
      this.h.onCommandStart();
    } else if (released('command') && this.h.isBusy() === 'command') {
      this.h.onCommandEnd(now - this.state.command.since);
    }

    // Push-to-talk (hold). Ignore if a longer combo containing it is what's actually pressed.
    const holdShadowed = (down.handsFree && longer('handsFree', 'hold')) || (down.command && longer('command', 'hold'));
    if (pressed('hold') && !holdShadowed && busy === 'idle') {
      if (usesWinOrAlt(keys.hold)) suppressStartMenu();
      this.h.onHoldStart();
    } else if (released('hold') && this.h.isBusy() === 'hold') {
      this.h.onHoldEnd(now - this.state.hold.since);
    }

    if (pressed('pasteLast') && busy === 'idle') this.h.onPasteLast();

    const esc = isDown(VK.ESCAPE);
    if (esc && !this.escDown && busy !== 'idle') this.h.onEscape();
    this.escDown = esc;

    for (const id of Object.keys(down) as HotkeyId[]) {
      if (down[id] && !this.state[id].down) this.state[id] = { down: true, since: now };
      else if (!down[id] && this.state[id].down) this.state[id] = { down: false, since: now };
    }
  }

  /**
   * Records a new shortcut: waits for the user to press a combination and let go,
   * returning every key that was held at the same time. Times out after 8 s.
   */
  capture(): Promise<number[]> {
    const candidates: number[] = [];
    for (let vk = 0x08; vk <= 0xfe; vk++) {
      // Skip mouse buttons, generic L/R duplicates (we keep generic Ctrl/Alt/Shift), and the mask key.
      if ([0x01, 0x02, 0x04, 0x05, 0x06, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0xe8, 0xff].includes(vk)) continue;
      candidates.push(vk);
    }
    this.setPaused(true);
    return new Promise((resolve) => {
      const best = new Set<number>();
      const started = Date.now();
      let anyDown = false;
      const t = setInterval(() => {
        const nowDown = candidates.filter((vk) => isDown(vk)).map((vk) => (vk === 0x5c ? 0x5b : vk));
        if (nowDown.length) {
          anyDown = true;
          if (nowDown.length >= best.size) {
            best.clear();
            nowDown.forEach((k) => best.add(k));
          }
          if (nowDown.some((k) => k === 0x5b || k === 0x12)) suppressStartMenu();
        }
        const finished = anyDown && nowDown.length === 0;
        if (finished || Date.now() - started > 8000) {
          clearInterval(t);
          this.setPaused(false);
          resolve([...best]);
        }
      }, 15);
    });
  }
}
