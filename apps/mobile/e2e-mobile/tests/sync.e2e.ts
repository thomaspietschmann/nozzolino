/**
 * Sync with the bundled server, in the foreground and in the background. Runs only with
 *   E2E_SYNC_URL    https address of the server as seen from the device
 *   E2E_SYNC_TOKEN  its token
 *   E2E_SYNC_VAULT  its data folder on this computer; the tests delete the contents
 * See README.md for a server in Docker. Resets the settings of the app.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { expect } from 'expect';
import {
  APP, byTestId, clearLog, clickText, cspErrors, editorText, listFiles, openNote,
  openVaultFolder, pullDown, readFile, resetApp, setSidebar, sh, startApp, toNative, toWebView,
  touchEditorEnd, typeOnKeyboard, waitFor, waitForVault, writeFile,
} from '../support/device';

const NAME = 'NotesE2ESync';
const VAULT = `/sdcard/${NAME}`;
const { E2E_SYNC_URL: URL, E2E_SYNC_TOKEN: TOKEN, E2E_SYNC_VAULT: SERVER = '' } = process.env;
const NOTES = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];

const onServer = (name: string): string | null =>
  existsSync(join(SERVER, name)) ? readFileSync(join(SERVER, name), 'utf8') : null;
const serverFiles = (): string[] => readdirSync(SERVER).filter((name) => name.endsWith('.md')).sort();

const dot = (): Promise<string | null> => byTestId('sync-dot').getAttribute('data-state');
const waitForDot = (state: string, timeout = 20_000) =>
  waitFor(async () => (await dot()) === state, `sync dot "${state}"`, timeout);

/** Leaves the app like the Home button does. */
async function goHome(): Promise<void> {
  await toNative();
  sh('input keyevent KEYCODE_HOME');
}

const passes = (): number => sh('logcat -d -s NativeSync:D').split('pass finished').length - 1;

/** Runs the pending background work now instead of in a few minutes. */
async function runBackgroundWork(): Promise<void> {
  const before = passes();
  await waitFor(() => {
    const jobs = sh(`dumpsys jobscheduler ${APP}`).matchAll(/JOB [^\s]*u0a\d+\/(\d+)/g);
    for (const id of new Set([...jobs].map((match) => match[1]))) {
      sh(`cmd jobscheduler run -f -n androidx.work.systemjobscheduler ${APP} ${id} 2>&1 || true`);
    }
    return passes() > before;
  }, 'a background pass', 30_000);
}

const notifications = (): string => sh('dumpsys notification --noredact');

describe('Sync with the server', function () {
  this.timeout(180_000);

  before(async function () {
    if (!URL || !TOKEN || !SERVER) return this.skip();
    mkdirSync(SERVER, { recursive: true });
    for (const name of readdirSync(SERVER)) rmSync(join(SERVER, name), { recursive: true });
    sh(`rm -rf ${VAULT}`);
    // Without the titles: the search selects a hit in the text, and then pulling does nothing.
    NOTES.forEach((name, i) => writeFile(`${VAULT}/${name}.md`, `Text number ${i}.\n`));
    clearLog();
    await resetApp();
    await openVaultFolder(NAME);
    await clickText('button', 'Open vault');
    await waitForVault();
  });

  after(() => void sh('cmd connectivity airplane-mode disable'));

  it('uploads the vault after the server was set up', async () => {
    await setSidebar(true);
    // Not a touch: on phones the button to close the sidebar covers this one.
    await driver.execute(() => document.querySelector<HTMLElement>('aside button[title="Settings"]')?.click());
    await byTestId('sync-mode-server').click();
    await byTestId('sync-server-url').setValue(URL!);
    await byTestId('sync-server-token').setValue(TOKEN!);
    await byTestId('sync-test-connection').click();
    await waitFor(async () => /^Connected/.test(await byTestId('sync-test-result').getText()), 'the connection test');
    await byTestId('sync-save').click();

    await toNative();
    const allow = await driver.$('android=new UiSelector().resourceIdMatches(".*permission_allow_button")');
    await allow.waitForDisplayed();
    await allow.click();
    await toWebView();
    await setSidebar(false);

    await waitForDot('synced');
    expect(serverFiles()).toEqual(NOTES.map((name) => `${name}.md`).sort());
  });

  it('fetches changes on pull-down', async () => {
    await openNote('One');
    writeFileSync(join(SERVER, 'Remote.md'), 'Written elsewhere.\n');
    writeFileSync(join(SERVER, 'One.md'), 'Changed elsewhere.\n');
    await pullDown();
    // The regular pass comes once a minute.
    await waitFor(() => listFiles(VAULT).includes('Remote.md'), 'the new note', 8_000);
    await waitFor(async () => (await editorText()).includes('Changed elsewhere.'), 'the open note');
    await waitForDot('synced');
  });

  it('uploads an edit soon', async () => {
    await touchEditorEnd();
    await typeOnKeyboard(' quick');
    await waitFor(() => /quick/i.test(onServer('One.md') ?? ''), 'the edit on the server', 15_000);
  });

  it('shows a missing network and catches up afterwards', async () => {
    sh('cmd connectivity airplane-mode enable');
    await waitForDot('offline');
    await touchEditorEnd();
    await typeOnKeyboard(' offline');
    await waitFor(() => /offline/i.test(readFile(`${VAULT}/One.md`)), 'the edit on disk');
    expect(onServer('One.md')).not.toMatch(/offline/i);
    sh('cmd connectivity airplane-mode disable');
    await waitFor(() => /offline/i.test(onServer('One.md') ?? ''), 'the edit on the server', 60_000);
    await waitForDot('synced');
  });

  it('keeps and uploads text that was typed right before Home', async () => {
    await touchEditorEnd();
    const before = passes();
    await toNative();
    // At once, long before the autosave.
    sh('input text zuletzt && input keyevent KEYCODE_HOME');
    await waitFor(() => readFile(`${VAULT}/One.md`).includes('zuletzt'), 'the edit on disk');
    await waitFor(() => (onServer('One.md') ?? '').includes('zuletzt'), 'the edit on the server', 20_000);
    await waitFor(() => passes() > before, 'a native pass');
    expect(listFiles(VAULT).filter((name) => name.includes('sync-conflict'))).toEqual([]);
  });

  it('fetches changes in the background', async () => {
    writeFileSync(join(SERVER, 'Background.md'), 'Arrived in the background.\n');
    await runBackgroundWork();
    await waitFor(() => listFiles(VAULT).includes('Background.md'), 'the new note');
  });

  it('holds a mass deletion back until the user decides', async () => {
    const local = listFiles(VAULT);
    for (const name of serverFiles()) if (name !== 'One.md') rmSync(join(SERVER, name));
    await runBackgroundWork();
    expect(listFiles(VAULT)).toEqual(local);
    expect(notifications()).toContain('Sync paused');

    await startApp();
    await waitForDot('error');
    // The question comes up by itself.
    await byTestId('held-restore').waitForDisplayed();
    await byTestId('held-restore').click();
    await waitForDot('synced');
    expect(serverFiles()).toEqual(local);
    expect(listFiles(VAULT)).toEqual(local);
  });

  it('causes neither crashes nor content security policy errors', async () => {
    await goHome();
    expect(cspErrors()).toEqual([]);
    expect(sh('logcat -d -b crash')).not.toContain(APP);
  });
});
