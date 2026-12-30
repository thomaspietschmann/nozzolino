/** Access to the device next to the Appium session: files on disk, app process, real touches. */
import { execFileSync } from 'child_process';

export const APP = 'app.notes.mobile';
const WEBVIEW = `WEBVIEW_${APP}`;

/** Runs a command on the device and returns its output. */
export function sh(command: string): string {
  const { deviceUDID } = driver.capabilities as { deviceUDID?: string };
  const target = deviceUDID ? ['-s', deviceUDID] : [];
  return execFileSync('adb', [...target, 'shell', command], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  }).trim();
}

/** Quotes a string for the device shell. */
export const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

export function writeFile(path: string, content: string | Buffer): void {
  const base64 = Buffer.from(content).toString('base64');
  sh(`mkdir -p ${q(path.slice(0, path.lastIndexOf('/')))} && echo ${base64} | base64 -d > ${q(path)}`);
}

export const readFile = (path: string): string => sh(`cat ${q(path)}`);

/** All files below a folder, relative to it. */
export function listFiles(dir: string): string[] {
  return sh(`cd ${q(dir)} && find . -type f`)
    .split('\n')
    .filter(Boolean)
    .map((path) => path.replace(/^\.\//, ''))
    .sort();
}

/** One of the canvases that Cytoscape stacks. */
export const GRAPH = 'canvas[data-id="layer2-node"]';

// ── App and contexts ────────────────────────────────────────────────────────

export async function toWebView(): Promise<void> {
  await driver.waitUntil(
    async () => {
      // The context is gone for a moment after a restart and while a picker covers the app.
      try {
        await driver.switchContext(WEBVIEW);
        return await driver.execute(() => document.readyState === 'complete');
      } catch {
        return false;
      }
    },
    { timeout: 30_000, timeoutMsg: 'WebView never appeared' },
  );
}

export const toNative = (): Promise<unknown> => driver.switchContext('NATIVE_APP');

export async function startApp(): Promise<void> {
  await toNative();
  sh(`am start -n ${APP}/.MainActivity`);
  await toWebView();
}

export async function killApp(): Promise<void> {
  await toNative();
  sh(`am force-stop ${APP}`);
}

/** Resets the settings of the app (not the notes) and opens it. */
export async function resetApp(): Promise<void> {
  await toNative();
  sh(`pm clear ${APP}`);
  await startApp();
}

// ── Elements ────────────────────────────────────────────────────────────────

export const byTestId = (id: string) => driver.$(`[data-testid="${id}"]`);

export const waitFor = (condition: () => boolean | Promise<boolean>, what: string, timeout = 10_000) =>
  driver.waitUntil(async () => condition(), { timeout, interval: 250, timeoutMsg: `Timed out: ${what}` });

/** Clicks the element of this kind with exactly this text. */
export async function clickText(tag: string, text: string): Promise<void> {
  const el = await driver.$(`//${tag}[normalize-space(.)="${text}"]`);
  await el.waitForDisplayed();
  await el.click();
}

/** Text of the open note as the editor shows it. */
export const editorText = (): Promise<string> =>
  driver.execute(() => (document.querySelector('.ProseMirror') as HTMLElement | null)?.innerText ?? '');

/** Whether the first image of the note, 3 pixels high, is shown. ProseMirror adds empty ones as separators. */
export const isImageShown = (): Promise<boolean> =>
  driver.execute(
    () =>
      document.querySelector<HTMLImageElement>('.ProseMirror img:not(.ProseMirror-separator)')?.naturalHeight === 3,
  );

export async function openNote(title: string): Promise<void> {
  await byTestId('palette-toggle').click();
  await byTestId('palette-input').waitForDisplayed();
  await byTestId('palette-input').setValue(title);
  await runInPalette(title);
  await waitFor(
    () => driver.execute((t: string) => document.querySelector('main h1')?.textContent === t, title),
    `note "${title}" to open`,
  );
}

/** Clicks the palette entry with exactly this label. */
export async function runInPalette(label: string): Promise<void> {
  await driver.pause(500); // debounced search
  const entry = await driver.$(`//button[not(@data-testid)][.//span[normalize-space(.)="${label}"]]`);
  await entry.waitForDisplayed();
  await entry.click();
}

export async function paletteAction(label: string): Promise<void> {
  await byTestId('palette-toggle').click();
  await byTestId('palette-input').waitForDisplayed();
  await runInPalette(label);
}

export const isSidebarOpen = (): Promise<boolean> =>
  driver.execute(() => document.querySelector('aside[data-open="true"]') !== null);

export async function setSidebar(open: boolean): Promise<void> {
  if ((await isSidebarOpen()) === open) return;
  await driver.execute((o: boolean) => {
    const selector = o ? '[data-testid="sidebar-toggle"]' : 'aside [aria-label="Close sidebar"]';
    document.querySelector<HTMLElement>(selector)?.click();
  }, open);
  await waitFor(async () => (await isSidebarOpen()) === open, `sidebar open=${open}`);
  await driver.pause(300); // slide animation
}

// ── Real touches ────────────────────────────────────────────────────────────

export interface Point {
  x: number;
  y: number;
}

/** Top edge of the page on the screen, below the status bar. */
let pageTop: number | null = null;

/** Converts page coordinates (CSS px) to screen pixels. */
async function toScreen(points: Point[]): Promise<number[]> {
  const ratio = await driver.execute(() => window.devicePixelRatio);
  if (pageTop === null) {
    const css = await driver.execute(
      () => document.querySelector('[data-testid="sync-dot"]')!.getBoundingClientRect().top,
    );
    await toNative();
    const dot = await driver.$('android=new UiSelector().descriptionStartsWith("Sync status")');
    pageTop = (await dot.getLocation('y')) - css * ratio;
    await toWebView();
  }
  const top = pageTop;
  return points.flatMap((p) => [Math.round(p.x * ratio), Math.round(p.y * ratio + top)]);
}

/** Drags a finger through the system's input, so that system gestures apply as well. */
export async function swipe(from: Point, to: Point, ms = 300): Promise<void> {
  sh(`input swipe ${(await toScreen([from, to])).join(' ')} ${ms}`);
}

/** Pulls the open note down. The keyboard must not slide in at the same time. */
export async function pullDown(): Promise<void> {
  await driver.pause(1000);
  await swipe({ x: 200, y: 200 }, { x: 200, y: 500 }, 500);
}

export async function touch(at: Point, ms = 50): Promise<void> {
  await swipe(at, at, ms);
}

export async function centerOf(selector: string): Promise<Point> {
  const point = await driver.execute((s: string) => {
    const rect = document.querySelector(s)?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  }, selector);
  if (!point) throw new Error(`No element ${selector}`);
  return point;
}

// ── Soft keyboard ───────────────────────────────────────────────────────────

/** Taps the keys of the on-screen keyboard (Gboard, English), page by page. */
export async function typeOnKeyboard(text: string): Promise<void> {
  await toNative();
  await driver.updateSettings({ enableMultiWindows: true });
  try {
    let keys = await visibleKeys();
    for (const char of text) {
      const name = char === ' ' ? 'Space' : char;
      const find = () => keys.get(name) ?? keys.get(name.toUpperCase());
      for (const page of ['Letter keyboard', 'Symbol keyboard', 'More symbols']) {
        if (find()) break;
        const change = keys.get(page);
        if (!change) continue;
        sh(`input tap ${change}`);
        await driver.pause(400);
        keys = await visibleKeys();
      }
      const key = find();
      if (!key) throw new Error(`No key for "${char}", there are: ${[...keys.keys()].join(' ')}`);
      sh(`input tap ${key}`);
      // Some keys switch back to the letters.
      if (name === 'Space') keys = await visibleKeys();
    }
  } finally {
    await driver.updateSettings({ enableMultiWindows: false });
    await toWebView();
  }
}

async function visibleKeys(): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  for (const [node] of (await driver.getPageSource()).matchAll(/<[^>]*inputmethod[^>]*>/g)) {
    const name = /content-desc="([^"]*)"/.exec(node)?.[1];
    const [, x1, y1, x2, y2] = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.map(Number) ?? [];
    if (!name || y2 === undefined) continue;
    keys.set(name, `${Math.round((x1! + x2!) / 2)} ${Math.round((y1! + y2) / 2)}`);
  }
  if (keys.size === 0) throw new Error('The on-screen keyboard is not visible');
  return keys;
}

export const isKeyboardShown = (): boolean => sh('dumpsys input_method').includes('mInputShown=true');

/** With the keyboard on the screen, "back" only hides the keyboard. */
export async function hideKeyboard(): Promise<void> {
  await driver.pause(500); // it may be on its way in
  if (!isKeyboardShown()) return;
  sh('input keyevent KEYCODE_BACK');
  await waitFor(() => !isKeyboardShown(), 'the keyboard to hide');
  await driver.pause(500);
}

/** Puts the cursor at the end of the open note by touching its last line. */
export async function touchEditorEnd(): Promise<void> {
  const point = await driver.execute(() => {
    const rect = document.querySelector('.ProseMirror')!.lastElementChild!.getBoundingClientRect();
    return { x: rect.right - 8, y: rect.bottom - 8 };
  });
  await touch(point);
  await waitFor(isKeyboardShown, 'the on-screen keyboard');
}

// ── System pickers ──────────────────────────────────────────────────────────

const native = (selector: string) => driver.$(`android=new UiSelector().${selector}`);

async function goToRoot(title: string): Promise<void> {
  await toNative();
  const roots = await native('description("Show roots")');
  await roots.waitForDisplayed({ timeout: 20_000 });
  await roots.click();
  const root = await native(`resourceId("android:id/title").text("${title}")`);
  await root.waitForDisplayed();
  await root.click();
  await driver.pause(1000);
}

/** Opens a folder of the internal storage as vault, starting on the open screen. */
export async function openVaultFolder(name: string): Promise<void> {
  await byTestId('open-vault-btn').click();
  await toNative();
  // The picker starts in the folder that was used last.
  const useFolder = await native('resourceId("android:id/button1")');
  await useFolder.waitForDisplayed({ timeout: 20_000 });
  const storage = await native(`resourceIdMatches(".*breadcrumb_text").text("${sh('getprop ro.product.model')}")`);
  if (await storage.isExisting()) {
    await storage.click();
    await driver.pause(1000);
  }
  // The list is long on a used device.
  const folder = await driver.$(
    'android=new UiScrollable(new UiSelector().scrollable(true).resourceIdMatches(".*dir_list"))' +
      `.scrollIntoView(new UiSelector().resourceId("android:id/title").text("${name}"))`,
  );
  await folder.click();
  await driver.pause(1000);
  await useFolder.click();
  const allow = await native('packageNameMatches(".*documentsui").textMatches("(?i)allow")');
  await allow.waitForDisplayed();
  await allow.click();
  await toWebView();
}

/** Saves the document of an open "create document" picker in Downloads. */
export async function saveInDownloads(): Promise<void> {
  await goToRoot('Downloads');
  await (await native('resourceId("android:id/button1")')).click();
  await toWebView();
}

/** Chooses the newest picture in the photo picker of the system. */
export async function choosePhoto(): Promise<void> {
  await toNative();
  const photos = () => driver.$$('android=new UiSelector().descriptionStartsWith("Photo taken")');
  await waitFor(async () => (await photos().length) > 0, 'the pictures', 20_000);
  await photos()[0]!.click();
  const done = await native('textMatches("(?i)(add|done).*")');
  if (await done.isExisting()) await done.click();
  await toWebView();
}

/** Taps a file in Downloads, in an open picker or the Files app (then "Open with" follows). */
export async function openFromDownloads(name: string, filesApp = false): Promise<void> {
  await goToRoot('Downloads');
  const file = await native(`resourceId("android:id/title").text("${name}")`);
  await file.waitForDisplayed();
  await file.click();
  if (filesApp) {
    await driver.pause(2000);
    // Only if several apps can open it.
    const choice = await native('text("Nozzolino")');
    if (await choice.isExisting()) await choice.click();
    const once = await native('textMatches("(?i)just once")');
    if (await once.isExisting()) await once.click();
  }
  await toWebView();
}

export async function waitForVault(): Promise<void> {
  await byTestId('sidebar-toggle').waitForDisplayed({ timeout: 20_000 });
}

// ── Log ─────────────────────────────────────────────────────────────────────

export const clearLog = (): string => sh('logcat -c; logcat -b crash -c');

/** Violations of the content security policy since the last {@link clearLog}. */
export const cspErrors = (): string[] =>
  sh('logcat -d')
    .split('\n')
    .filter((line) => /content security policy/i.test(line));
