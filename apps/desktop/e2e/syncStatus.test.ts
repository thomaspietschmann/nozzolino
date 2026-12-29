/** Sync status dot, sync after a save, non-blocking merge view and the phone layout. */
import { test, expect } from '@playwright/test';
import type { Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, cleanup, sidebar } from './helpers.js';
import type { TestCtx } from './helpers.js';

const note = (id: string, body: string) => `---\nid: ${id}\ntags: []\n---\n${body}\n`;
const VAULT = {
  'Alpha.md': note('n-alpha', '# Alpha\n\nMine.'),
  'Beta.md': note('n-beta', '# Beta\n\nAnother note.'),
};
const etag = (content: Buffer) =>
  createHash('sha256').update(content).digest('hex').slice(0, 16);

/** In-memory sync server that accepts every upload. */
class StubServer {
  readonly files = new Map<string, Buffer>();
  status = 200;
  url = '';
  private http: Server | null = null;

  async start(): Promise<void> {
    this.http = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const path = decodeURIComponent(req.url ?? '').replace(/^\/api\/files\/?/, '');
        res.statusCode = this.status;
        if (this.status !== 200) return res.end();
        if (req.method === 'PUT') this.files.set(path, Buffer.concat(chunks));
        const file = this.files.get(path);
        if (path && req.method === 'GET') return res.end(file);
        const list = [...this.files].map(([p, c]) => ({ path: p, etag: etag(c), mtime: 0 }));
        return res.end(JSON.stringify(file ? { etag: etag(file) } : list));
      });
    });
    await new Promise<void>((resolve) => this.http!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.http.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    this.http?.closeAllConnections();
    await new Promise((resolve) => this.http?.close(resolve));
  }
}

let ctx: TestCtx;
const dot = () => ctx.page.getByTestId('sync-dot');
const editor = () => ctx.page.locator('.ProseMirror');
const openNote = async (title: string) => {
  await sidebar(ctx.page).first().getByText(title).click();
  await expect(editor()).toContainText(title);
};

test.beforeEach(async () => {
  ctx = await launch(VAULT);
});
test.afterEach(() => cleanup(ctx));

test('the dot claims nothing with Syncthing and explains itself on click', async () => {
  await expect(dot()).toHaveAttribute('data-state', 'unmanaged');
  await dot().click();
  await expect(ctx.page.getByTestId('sync-detail')).toContainText('outside of this app');
  await ctx.page.keyboard.press('Escape');
  await expect(ctx.page.getByTestId('sync-panel')).toBeHidden();
});

test('a save reaches the server within seconds, an error is shown with its reason', async () => {
  const { page } = ctx;
  const server = new StubServer();
  await server.start();
  try {
    await page.evaluate(
      (serverUrl) =>
        (
          window as unknown as {
            electronAPI: { invoke: (channel: string, ...args: unknown[]) => Promise<unknown> };
          }
        ).electronAPI.invoke('sync:setConfig', { syncMode: 'server', serverUrl, syncToken: 't' }),
      server.url,
    );
    await page.reload();
    await expect(dot()).toHaveAttribute('data-state', 'synced', { timeout: 10_000 });
    expect([...server.files.keys()].sort()).toEqual(['Alpha.md', 'Beta.md']);

    await openNote('Alpha');
    await editor().click();
    await page.keyboard.type('typed ');
    await expect(dot()).toHaveAttribute('data-state', 'syncing');
    await expect
      .poll(() => server.files.get('Alpha.md')?.toString(), { timeout: 8_000 })
      .toContain('typed');
    await expect(dot()).toHaveAttribute('data-state', 'synced');

    server.status = 401;
    await dot().click();
    await expect(page.getByTestId('last-synced')).toContainText('Last synced:');
    await page.getByTestId('sync-now').click();
    await expect(dot()).toHaveAttribute('data-state', 'error');
    await expect(page.getByTestId('sync-detail')).toContainText('rejected the token');
    server.status = 200;
    await page.getByTestId('sync-now').click();
    await expect(dot()).toHaveAttribute('data-state', 'synced');
  } finally {
    await server.stop();
  }
});

test('while merging, other notes stay reachable and nothing gets lost', async () => {
  const { page, vaultDir } = ctx;
  await openNote('Alpha');
  const copy = 'Alpha.sync-conflict-20260101-120000-ABCDEFG.md';
  await writeFile(join(vaultDir, copy), note('n-alpha', '# Alpha\n\nTheirs.'));
  await page.getByRole('button', { name: 'Review versions' }).click();
  await expect(dot()).toHaveAttribute('data-state', 'error');
  const text = page.getByTestId('merge-text');
  await expect(text).toHaveValue(/Mine\./);
  await text.fill(note('n-alpha', '# Alpha\n\nMine and theirs.'));

  await openNote('Beta');
  await expect(text).toBeHidden();
  await openNote('Alpha');
  await page.getByRole('button', { name: 'Continue merging' }).click();
  await expect(text).toHaveValue(/Mine and theirs\./);

  // Syncthing delivers another version before the merge is finished.
  await writeFile(join(vaultDir, 'Alpha.md'), note('n-alpha', '# Alpha\n\nEven newer.'));
  await expect(page.getByTestId('merge-outdated')).toBeVisible();
  await expect(text).toHaveValue(/Mine and theirs\./);
  await page.getByRole('button', { name: 'Mark as resolved' }).click();

  await expect(page.getByTestId('notice')).toContainText('newer version arrived');
  await expect(page.getByRole('button', { name: 'Review versions' })).toBeVisible();
  expect(await readFile(join(vaultDir, 'Alpha.md'), 'utf8')).toContain('Mine and theirs.');
  const copies = (await readdir(vaultDir)).filter((name) => name.includes('.sync-conflict-'));
  expect(copies).toHaveLength(1);
  expect(await readFile(join(vaultDir, copies[0]!), 'utf8')).toContain('Even newer.');
});

test('phone width: dot, search, details and delete are visible and do not overlap', async () => {
  const { app, page } = ctx;
  await openNote('Alpha');
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setMinimumSize(100, 100);
    win.setContentSize(390, 800);
  });
  await page.waitForFunction(() => window.innerWidth < 768);
  // The drawer is still open from the desktop layout.
  if (await page.getByLabel('Close sidebar').isVisible()) {
    await page.getByLabel('Close sidebar').click();
  }

  const box = async (locator: Locator) => {
    await expect(locator).toBeInViewport({ ratio: 1 });
    return (await locator.boundingBox())!;
  };
  const search = await box(page.getByTestId('palette-toggle'));
  const menu = await box(page.getByTestId('note-menu-toggle'));
  const status = await box(dot());
  expect(search.x + search.width).toBeLessThanOrEqual(menu.x);
  expect(menu.x + menu.width).toBeLessThanOrEqual(status.x);

  await page.getByTestId('palette-toggle').click();
  await expect(page.getByTestId('palette-input')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByTestId('note-menu-toggle').click();
  await page.getByTestId('note-metadata').click();
  await expect(page.getByPlaceholder('Add tag…')).toBeInViewport({ ratio: 1 });
  // A drawer above the note, which keeps its width.
  expect((await editor().boundingBox())!.width).toBeGreaterThan(300);
  await page.getByTestId('metadata-scrim').click({ position: { x: 20, y: 400 } });
  await expect(page.getByPlaceholder('Add tag…')).toBeHidden();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByTestId('note-menu-toggle').click();
  await page.getByTestId('note-delete').click();
  await expect(editor()).toBeHidden();
  expect(await readdir(ctx.vaultDir)).not.toContain('Alpha.md');
});
