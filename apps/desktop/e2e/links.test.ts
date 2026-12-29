/**
 * Relationships between notes, driven with real key events. Checks the saved file, because a
 * link that only looks right is written as escaped text.
 */
import { test, expect } from '@playwright/test';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { launch, cleanup, sidebar } from './helpers.js';
import type { TestCtx } from './helpers.js';

const fm = (id: string) => `---\nid: ${id}\ntags: []\n---\n`;

let ctx: TestCtx;
test.beforeEach(async () => {
  ctx = await launch({
    'Start.md': fm('start') + 'start\n',
    'Beta.md': fm('beta') + '# Heading of Beta\n\nSome **bold** text.\n',
    'Company.md': fm('company') + 'See [[Beta||client of]].\n',
  });
  await sidebar(ctx.page).getByText('Start').click();
  await expect(editor()).toHaveText('start');
  await editor().locator('p').click();
  await ctx.page.keyboard.press('End');
});
test.afterEach(() => cleanup(ctx));

const editor = () => ctx.page.locator('main .ProseMirror');
const dropdown = () => ctx.page.locator('.wikilink-dropdown');
const type = (text: string) => ctx.page.keyboard.type(text, { delay: 5 });
const press = (key: string) => ctx.page.keyboard.press(key);
const body = async (title: string) =>
  (await readFile(join(ctx.vaultDir, `${title}.md`), 'utf-8')).replace(/^---\n[\s\S]*?\n---\n/, '');
const saved = (expected: string) => expect.poll(() => body('Start'), { timeout: 5_000 }).toBe(expected);

test('a link typed in full is stored as such', async () => {
  await type(' [[Beta||hosts]] and [[Beta]] end');
  await expect(editor().locator('.wikilink')).toHaveCount(2);
  await saved('start [[Beta||hosts]] and [[Beta]] end\n');
});

for (const accept of ['Enter', 'Tab']) {
  test(`${accept} accepts the suggested note and type`, async () => {
    await type(' [[Be');
    await expect(dropdown()).toContainText('Beta');
    await press(accept);
    await type('||cl');
    await expect(dropdown()).toContainText('client of');
    await press(accept);
    await type(' x');
    await saved('start [[Beta||client of]] x\n');
  });
}

test('a new type is suggested from then on', async () => {
  await type(' [[Beta||maintains');
  await expect(dropdown()).toContainText('New type "maintains"');
  await press('Enter');
  await saved('start [[Beta||maintains]]\n');
  await type(' [[Company||mai');
  await expect(dropdown().locator('.is-selected')).toHaveText('maintains');
  await press('Enter');
  await saved('start [[Beta||maintains]] [[Company||maintains]]\n');
});

test('a missing target is reported and created without leaving the note', async () => {
  await type(' [[Brand/New||hosts]]');
  const warning = ctx.page.locator('.wikilink-missing');
  await expect(warning).toContainText('No note called “Brand/New”');
  await expect(editor().locator('.wikilink--unresolved')).toBeVisible();
  const linkBox = (await editor().locator('.wikilink--unresolved').boundingBox())!;
  const warningBox = (await warning.boundingBox())!;
  expect(Math.abs(warningBox.x - linkBox.x)).toBeLessThan(2);
  expect(warningBox.y - (linkBox.y + linkBox.height)).toBeLessThan(10);
  await warning.getByRole('button', { name: 'Create note' }).click();
  await expect(editor().locator('.wikilink--unresolved')).toHaveCount(0);
  await expect(warning).toBeHidden();
  await type(' goes on');
  await saved('start [[Brand-New||hosts]] goes on\n');
  expect(await body('Brand-New')).toBe('');

  await type(' [[Second');
  await dropdown().getByText('Create "Second"').click();
  await type('!');
  await saved('start [[Brand-New||hosts]] goes on [[Second]]!\n');
  expect(existsSync(join(ctx.vaultDir, 'Second.md'))).toBe(true);
});

test('the toolbar button and the palette add a relationship at the cursor', async () => {
  const dialog = ctx.page.getByRole('dialog', { name: 'Add relationship' });
  await type(' a ');
  await ctx.page.getByRole('button', { name: 'Add relationship' }).click();
  await expect(dialog.getByLabel('Note')).toBeFocused();
  await type('bet');
  await press('Enter');
  await type('client of');
  await press('Enter');
  await expect(dialog).toBeHidden();
  await type(' b ');

  await press('Control+k');
  await ctx.page.getByRole('button', { name: 'Add relationship…' }).click();
  await expect(dialog.getByLabel('Note')).toBeFocused();
  await type('Fresh');
  await expect(dialog).toContainText('No note called “Fresh”');
  await press('Enter');
  await type(' c');
  await saved('start a [[Beta||client of]] b [[Fresh]] c\n');
  await expect(sidebar(ctx.page).getByText('Fresh')).toBeVisible();
});

test('quick-peek shows the rendered note and closes on click-away', async () => {
  await sidebar(ctx.page).getByText('Company').click();
  await editor().locator('.wikilink').hover();
  const peek = ctx.page.getByTestId('wikilink-peek');
  await expect(peek.locator('h1')).toHaveText('Heading of Beta');
  await expect(peek.locator('strong')).toHaveText('bold');
  await peek.locator('strong').click();
  await type('zzz');
  await expect(peek).not.toContainText('zzz');
  await ctx.page.locator('main h1.cursor-text').click();
  await expect(peek).toBeHidden({ timeout: 300 }); // sooner than by moving the mouse away
  expect(await body('Beta')).toBe('# Heading of Beta\n\nSome **bold** text.\n');
});

test('the layout is dense, on narrow windows too, and the peek stays on screen', async () => {
  const style = (property: string, selector = '.prose-editor') =>
    ctx.page.locator(`main ${selector}`).first().evaluate(
      (el, name) => parseFloat(getComputedStyle(el).getPropertyValue(name)),
      property,
    );
  await ctx.page.setViewportSize({ width: 1200, height: 800 });
  expect(await style('padding-left')).toBeLessThanOrEqual(32);
  expect(await style('padding-top')).toBeLessThanOrEqual(12);
  expect(await style('line-height', '.ProseMirror p')).toBeLessThanOrEqual(22);

  await sidebar(ctx.page).getByText('Company').click();
  await ctx.page.setViewportSize({ width: 400, height: 800 });
  await expect.poll(() => style('padding-left')).toBeLessThanOrEqual(16);
  const scrim = ctx.page.locator('.bg-black\\/40');
  if (await scrim.isVisible()) await scrim.click({ position: { x: 390, y: 400 } });
  await editor().locator('.wikilink').hover();
  const box = (await ctx.page.getByTestId('wikilink-peek').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(400);
});

test('a new note is blank and ready for typing', async () => {
  await press('Control+k');
  await expect(ctx.page.getByTestId('palette-input')).toBeFocused();
  await type('Blank');
  await expect(ctx.page.getByText('No notes found for "Blank"')).toBeVisible();
  await ctx.page.getByRole('button', { name: 'New note' }).click();
  await expect(ctx.page.locator('main h1.cursor-text')).toHaveText('Blank');
  await expect(editor()).toHaveText('');
  await expect(editor()).toBeFocused();
  expect(await body('Blank')).toBe('');
  await type('first words');
  await expect.poll(() => body('Blank')).toBe('first words\n');
});
