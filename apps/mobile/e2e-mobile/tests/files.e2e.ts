/**
 * What other apps and the system have a part in: the Back button, Markdown files from the
 * Files app, chosen images and links to files outside the vault. Resets the settings of the app.
 */
import { expect } from 'expect';
import {
  APP, byTestId, choosePhoto, clickText, editorText, hideKeyboard, isSidebarOpen, listFiles, openFromDownloads, openNote,
  openVaultFolder, paletteAction, readFile, resetApp, setSidebar, sh, toWebView, waitFor,
  waitForVault, writeFile,
} from '../support/device';

const NAME = 'NotesE2EFiles';
const VAULT = `/sdcard/${NAME}`;
const DOWNLOADS = '/sdcard/Download';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==',
  'base64',
);

const foreground = (): string => sh('dumpsys activity activities | grep topResumedActivity');
const back = async (): Promise<void> => {
  sh('input keyevent KEYCODE_BACK');
  await driver.pause(500);
};

describe('Back, files and other apps', function () {
  this.timeout(180_000);

  before(async () => {
    sh(`rm -rf ${VAULT} ${DOWNLOADS}/NotesE2E*`);
    writeFile(`${VAULT}/Start.md`, 'Start here.\n');
    writeFile(`${DOWNLOADS}/NotesE2E-mail.md`, '---\ntags: [mail]\n---\nFrom a mail.\n');
    writeFile(`${DOWNLOADS}/NotesE2E (1).txt`, 'plain text');
    writeFile(`${DOWNLOADS}/NotesE2E.png`, PNG);
    // The system lists only files it knows.
    for (const name of ['NotesE2E-mail.md', 'NotesE2E (1).txt', 'NotesE2E.png']) {
      sh(`content call --uri content://media --method scan_file --arg '${DOWNLOADS}/${name}'`);
    }
    await resetApp();
    await openVaultFolder(NAME);
    await clickText('button', 'Open vault');
    await waitForVault();
  });
  after(() => void sh(`rm -rf ${DOWNLOADS}/NotesE2E*`));

  it('Back closes the graph and the sidebar, then leaves the app', async () => {
    await openNote('Start');
    await paletteAction('Open graph view');
    await driver.$('canvas').waitForDisplayed();
    await setSidebar(true);
    await back();
    expect(await isSidebarOpen()).toBe(false);
    expect(await driver.$('canvas').isExisting()).toBe(true);
    await back();
    expect(await driver.$('canvas').isExisting()).toBe(false);
    // The note has the focus again.
    await hideKeyboard();
    expect(foreground()).toContain(APP);
    await back();
    await waitFor(() => !foreground().includes(APP), 'the app to leave');
    sh(`am start -n ${APP}/.MainActivity`);
    await toWebView();
    expect(await editorText()).toContain('Start here.');
  });

  it('stores a chosen image next to the note', async () => {
    await openNote('Start');
    await paletteAction('Insert image…');
    await choosePhoto();
    await waitFor(() => listFiles(VAULT).some((path) => /^Start\/.+\.png$/.test(path)), 'the image');
    await waitFor(() => readFile(`${VAULT}/Start.md`).includes('](Start/'), 'the link to the image');
  });

  it('links a file outside the vault and opens it', async () => {
    await openNote('Start');
    await paletteAction('Link file…');
    await openFromDownloads('NotesE2E (1).txt');
    await waitFor(() => readFile(`${VAULT}/Start.md`).includes('(content://'), 'the saved link');
    await driver.execute(() => {
      const link = document.querySelector('.ProseMirror a')!;
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    await waitFor(() => !foreground().includes(APP), 'another app to show the file');
    sh(`am start -n ${APP}/.MainActivity`);
    await toWebView();
  });

  it('offers to copy a Markdown file of another app, also when it is started by it', async () => {
    for (const running of [true, false]) {
      if (!running) sh(`am force-stop ${APP}`);
      sh('am start -a android.provider.action.BROWSE_DOCUMENT_ROOT -n com.google.android.documentsui/com.android.documentsui.files.FilesActivity');
      await openFromDownloads('NotesE2E-mail.md', true);
      const copy = await driver.$('//button[normalize-space(.)="Copy into vault"]');
      await copy.waitForDisplayed({ timeout: 30_000 });
      if (running) await clickText('button', 'Cancel');
      else await copy.click();
    }
    await waitFor(async () => (await editorText()).includes('From a mail.'), 'the copy');
    expect(readFile(`${VAULT}/NotesE2E-mail.md`)).toContain('mail');
    expect(await byTestId('sidebar-toggle').isDisplayed()).toBe(true);
  });
});
