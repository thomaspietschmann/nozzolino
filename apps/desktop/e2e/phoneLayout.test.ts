/** What needs a real layout: narrow windows, taps below the text, pickers, syntax at the cursor. */
import { test, expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, cleanup } from './helpers.js';
import type { TestCtx } from './helpers.js';

let ctx: TestCtx;
const editor = () => ctx.page.locator('.ProseMirror');
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const open = (title: string) =>
  test.step(`open ${title}`, async () => {
    await ctx.page.getByTestId('palette-toggle').click();
    await ctx.page.getByTestId('palette-input').fill(title);
    await ctx.page.keyboard.press('Enter');
    await expect(ctx.page.locator('main h1.cursor-text')).toHaveText(title);
  });

test.beforeEach(async () => {
  ctx = await launch(
    {
      'Short.md': 'one line\n',
      'Rich.md': '## Head\n\n> quote\n\n* item\n\na [link](x.pdf) b\n',
      'Hit.md': 'first\n\nsome needle here\n',
    },
    { keepSidebarOpen: false },
  );
});
test.afterEach(() => cleanup(ctx));

test('every button of the sidebar can be reached on a phone', async () => {
  await ctx.page.setViewportSize({ width: 390, height: 800 });
  await ctx.page.getByTestId('sidebar-toggle').click();
  await ctx.page.getByTitle('Settings').click({ timeout: 3_000 });
  await expect(ctx.page.getByText('Accent')).toBeVisible();
  await ctx.page.getByRole('button', { name: 'Close sidebar' }).click();
  await expect(ctx.page.locator('aside[data-open="true"]')).toHaveCount(0);
});

test('a click far below a short text continues it', async () => {
  await open('Short');
  await ctx.page.getByTestId('palette-toggle').focus();
  await expect(editor()).not.toBeFocused();
  const { width, height } = ctx.page.viewportSize() ?? { width: 1200, height: 800 };
  await ctx.page.mouse.click(width / 2, height - 60);
  await expect(editor()).toBeFocused();
  await ctx.page.keyboard.type('!');
  await expect(editor()).toHaveText('one line!');
});

test('a search hit is marked and not replaced by typing', async () => {
  await ctx.page.getByTestId('palette-toggle').click();
  await ctx.page.getByTestId('palette-input').fill('needle');
  await ctx.page.keyboard.press('Enter');
  await expect(ctx.page.locator('.search-match')).toHaveText('needle');
  await ctx.page.keyboard.type('x');
  await expect(editor()).toContainText('some xneedle here');
});

test('images and files can be chosen', async () => {
  const outside = join(ctx.userDataDir, 'My report.pdf');
  await writeFile(outside, 'pdf');
  await open('Short');
  const attach = () => ctx.page.getByRole('button', { name: 'Insert image or link file' }).click();

  await attach();
  const chooser = ctx.page.waitForEvent('filechooser');
  await ctx.page.getByRole('menuitem', { name: 'Insert image…' }).click();
  await (await chooser).setFiles({ name: 'p.png', mimeType: 'image/png', buffer: PIXEL });
  await expect(editor().locator('img[src^="blob:"]')).toBeVisible();

  await ctx.app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [file] });
  }, outside);
  await attach();
  await ctx.page.getByRole('menuitem', { name: 'Link file…' }).click();
  await expect(editor().getByText('My report.pdf')).toBeVisible();
  await expect
    .poll(() => readFile(join(ctx.vaultDir, 'Short.md'), 'utf-8'))
    .toMatch(/!\[\]\(Short\/[^)]+\.png\)\[My report\.pdf\]\((\.\.\/)+[^)]*My%20report\.pdf\)/);
});

test('the Markdown of the block with the cursor shows up without moving the text', async () => {
  await open('Rich');
  const content = (selector: string, pseudo: string) =>
    editor()
      .locator(selector)
      .first()
      .evaluate((el, name) => getComputedStyle(el, name).content, pseudo);
  const left = (selector: string) =>
    editor().locator(selector).first().evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().left;
    });

  await editor().locator('li p').click();
  await expect(editor().locator('li')).toHaveCSS('list-style-type', '"*  "');
  for (const [selector, pseudo, syntax] of [
    ['h2', '::before', '"##"'],
    ['blockquote p', '::after', '">"'],
  ] as const) {
    const before = await left(selector);
    expect(await content(selector, pseudo)).toBe('none');
    await editor().locator(selector).click();
    await expect.poll(() => content(selector, pseudo)).toBe(syntax);
    expect(await left(selector)).toBe(before);
  }
  await editor().locator('a').click();
  await expect.poll(() => content('a .reveal', '::after')).toBe('"](x.pdf)"');
});
