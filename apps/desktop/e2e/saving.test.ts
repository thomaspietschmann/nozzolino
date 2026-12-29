/**
 * User story B8: no edit is lost, even when it is younger than the autosave delay.
 */
import { test, expect } from '@playwright/test';
import { readFile } from 'fs/promises';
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
