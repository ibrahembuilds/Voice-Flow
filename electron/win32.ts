// Thin Win32 bindings through koffi (prebuilt FFI, no native compile step).
// Used for: global key-state polling, synthesising Ctrl+V / Ctrl+C, and
// finding which app is in the foreground (for per-app writing styles).
import koffi from 'koffi';
import path from 'node:path';

const isWin = process.platform === 'win32';

type Fn = (...args: any[]) => any;
let GetAsyncKeyState: Fn, keybd_event: Fn, GetForegroundWindow: Fn, GetWindowThreadProcessId: Fn,
  GetWindowTextW: Fn, GetClassNameW: Fn, OpenProcess: Fn, QueryFullProcessImageNameW: Fn, CloseHandle: Fn, SendInput: Fn;

if (isWin) {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  GetAsyncKeyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)');
  keybd_event = user32.func('void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)');
  GetForegroundWindow = user32.func('void* __stdcall GetForegroundWindow()');
  GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ uint32_t* lpdwProcessId)');
  GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void* hWnd, _Out_ uint8_t* lpString, int nMaxCount)');
  GetClassNameW = user32.func('int __stdcall GetClassNameW(void* hWnd, _Out_ uint8_t* lpClassName, int nMaxCount)');
  OpenProcess = kernel32.func('void* __stdcall OpenProcess(uint32_t dwDesiredAccess, bool bInheritHandle, uint32_t dwProcessId)');
  QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(void* hProcess, uint32_t dwFlags, _Out_ uint8_t* lpExeName, _Inout_ uint32_t* lpdwSize)');
  CloseHandle = kernel32.func('bool __stdcall CloseHandle(void* hObject)');
  SendInput = user32.func('uint32_t __stdcall SendInput(uint32_t cInputs, uint8_t* pInputs, int cbSize)');
}

export const VK = {
  SHIFT: 0x10, CONTROL: 0x11, MENU: 0x12, ESCAPE: 0x1b, LWIN: 0x5b, RWIN: 0x5c,
  LSHIFT: 0xa0, RSHIFT: 0xa1, LCONTROL: 0xa2, RCONTROL: 0xa3, LMENU: 0xa4, RMENU: 0xa5,
  C: 0x43, V: 0x56,
  /** Unassigned key code. Tapping it while Win/Alt is held stops the Start menu / menu bar from opening. */
  MASK: 0xe8,
};
const KEYUP = 0x0002;
const EXTENDED = 0x0001;
/** Win and right-hand Ctrl/Alt are "extended" keys; their events must carry the flag or Windows can mis-track them. */
const ext = (vk: number) => ([0x5b, 0x5c, 0xa3, 0xa5].includes(vk) ? EXTENDED : 0);

export function isDown(vk: number): boolean {
  if (!isWin) return false;
  return (GetAsyncKeyState(vk) & 0x8000) !== 0;
}

/** Ctrl/Alt/Shift/Win generic codes also match their left/right variants. */
export function isComboKeyDown(vk: number): boolean {
  if (vk === VK.LWIN || vk === VK.RWIN) return isDown(VK.LWIN) || isDown(VK.RWIN);
  if (vk === VK.CONTROL || vk === VK.LCONTROL) return isDown(VK.CONTROL);
  if (vk === VK.MENU || vk === VK.LMENU) return isDown(VK.MENU);
  if (vk === VK.SHIFT || vk === VK.LSHIFT) return isDown(VK.SHIFT);
  return isDown(vk);
}

function tap(vk: number) {
  keybd_event(vk, 0, 0, 0);
  keybd_event(vk, 0, KEYUP, 0);
}

export function suppressStartMenu() {
  if (isWin) tap(VK.MASK);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MODIFIERS = [VK.LWIN, VK.RWIN, VK.CONTROL, VK.MENU, VK.SHIFT];

/** Wait for the user to let go of modifier keys so our Ctrl+V is not turned into Win+Ctrl+V. */
export async function waitForModifiersReleased(timeoutMs = 1500): Promise<void> {
  if (!isWin) return;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!MODIFIERS.some(isDown)) return;
    await sleep(15);
  }
  // Still held: mask Win/Alt so releasing them later does not open menus, then lift them logically.
  suppressStartMenu();
  for (const m of MODIFIERS) if (isDown(m)) keybd_event(m, 0, KEYUP | ext(m), 0);
}

export function sendChord(modifier: number, key: number) {
  if (!isWin) return;
  keybd_event(modifier, 0, 0, 0);
  keybd_event(key, 0, 0, 0);
  keybd_event(key, 0, KEYUP, 0);
  keybd_event(modifier, 0, KEYUP, 0);
}

// ---------- typing (SendInput) ----------
// Typing with KEYEVENTF_UNICODE sends characters directly: no clipboard, and the keyboard
// layout does not matter. One SendInput call is atomic: the user's own keys cannot interleave.
const INPUT_SIZE = 40; // sizeof(INPUT) on x64
const INPUT_KEYBOARD = 1;
const KEYEVENTF_UNICODE = 0x0004;
const VK_BACK = 0x08;
const VK_RETURN = 0x0d;
/** Marks our own synthetic input (dwExtraInfo). */
const VF_SIGNATURE = 0x56464c57n;

type KeyEvent = { vk: number; scan: number; flags: number };

function sendKeyEvents(events: KeyEvent[]) {
  if (!isWin || events.length === 0) return;
  // Batches keep each call well inside Windows' input buffer.
  for (let i = 0; i < events.length; i += 400) {
    const batch = events.slice(i, i + 400);
    const buf = Buffer.alloc(INPUT_SIZE * batch.length);
    batch.forEach((e, k) => {
      const o = k * INPUT_SIZE;
      buf.writeUInt32LE(INPUT_KEYBOARD, o);
      buf.writeUInt16LE(e.vk, o + 8);
      buf.writeUInt16LE(e.scan, o + 10);
      buf.writeUInt32LE(e.flags, o + 12);
      buf.writeUInt32LE(0, o + 16);
      buf.writeBigUInt64LE(VF_SIGNATURE, o + 24);
    });
    SendInput(batch.length, buf, INPUT_SIZE);
  }
}

const press = (vk: number): KeyEvent[] => [
  { vk, scan: 0, flags: 0 },
  { vk, scan: 0, flags: KEYUP },
];

/**
 * Deletes `backspaces` characters before the cursor, then types `text`.
 * Line breaks are typed as Shift+Enter, which makes a new line in chat apps instead of sending.
 */
export function typeText(backspaces: number, text: string) {
  const events: KeyEvent[] = [];
  for (let i = 0; i < backspaces; i++) events.push(...press(VK_BACK));
  for (const ch of text.replace(/\r\n?/g, '\n')) {
    if (ch === '\n') {
      events.push({ vk: VK.SHIFT, scan: 0, flags: 0 }, ...press(VK_RETURN), { vk: VK.SHIFT, scan: 0, flags: KEYUP });
      continue;
    }
    // Characters outside the BMP (emoji) are sent as their two UTF-16 halves.
    for (let k = 0; k < ch.length; k++) {
      const unit = ch.charCodeAt(k);
      events.push({ vk: 0, scan: unit, flags: KEYEVENTF_UNICODE }, { vk: 0, scan: unit, flags: KEYEVENTF_UNICODE | KEYUP });
    }
  }
  sendKeyEvents(events);
}

/** True while the user holds Ctrl, Alt, Shift or Win (typing then would become shortcuts). */
export function anyModifierDown(): boolean {
  return isWin && MODIFIERS.some(isDown);
}

export function foregroundHandle(): bigint {
  if (!isWin) return 0n;
  try {
    const hwnd = GetForegroundWindow();
    return hwnd ? BigInt(koffi.address(hwnd)) : 0n;
  } catch {
    return 0n;
  }
}

export interface ForegroundApp {
  exe: string; // lower-case file name, e.g. "slack.exe"
  title: string;
  className: string;
  handle: bigint;
}

function wstr(buf: Buffer, chars: number) {
  return buf.toString('utf16le', 0, Math.max(0, chars) * 2);
}

export function getForegroundApp(): ForegroundApp {
  const empty = { exe: '', title: '', className: '', handle: 0n };
  if (!isWin) return empty;
  try {
    const hwnd = GetForegroundWindow();
    if (!hwnd) return empty;
    const titleBuf = Buffer.alloc(1024);
    const titleLen = GetWindowTextW(hwnd, titleBuf, 512);
    const classBuf = Buffer.alloc(512);
    const classLen = GetClassNameW(hwnd, classBuf, 256);
    const pid = [0];
    GetWindowThreadProcessId(hwnd, pid);
    let exe = '';
    const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid[0]);
    if (hProc) {
      const nameBuf = Buffer.alloc(2048);
      const size = [1024];
      if (QueryFullProcessImageNameW(hProc, 0, nameBuf, size)) exe = path.basename(wstr(nameBuf, size[0])).toLowerCase();
      CloseHandle(hProc);
    }
    return { exe, title: wstr(titleBuf, titleLen), className: wstr(classBuf, classLen), handle: BigInt(koffi.address(hwnd)) };
  } catch {
    return empty;
  }
}

/** True when nothing that accepts text is focused (desktop, taskbar). */
export function isDesktopOrShell(app: ForegroundApp): boolean {
  return !app.handle || ['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd'].includes(app.className);
}

/** Health check for the typing path: sends the unassigned mask key through SendInput (no visible effect). */
export function sendInputWorks(): boolean {
  if (!isWin) return false;
  const buf = Buffer.alloc(INPUT_SIZE * 2);
  [0, KEYUP].forEach((flags, k) => {
    buf.writeUInt32LE(INPUT_KEYBOARD, k * INPUT_SIZE);
    buf.writeUInt16LE(VK.MASK, k * INPUT_SIZE + 8);
    buf.writeUInt32LE(flags, k * INPUT_SIZE + 12);
  });
  return SendInput(2, buf, INPUT_SIZE) === 2;
}
