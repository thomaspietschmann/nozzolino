/**
 * Main flows on the device, with real touches, the on-screen keyboard and the system pickers.
 * Resets the settings of the app and uses its own vault folder.
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { expect } from 'expect';
import {
  byTestId, centerOf, clearLog, clickText, cspErrors, editorText, isKeyboardShown, killApp, listFiles, openNote,
  openVaultFolder, paletteAction, pullDown, readFile, resetApp, saveInDownloads, setSidebar, sh,
  startApp, touch, touchEditorEnd, typeOnKeyboard, waitFor, waitForVault, writeFile,
} from '../support/device';

const NAME = 'NotesE2E';
const VAULT = `/sdcard/${NAME}`;
const ZIP = '/sdcard/Download/vault.zip';
/** 2 × 3 pixels */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
  'base64',
);

describe('Acceptance', function () {
  this.timeout(180_000);

  before(async () => {
    sh(`rm -rf ${VAULT} ${ZIP}`);
    writeFile(`${VAULT}/Target.md`, 'The quick brown fox.\n');
    writeFile(`${VAULT}/Links.md`, 'See [[Target]] for more.\n');
    writeFile(`${VAULT}/Picture.md`, '![shot](files/shot.png)\n');
    writeFile(`${VAULT}/files/shot.png`, PNG);
    clearLog();
    await resetApp();
  });

  it('asks before it indexes a folder with notes', async () => {
    await openVaultFolder(NAME);
    await byTestId('index-question').waitForDisplayed();
    expect(await byTestId('index-question').getText()).toContain('3 Markdown files');
    await clickText('button', 'Open vault');
    await waitForVault();
  });

  it('reopens the last vault', async () => {
    await killApp();
    await startApp();
    await waitForVault();
    await openNote('Target');
    expect(await editorText()).toContain('The quick brown fox.');
  });

  it('searches the text while a note is open', async () => {
    await openNote('Links');
    await byTestId('palette-toggle').click();
    await byTestId('palette-input').waitForDisplayed();
    await waitFor(
      () => driver.execute(() => document.activeElement?.getAttribute('data-testid') === 'palette-input'),
      'the search field to have the focus',
    );
    await typeOnKeyboard('brown fox');
    const result = await driver.$('//button[contains(normalize-space(.), "The quick brown fox")]');
    await result.waitForDisplayed();
    await result.click();
    await waitFor(async () => (await editorText()).includes('quick brown fox'), 'the found note');
  });

  it('shows images next to the note', async () => {
    await openNote('Picture');
    await waitFor(
      () => driver.execute(() => document.querySelector<HTMLImageElement>('.ProseMirror img')?.naturalHeight === 3),
      'the image to be decoded',
    );
  });

  it('peeks at a link on a long press without leaving the note', async () => {
    await openNote('Links');
    await touch(await centerOf('.ProseMirror .wikilink'), 900);
    await byTestId('wikilink-peek').waitForDisplayed();
    expect(await byTestId('wikilink-peek').getText()).toContain('The quick brown fox.');
    expect(await driver.$('main h1').getText()).toBe('Links');
    await driver.pause(700);
    expect(await byTestId('wikilink-peek').isDisplayed()).toBe(true);

    const { height } = await driver.execute(() => ({ height: window.innerHeight }));
    await touch({ x: 150, y: height - 60 });
    await byTestId('wikilink-peek').waitForDisplayed({ reverse: true });
  });

  it('creates a note with a typed link on the on-screen keyboard', async () => {
    await paletteAction('New note');
    const title = await driver.$('input[aria-label="Note title"]');
    await title.waitForDisplayed();
    // The app does not keep "Untitled" selected if another note was open before.
    await driver.execute(() => (document.activeElement as HTMLInputElement).select());
    await waitFor(isKeyboardShown, 'the on-screen keyboard');
    await typeOnKeyboard('zebra');
    await driver.keys(['Enter']);
    await waitFor(() => driver.execute(() => /zebra/i.test(document.querySelector('main h1')?.textContent ?? '')), 'title');
    await touchEditorEnd();
    await typeOnKeyboard('see [[target||client of]]');

    await waitFor(
      () => driver.execute(() => document.querySelector('.ProseMirror .wikilink')?.getAttribute('data-title') === 'Target'),
      'the text to become a link',
    );
    // The keyboard capitalises the first letter of the title.
    const file = () => listFiles(VAULT).find((path) => /^zebra\.md$/i.test(path));
    await waitFor(() => file() !== undefined && readFile(`${VAULT}/${file()}`).includes('[[Target||client of]]'), 'the saved link');
  });

  it('uses exact file names', () => {
    const names = listFiles(VAULT).map((name) => name.toLowerCase());
    expect(names.sort()).toEqual([
      'files/shot.png', 'links.md', 'picture.md', 'target.md', 'zebra.md',
    ]);
  });

  it('creates a folder and moves a note there', async () => {
    await paletteAction('New folder…');
    await driver.$('input[placeholder="Folder name…"]').setValue('Projects');
    await clickText('button', 'Create');
    await waitFor(() => sh(`ls ${VAULT}`).includes('Projects'), 'the folder on disk');

    await openNote('Picture');
    await paletteAction('Move note to folder…');
    await clickText('button', 'Projects');
    await waitFor(() => listFiles(VAULT).includes('Projects/Picture.md'), 'the moved note');
    expect(listFiles(VAULT)).not.toContain('Picture.md');
    // The image is still found from the new place.
    await waitFor(
      () => driver.execute(() => document.querySelector<HTMLImageElement>('.ProseMirror img')?.naturalHeight === 3),
      'the image of the moved note',
    );
  });

  it('exports the vault through the system picker', async () => {
    await paletteAction('Export vault to ZIP…');
    await saveInDownloads();
    await waitFor(() => sh(`ls ${ZIP} 2>/dev/null || true`) !== '', 'the archive', 20_000);
    await waitFor(() => sh(`unzip -l ${ZIP} 2>&1 || true`).includes('files'), 'a complete archive');

    const dir = mkdtempSync(join(tmpdir(), 'notes-e2e-'));
    try {
      const zip = join(dir, 'vault.zip');
      writeFileSync(zip, Buffer.from(sh(`base64 ${ZIP}`), 'base64'));
      const names = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n');
      expect(names.filter((name) => name && !name.endsWith('/')).sort()).toEqual(listFiles(VAULT));
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('finds files of other apps on pull-down, with a neutral sync dot', async () => {
    expect(await byTestId('sync-dot').getAttribute('data-state')).toBe('unmanaged');
    await openNote('Links');
    writeFile(`${VAULT}/Delivered.md`, 'From another device.\n');
    await pullDown();
    await setSidebar(true);
    // The regular look at the folder takes up to 30 s.
    await driver.$('//aside//*[contains(text(), "Delivered")]').waitForDisplayed({ timeout: 6_000 });
    await setSidebar(false);
  });

  it('causes no content security policy errors', () => {
    expect(cspErrors()).toEqual([]);
  });
});
