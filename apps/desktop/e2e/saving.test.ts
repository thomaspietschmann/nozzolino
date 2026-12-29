/**
 * User story B8: no edit is lost, even when it is younger than the autosave delay.
 */
import { test, expect } from '@playwright/test';
import { readFile, rename, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { launch, cleanup, sidebar } from './helpers.js';
import type { TestCtx } from './helpers.js';

const VAULT = {
  'First.md': '---\nid: first\ntags: []\n---\n# First\n\nfirst body\n',
  'Second.md': '---\nid: second\ntags: []\n---\n# Second\n\nsecond body\n',
};

let ctx: TestCtx;
test.beforeEach(async () => {
  ctx = await launch(VAULT);
  await sidebar(ctx.page).getByText('First').click();
  await expect(ctx.page.locator('.ProseMirror')).toContainText('first body');
  await ctx.page.locator('.ProseMirror p').first().click();
  await ctx.page.keyboard.press('End');
});
test.afterEach(() => cleanup(ctx));

const read = (file: string) => readFile(join(ctx.vaultDir, file), 'utf-8');

test('switching notes right after typing keeps the text', async () => {
  await ctx.page.keyboard.type(' quick-edit');
  await sidebar(ctx.page).getByText('Second').click();
  await expect(ctx.page.locator('.ProseMirror')).toContainText('second body');
  expect(await read('First.md')).toContain('quick-edit');
  expect(await read('Second.md')).toBe(VAULT['Second.md']);
});

test('quitting right after typing keeps the text', async () => {
  await ctx.page.keyboard.type(' quit-edit');
  await ctx.app.close();
  expect(await read('First.md')).toContain('quit-edit');
});

test('closing the window right after typing keeps the text', async () => {
  await ctx.page.keyboard.type(' close-edit');
  const closed = ctx.page.waitForEvent('close');
  await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await closed;
  expect(await read('First.md')).toContain('close-edit');
});

test('an open note stays open when its file is replaced or renamed externally', async () => {
  const file = (name: string) => join(ctx.vaultDir, name);
  const editor = ctx.page.locator('.ProseMirror');

  // Replaced by a sync tool: deleted, then written again under the same name.
  await rm(file('First.md'));
  await ctx.page.waitForTimeout(500);
  await writeFile(file('First.md'), VAULT['First.md'].replace('first body', 'replaced body'));
  await expect(editor).toContainText('replaced body', { timeout: 5_000 });

  await rename(file('First.md'), file('Moved.md'));
  await expect(ctx.page.locator('main h1').first()).toHaveText('Moved', { timeout: 5_000 });
  await ctx.page.waitForTimeout(2_500); // longer than the rename window
  await expect(editor).toContainText('replaced body');
  await expect(sidebar(ctx.page).getByText('Moved')).toBeVisible();

  await editor.locator('p').first().click();
  await ctx.page.keyboard.press('End');
  await ctx.page.keyboard.type(' after-move');
  await sidebar(ctx.page).getByText('Second').click();
  await expect(editor).toContainText('second body');
  expect(await read('Moved.md')).toContain('after-move');
});
