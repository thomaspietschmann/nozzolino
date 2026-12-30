/// <reference lib="dom" />
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, cleanup, sidebar } from './helpers.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('the content security policy blocks foreign code and nothing the app needs', async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const remote = `http://127.0.0.1:${(server.address() as AddressInfo).port}/remote.png`;

  const ctx = await launch({
    'Pictures.md': `![local](dot.png)\n\n![remote](${remote})\n\nSee [[Code]].\n`,
    'Code.md': '```rust\nfn main() {}\n```\n',
  });
  const { page, vaultDir } = ctx;
  try {
    await writeFile(join(vaultDir, 'dot.png'), PNG);
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { violations: string[] }).violations = seen;
      document.addEventListener('securitypolicyviolation', (e) =>
        seen.push(`${e.violatedDirective} ${e.blockedURI}`),
      );
    });
    await page.reload();
    const violations = () =>
      page.evaluate(() => (window as unknown as { violations: string[] }).violations);

    await sidebar(page).getByText('Pictures').click();
    for (const alt of ['local', 'remote']) {
      await expect
        .poll(() => page.locator(`img[alt="${alt}"]`).evaluate((i: HTMLImageElement) => i.naturalWidth))
        .toBe(1);
    }
    // Highlighting, the search index worker and the graph.
    await sidebar(page).getByText('Code').click();
    await expect(page.locator('.ProseMirror')).toContainText('fn main');
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('input[placeholder*="Search"]').first().fill('main');
    await expect(page.locator('mark')).toHaveText('main');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+g');
    await expect(page.locator('canvas').first()).toBeVisible();
    expect(await violations()).toEqual([]);

    const ran = await page.evaluate(async () => {
      const script = document.createElement('script');
      script.textContent = 'window.injected = true';
      document.body.append(script);
      const handler = document.createElement('img');
      handler.setAttribute('onerror', 'window.injected = true');
      handler.src = 'data:image/png;base64,broken';
      document.body.append(handler);
      await new Promise((done) => setTimeout(done, 200));
      return (window as unknown as { injected?: boolean }).injected ?? false;
    });
    expect(ran).toBe(false);
    await expect.poll(violations).not.toEqual([]);
  } finally {
    await cleanup(ctx);
    server.close();
  }
});

test('no other page gets into the window, where it could reach the files', async () => {
  const ctx = await launch({ 'Note.md': 'text\n' });
  const { page, app, vaultDir } = ctx;
  try {
    const appPage = page.url();
    await mkdir(join(vaultDir, 'files'));
    const foreign = join(vaultDir, 'files', 'foreign.html');
    await writeFile(foreign, '<title>foreign</title>');
    await page.evaluate((url) => void (location.href = url), `file://${foreign}`);
    await page.waitForTimeout(500);
    expect(page.url()).toBe(appPage);
    // Playwright still waits for the navigation, so no locators here.
    expect(await page.evaluate(() => document.title)).toBe('Nozzolino');

    // Even if one did, the main process would not answer it.
    await app.evaluate(({ BrowserWindow }, path) => BrowserWindow.getAllWindows()[0]!.loadFile(path), foreign);
    await expect(page).toHaveTitle('foreign');
    const answer = await page.evaluate(() =>
      (window as unknown as { electronAPI: { invoke: (c: string) => Promise<unknown> } }).electronAPI
        .invoke('sync:getConfig')
        .then(() => 'answered', (err: Error) => err.message),
    );
    expect(answer).toContain('Not allowed for this page');

    // No Node.js in the page and its preload script.
    const sandboxed = await app.evaluate(({ app: main }) => main.getAppMetrics().filter((m) => m.type === 'Tab').map((m) => m.sandboxed));
    if (process.platform !== 'linux') expect(sandboxed).toEqual([true]);
  } finally {
    await cleanup(ctx);
  }
});

test('the help shows the licences of the bundled packages', async () => {
  const ctx = await launch({ 'Note.md': 'text\n' });
  const { page } = ctx;
  try {
    await page.getByTitle('Keyboard shortcuts').click();
    await page.getByRole('button', { name: 'Third-party licenses' }).click();
    const notices = page.getByTestId('licenses');
    for (const name of ['react-dom', 'prosemirror-view', 'cytoscape', 'Chromium']) {
      await expect(notices).toContainText(name);
    }
  } finally {
    await cleanup(ctx);
  }
});
