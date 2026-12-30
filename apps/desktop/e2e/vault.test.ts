/**
 * User stories A1–A5, B2: start-up, onboarding, sidebar, folders and new notes.
 */
import { test, expect } from '@playwright/test';
import { _electron as electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { launch, cleanup, MAIN } from './helpers.js';
import type { TestCtx } from './helpers.js';

const note = (id: string, body: string) => `---\nid: ${id}\ntags: []\n---\n${body}`;

test.describe('Opening vaults like a user', () => {
  let base: string;
  let app: ElectronApplication;
  let page: Page;

  /** Starts the app without a given vault. */
  const start = async () => {
    const env: Record<string, string | undefined> = { ...process.env, E2E_USER_DATA: join(base, 'ud') };
    delete env['E2E_VAULT_PATH'];
    app = await electron.launch({ args: [MAIN], env: env as Record<string, string> });
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
  };
  const pickFolder = async (path: string) => {
    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, path);
    await page.getByTestId('open-vault-btn').click();
  };

  test.beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'notes-e2e-vaults-'));
    for (const dir of ['ud', 'full', 'empty']) await mkdir(join(base, dir));
    await writeFile(join(base, 'full', 'Alpha.md'), note('a', 'alpha'));
    await start();
  });
  test.afterEach(async () => {
    await app.close().catch(() => undefined);
    await rm(base, { recursive: true, force: true });
  });

  test('asks once before indexing, then reopens the vault on the next start', async () => {
    await pickFolder(join(base, 'full'));
    await expect(page.getByTestId('index-question')).toHaveText('Index 1 Markdown file in this folder?');
    await expect(page.getByTestId('note-row')).toHaveCount(0);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('open-vault-btn')).toBeVisible();

    await pickFolder(join(base, 'full'));
    await page.getByRole('button', { name: 'Open vault', exact: true }).click();
    await expect(page.getByTestId('note-row')).toHaveCount(1);

    await app.close();
    await start();
    await expect(page.getByTestId('note-row')).toHaveCount(1);
    await expect(page.getByTestId('open-vault-btn')).toHaveCount(0);
  });

  test('switches to an empty vault, which shows a single hint, and back', async () => {
    await pickFolder(join(base, 'full'));
    await page.getByRole('button', { name: 'Open vault', exact: true }).click();
    await page.getByTestId('sidebar-toggle').click();
    await page.getByTitle('Switch vault').click();
    await pickFolder(join(base, 'empty'));
    await expect(page.getByTestId('empty-state')).toHaveText('Create your first note');

    await page.getByTestId('sidebar-toggle').click();
    await page.getByTitle('Switch vault').click();
    await page.getByTestId('recent-vault').filter({ hasText: basename(join(base, 'full')) }).click();
    await expect(page.getByTestId('note-row')).toHaveText('Alpha');
  });

  test('says so when the last vault is gone', async () => {
    await pickFolder(join(base, 'full'));
    await page.getByRole('button', { name: 'Open vault', exact: true }).click();
    await expect(page.getByTestId('note-row')).toHaveCount(1);
    await app.close();
    await rm(join(base, 'full'), { recursive: true });
    await start();
    await expect(page.getByTestId('vault-error')).toContainText('ENOENT');
    await expect(page.getByTestId('open-vault-btn')).toBeVisible();
  });
});

test.describe('Sidebar, new notes and folders', () => {
  let ctx: TestCtx;
  const read = (path: string) => readFile(join(ctx.vaultDir, path), 'utf-8');
  const exists = (path: string) =>
    access(join(ctx.vaultDir, path)).then(() => true, () => false);
  const aside = () => ctx.page.locator('aside[aria-label="Sidebar"]');

  test.beforeEach(async () => {
    ctx = await launch(
      {
        'Alpha.md': note('a', 'alpha [pdf](docs/x.pdf) ![](Alpha/i.png)\n'),
        'Alpha/i.png': 'png',
        'docs/x.pdf': 'pdf',
        'work/deep/Beta.md': note('b', 'beta [a](../../Alpha.md)\n'),
      },
      { keepSidebarOpen: false },
    );
    await expect(ctx.page.getByTestId('sidebar-toggle')).toBeVisible();
  });
  test.afterEach(() => cleanup(ctx));

  test('the sidebar slides in on demand and hides when a note is opened', async () => {
    const { page } = ctx;
    await expect(aside()).toBeHidden();
    expect((await page.locator('main').boundingBox())!.x).toBe(0);
    await page.keyboard.press('Control+\\');
    await expect(aside()).toBeVisible();
    await expect.poll(async () => (await aside().boundingBox())!.x).toBe(0);
    await aside().getByText('Alpha').click();
    await expect(page.locator('.ProseMirror')).toContainText('alpha');
    await expect(aside()).toBeHidden();
    // The toggle does not take the cursor out of the text.
    await page.getByTestId('sidebar-toggle').click();
    await expect(aside()).toBeVisible();
    await expect(page.locator('.ProseMirror')).toBeFocused();
  });

  test('text gets most of the width of a phone', async () => {
    const { page } = ctx;
    await page.getByTestId('sidebar-toggle').click();
    await aside().getByText('Alpha').click();
    const padding = () =>
      page.locator('.prose-editor').evaluate((e) => parseInt(getComputedStyle(e).paddingLeft));
    expect(await padding()).toBe(32);
    await page.setViewportSize({ width: 390, height: 800 });
    expect(await padding()).toBe(16);
  });

  test('a new note starts in its title and continues in the body', async () => {
    const { page } = ctx;
    await page.getByTestId('sidebar-toggle').click();
    await page.getByTitle('New note').click();
    await expect(page.getByLabel('Note title')).toBeFocused();
    await page.keyboard.type('Plan');
    await page.keyboard.press('Enter');
    await page.keyboard.type('first line');
    await expect.poll(() => exists('Plan.md').then((e) => (e ? read('Plan.md') : ''))).toContain('---\nfirst line');
    expect(await exists('Untitled.md')).toBe(false);
  });

  test('a note moves to a new folder with its attachments and links', async () => {
    const { page } = ctx;
    await page.getByTestId('sidebar-toggle').click();
    await page.getByTitle('Switch to A–Z').click();
    const left = (text: string) =>
      aside().getByText(text, { exact: true }).boundingBox().then((b) => b!.x);
    expect(await left('Beta')).toBeGreaterThan(await left('deep'));
    expect(await left('deep')).toBeGreaterThan(await left('work'));

    await page.getByRole('button', { name: '+ New folder' }).click();
    await page.getByPlaceholder('Folder name…').fill('archive');
    await page.keyboard.press('Enter');
    await expect(aside().getByText('archive')).toBeVisible();

    await aside().getByText('Alpha').click();
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' typed');
    await page.getByTestId('sidebar-toggle').click();
    await aside().getByText('Alpha').click({ button: 'right' });
    await page.getByText('Move to folder…').click();
    await page.getByTestId('move-target').filter({ hasText: 'archive' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    const moved = await read('archive/Alpha.md');
    expect(moved).toContain('[pdf](../docs/x.pdf) ![](Alpha/i.png) typed');
    expect(await read('archive/Alpha/i.png')).toBe('png');
    expect(await read('work/deep/Beta.md')).toContain('[a](../../archive/Alpha.md)');
    expect(await exists('Alpha.md')).toBe(false);
    expect(await exists('Alpha')).toBe(false);

    // The open note goes on at its new place.
    await page.locator('.ProseMirror p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' more');
    await expect.poll(() => read('archive/Alpha.md')).toContain(' typed more');
    await page.waitForTimeout(2_500); // longer than the rename window of the watcher
    await expect(page.locator('.ProseMirror')).toContainText('typed more');
    expect(await exists('Alpha.md')).toBe(false);
  });

  test('a folder takes new notes', async () => {
    const { page } = ctx;
    await page.getByTestId('sidebar-toggle').click();
    await page.getByTitle('Switch to A–Z').click();
    await aside().getByText('deep').click({ button: 'right' });
    await page.getByText('New note here').click();
    await expect(page.getByLabel('Note title')).toBeFocused();
    expect(await exists('work/deep/Untitled.md')).toBe(true);
  });

  test('an emoji ends up in the frontmatter', async () => {
    const { page } = ctx;
    await page.getByTestId('sidebar-toggle').click();
    await aside().getByText('Alpha').click();
    await page.getByRole('button', { name: 'Add emoji' }).click();
    await page.getByRole('button', { name: '🚀' }).click();
    await expect.poll(() => read('Alpha.md')).toContain('emoji: 🚀');
    await page.getByTitle('Change emoji').click();
    await page.getByRole('button', { name: 'Remove emoji' }).click();
    await expect.poll(() => read('Alpha.md')).not.toContain('emoji');
  });
});
