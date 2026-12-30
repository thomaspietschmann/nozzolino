import { test, expect } from '@playwright/test';
import { _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { MAIN, sidebar } from './helpers.js';

/** Path of the Electron binary. */
const ELECTRON = createRequire(import.meta.url)('electron') as unknown as string;

let root: string;
let vault: string;
let userData: string;
let app: ElectronApplication;
let page: Page;

const env = () => {
  const inherited = { ...process.env } as Record<string, string>;
  delete inherited['E2E_VAULT_PATH'];
  return { ...inherited, E2E_USER_DATA: userData };
};

async function put(path: string, content: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

async function start(...args: string[]) {
  app = await electron.launch({ args: [MAIN, ...args], env: env() });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
}

/** "Open with" while the app runs: a second process that hands over its argument and exits. */
async function openWithRunningApp(file: string) {
  // Playwright adds this for the apps it starts: CI cannot use the SUID sandbox.
  const sandbox = process.platform === 'linux' ? ['--no-sandbox'] : [];
  const child = spawn(ELECTRON, [...sandbox, MAIN, file], { env: env(), stdio: 'ignore' });
  const code = await new Promise<number | null>((done, fail) => {
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error('the second instance did not exit'));
    }, 15_000);
    child.on('exit', (exitCode) => {
      clearTimeout(timer);
      done(exitCode);
    });
  });
  expect(code).toBe(0);
}

const editor = () => page.locator('.ProseMirror');
const dialog = () => page.getByRole('dialog', { name: 'Open file' });
const recentVaults = async () =>
  (
    JSON.parse(await readFile(join(userData, 'settings.json'), 'utf-8')) as {
      recentVaults: { path: string }[];
    }
  ).recentVaults.map((v) => v.path);

test.beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'notes-e2e-open-'));
  vault = join(root, 'vault');
  userData = join(root, 'userdata');
  await put(join(vault, 'First.md'), 'First body\n');
  await put(join(vault, 'sub', 'Deep.md'), 'Deep body\n');
  await put(
    join(userData, 'settings.json'),
    JSON.stringify({ recentVaults: [{ path: vault, name: 'vault', lastOpened: '2025-01-01' }] }),
  );
});

test.afterEach(async () => {
  await app?.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

test('a file passed at start opens in its known vault', async () => {
  await start(join(vault, 'sub', 'Deep.md'));
  await expect(editor()).toContainText('Deep body', { timeout: 10_000 });
  await page.getByTestId('sidebar-toggle').click();
  await expect(sidebar(page).getByText('First')).toBeVisible();
  await expect(dialog()).toHaveCount(0);
});

test('a file opened while the app runs is shown in the running window', async () => {
  await start(join(vault, 'First.md'));
  await expect(editor()).toContainText('First body', { timeout: 10_000 });

  // Also a note that the watcher may not have reported yet.
  await put(join(vault, 'Fresh.md'), 'Fresh body\n');
  await openWithRunningApp(join(vault, 'Fresh.md'));

  await expect(editor()).toContainText('Fresh body', { timeout: 10_000 });
  expect(app.windows()).toHaveLength(1);
});

test('a file outside every vault is only indexed after asking', async () => {
  const outside = join(root, 'elsewhere');
  await put(join(outside, 'Stray.md'), 'Stray body\n');
  await start(join(vault, 'First.md'));
  await expect(editor()).toContainText('First body', { timeout: 10_000 });

  await openWithRunningApp(join(outside, 'Stray.md'));
  await expect(dialog()).toContainText(outside);
  await dialog().getByRole('button', { name: 'Cancel' }).click();

  await expect(editor()).toContainText('First body');
  await expect(sidebar(page).getByText('Stray')).toHaveCount(0);
  expect(await recentVaults()).toEqual([vault]);

  // Text typed just before switching must reach the old vault.
  await editor().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' typed late');
  await openWithRunningApp(join(outside, 'Stray.md'));
  await dialog().getByRole('button', { name: 'Open folder' }).click();

  await expect(editor()).toContainText('Stray body', { timeout: 10_000 });
  await expect(sidebar(page).getByText('First')).toHaveCount(0);
  expect(await recentVaults()).toEqual([outside, vault]);
  expect(await readFile(join(vault, 'First.md'), 'utf-8')).toContain('typed late');
  await expect(readFile(join(outside, 'First.md'), 'utf-8')).rejects.toThrow();
});

test('does not sync the folder of a file with the server of another vault', async () => {
  const outside = join(root, 'elsewhere');
  await put(join(outside, 'Stray.md'), 'Stray body\n');
  await put(
    join(userData, 'settings.json'),
    JSON.stringify({
      recentVaults: [{ path: vault, name: 'vault', lastOpened: '2025-01-01' }],
      // As written by versions with one setting for all vaults.
      sync: { syncMode: 'server', serverUrl: 'http://127.0.0.1:1', syncToken: 't' },
    }),
  );
  await start(join(outside, 'Stray.md'));
  await expect(page.getByTestId('sync-dot')).toHaveAttribute('data-state', 'error', { timeout: 10_000 });
  await dialog().getByRole('button', { name: 'Open folder' }).click();
  await expect(editor()).toContainText('Stray body', { timeout: 10_000 });
  await expect(page.getByTestId('sync-dot')).toHaveAttribute('data-state', 'unmanaged');

  await openWithRunningApp(join(vault, 'First.md'));
  await expect(editor()).toContainText('First body', { timeout: 10_000 });
  await expect(page.getByTestId('sync-dot')).toHaveAttribute('data-state', 'error');
});

test('asks before opening a folder when no vault is open', async () => {
  const outside = join(root, 'elsewhere');
  await put(join(outside, 'Stray.md'), 'Stray body\n');
  await put(join(userData, 'settings.json'), JSON.stringify({ recentVaults: [] }));
  await start(join(outside, 'Stray.md'));

  await expect(dialog()).toContainText(outside, { timeout: 10_000 });
  await dialog().getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('open-vault-btn')).toBeVisible();
});

test('says why a hidden file cannot be opened', async () => {
  await put(join(vault, '.hidden', 'Secret.md'), 'secret\n');
  await start(join(vault, '.hidden', 'Secret.md'));
  await expect(dialog()).toContainText('not a note', { timeout: 10_000 });
});
