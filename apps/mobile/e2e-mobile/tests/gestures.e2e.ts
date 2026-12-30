/**
 * Gestures and the note list. The touches go through the system, so that they compete with
 * its own gestures like those of a finger. Resets the settings of the app.
 */
import { expect } from 'expect';
import {
  byTestId, centerOf, clickText, editorText, isKeyboardShown, isSidebarOpen, openNote, openVaultFolder,
  paletteAction, resetApp, setSidebar, sh, swipe, toNative, toWebView, touch, waitFor,
  waitForVault, writeFile,
} from '../support/device';

const NAME = 'NotesE2EGestures';
const VAULT = `/sdcard/${NAME}`;

/** Works regardless of the sidebar state. */
const countNoteRows = (): Promise<number> =>
  driver.execute(() => document.querySelectorAll('[data-testid="note-row"]').length);

const graphPicture = (): Promise<string> =>
  driver.execute(() => [...document.querySelectorAll('canvas')].map((c) => c.toDataURL()).join());

describe('M6.3 — Mobile gestures', function () {
  this.timeout(120_000);

  before(async () => {
    sh(`rm -rf ${VAULT}`);
    writeFile(`${VAULT}/Target.md`, 'Peek at me.\n');
    writeFile(`${VAULT}/Start.md`, 'See [[Target||references]] here.\n');
    await resetApp();
    await openVaultFolder(NAME);
    await clickText('button', 'Open vault');
    await waitForVault();
  });

  /** With the keyboard on the screen, "back" only hides the keyboard. */
  async function hideKeyboard(): Promise<void> {
    await driver.pause(500); // it may be on its way in
    if (!isKeyboardShown()) return;
    sh('input keyevent KEYCODE_BACK');
    await waitFor(() => !isKeyboardShown(), 'the keyboard to hide');
    await driver.pause(500);
  }

  it('starts with the sidebar closed and shows the button for it', async () => {
    expect(await byTestId('sidebar-toggle').isDisplayed()).toBe(true);
    expect(await isSidebarOpen()).toBe(false);
  });

  it('opens the drawer via the hamburger button and closes it with a note', async () => {
    await touch(await centerOf('[data-testid="sidebar-toggle"]'));
    await waitFor(isSidebarOpen, 'the sidebar to open');
    await driver.pause(400);
    await touch(await centerOf('aside [data-testid="note-row"]'));
    await waitFor(async () => !(await isSidebarOpen()), 'the sidebar to close');
    await waitFor(async () => (await editorText()) !== '', 'the note to open');
  });

  // Android takes most of the edge for its back gesture, see MainActivity.kt.
  for (const [place, share] of [['near the top', 0.25], ['in the middle', 0.5], ['near the bottom', 0.85]] as const) {
    it(`opens the drawer via a swipe from the left edge ${place}`, async () => {
      await setSidebar(false);
      await hideKeyboard();
      const y = (await driver.execute(() => window.innerHeight)) * share;
      await swipe({ x: 4, y }, { x: 260, y }, 250);
      await waitFor(isSidebarOpen, 'the sidebar to open', 3_000);
      await driver.pause(400);
      await swipe({ x: 300, y }, { x: 60, y }, 200);
      await waitFor(async () => !(await isSidebarOpen()), 'the sidebar to close', 3_000);
    });
  }

  it('does not open the drawer via a swipe from the right edge', async () => {
    const { width, y } = await driver.execute(() => ({ width: window.innerWidth, y: window.innerHeight / 2 }));
    await swipe({ x: width - 4, y }, { x: width - 260, y }, 250);
    await driver.pause(1000);
    expect(await isSidebarOpen()).toBe(false);
  });

  it('shows the peek panel on a long press of a link and stays on the note', async () => {
    await openNote('Start');
    await touch(await centerOf('.ProseMirror .wikilink'), 700);
    await byTestId('wikilink-peek').waitForDisplayed();
    expect(await driver.$('main h1').getText()).toBe('Start');
    await touch({ x: 200, y: (await driver.execute(() => window.innerHeight)) - 40 });
    await byTestId('wikilink-peek').waitForDisplayed({ reverse: true });
  });

  it('adds exactly one entry for a new note, also while it is edited', async () => {
    const before = await countNoteRows();
    await paletteAction('New note');
    const title = await driver.$('input[aria-label="Note title"]');
    await title.waitForDisplayed();
    await driver.execute(() => (document.activeElement as HTMLInputElement).select());
    await driver.keys(['Regression Test Note']);
    await driver.keys(['Enter']);
    await waitFor(async () => (await countNoteRows()) === before + 1, 'one more entry');

    await driver.keys(['Hello from regression test']);
    await waitFor(
      () => sh(`cat '${VAULT}/Regression Test Note.md' 2>/dev/null || true`).includes('Hello from'),
      'the saved text',
    );
    // The watcher or a late event must not add it once more.
    await driver.pause(1500);
    expect(await countNoteRows()).toBe(before + 1);
  });

  it('zooms the graph with a pinch', async () => {
    await openNote('Start');
    await paletteAction('Open graph view');
    const canvas = await driver.$('canvas');
    await canvas.waitForDisplayed();
    // Until the layout has come to rest.
    let picture = '';
    await waitFor(async () => {
      const last = picture;
      await driver.pause(700);
      picture = await graphPicture();
      return picture === last;
    }, 'the layout to finish', 20_000);

    await toNative();
    const { width, height } = await driver.getWindowSize();
    await driver.execute('mobile: pinchOpenGesture', {
      left: Math.round(width * 0.2),
      top: Math.round(height * 0.35),
      width: Math.round(width * 0.6),
      height: Math.round(height * 0.3),
      percent: 0.6,
    });
    await toWebView();
    await driver.pause(700);
    expect((await graphPicture()) === picture).toBe(false);
    expect(await canvas.isDisplayed()).toBe(true);
  });
});
