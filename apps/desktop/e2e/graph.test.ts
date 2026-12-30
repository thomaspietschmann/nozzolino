/**
 * User stories: graph view without an open note, relationship panel and depth,
 * tag search in the command palette.
 */
import { test, expect } from '@playwright/test';
import { launch, cleanup, sidebar } from './helpers.js';
import type { TestCtx } from './helpers.js';

const fm = (id: string, tags: string[] = []) =>
  `---\nid: ${id}\ntags: [${tags.map((t) => `"${t}"`).join(', ')}]\ncreated: 2024-01-01T00:00:00.000Z\nmodified: 2024-01-01T00:00:00.000Z\n---\n`;

const VAULT = {
  'Alpha.md': fm('note-alpha') + 'See [[Beta||hosts]].\n',
  'Beta.md': fm('note-beta', ['research']) + 'See [[Gamma||client of]].\n',
  'Gamma.md': fm('note-gamma') + 'Nothing.\n',
};

let ctx: TestCtx;

test.beforeAll(async () => {
  ctx = await launch(VAULT);
});
test.afterAll(() => cleanup(ctx));

test('Ctrl+G with no open note shows the full graph', async () => {
  await ctx.page.keyboard.press('Control+g');
  await expect(ctx.page.locator('canvas').first()).toBeVisible({ timeout: 8_000 });
  await expect(ctx.page.getByRole('button', { name: 'Full graph' })).toBeVisible();
  await ctx.page.keyboard.press('Control+g');
  await expect(ctx.page.locator('canvas').first()).toBeHidden();
});

test('a clicked node lists its relationships and the depth can be expanded', async () => {
  await sidebar(ctx.page).getByText('Alpha').click();
  await expect(ctx.page.locator('.ProseMirror')).toBeVisible();
  await ctx.page.keyboard.press('Control+g');
  await expect(ctx.page.getByTestId('graph-depth')).toHaveText('Depth 1');
  await ctx.page.getByTitle('More depth').click();
  await expect(ctx.page.getByTestId('graph-depth')).toHaveText('Depth 2');
  await expect(ctx.page.getByTitle('More depth')).toBeDisabled();

  // Click the nodes on the canvas until the panel of one of them appears.
  const canvas = ctx.page.locator('canvas').first();
  const panel = ctx.page.getByTestId('graph-relations');
  const box = (await canvas.boundingBox())!;
  for (let y = 10; y < box.height && !(await panel.isVisible()); y += 20) {
    for (let x = 10; x < box.width && !(await panel.isVisible()); x += 20) {
      await ctx.page.mouse.click(box.x + x, box.y + y);
    }
  }
  await expect(panel).toBeVisible();
  await expect(ctx.page.getByTestId('graph-outgoing')).toBeVisible();
  await expect(ctx.page.getByTestId('graph-incoming')).toBeVisible();
  // The clicked note is readable at once.
  await expect(panel.locator('.ProseMirror')).toContainText(/See|Nothing/);
  await panel.getByRole('button', { name: 'Open note' }).click();
  await expect(ctx.page.locator('.ProseMirror')).toBeVisible();
});

test('pinching changes the depth, moderate pinching only zooms', async () => {
  // Alpha is at one end of the chain, so a second level exists.
  await sidebar(ctx.page).getByText('Alpha').click();
  await expect(ctx.page.locator('h1.cursor-text', { hasText: 'Alpha' })).toBeVisible();
  await ctx.page.keyboard.press('Control+g');
  const depth = ctx.page.getByTestId('graph-depth');
  await expect(depth).toHaveText('Depth 1');
  const box = (await ctx.page.locator('canvas').first().boundingBox())!;
  const cdp = await ctx.page.context().newCDPSession(ctx.page);

  /** Moves two fingers from `from` to `to` pixels apart. */
  const pinch = async (from: number, to: number) => {
    const fingers = (distance: number) =>
      [-1, 1].map((side, id) => ({
        id,
        x: box.x + box.width / 2 + (side * distance) / 2,
        y: box.y + box.height / 2,
      }));
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(from) });
    for (let step = 1; step <= 10; step++) {
      const touchPoints = fingers(from + ((to - from) * step) / 10);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };

  await pinch(200, 180);
  await expect(depth).toHaveText('Depth 1');
  await pinch(300, 60);
  await expect(depth).toHaveText('Depth 2');
  await pinch(40, 400);
  await expect(depth).toHaveText('Depth 1');
  await ctx.page.keyboard.press('Control+g');
});

test('typing a tag name in the palette offers the tagged notes', async () => {
  await ctx.page.keyboard.press('Control+k');
  await ctx.page.getByTestId('palette-input').fill('research');
  const tags = ctx.page.getByTestId('tag-results');
  await expect(tags).toContainText('#research');
  await tags.getByRole('button', { name: 'Beta' }).dispatchEvent('mousedown');
  await expect(ctx.page.locator('h1.cursor-text', { hasText: 'Beta' })).toBeVisible();
});
