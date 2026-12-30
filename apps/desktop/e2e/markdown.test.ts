/**
 * Checks what actually ends up in the .md file, not only what the editor shows.
 */
import { test, expect } from '@playwright/test';
import { mkdir, readFile, readdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { launch, cleanup, sidebar } from './helpers.js';
import type { TestCtx } from './helpers.js';

const fm = (id: string) =>
  `---\nid: ${id}\ntags: []\ncreated: 2024-01-01T00:00:00.000Z\nmodified: 2024-01-01T00:00:00.000Z\n---\n`;

const RICH = `# Rich

edit me

+ [ ] task
+ [x] done

|a|b|
|-|:-:|
|1|2|

Text[^1] ~~gone~~
soft break

[^1]: The note.

\`\`\`ts
const answer = 42;
\`\`\`
`;

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let ctx: TestCtx;
test.beforeAll(async () => {
  ctx = await launch({
    'Rich.md': fm('rich') + RICH,
    'Table.md': fm('table') + '# Table\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n',
    'My Note.md': fm('image') + '# My Note\n\n',
    'Links.md': fm('links') + '# Links\n\n[pdf](docs/a%20b.pdf) and [[Brand New]]\n',
  });
});
test.afterAll(() => cleanup(ctx));

const open = async (title: string) => {
  await sidebar(ctx.page).getByText(title, { exact: true }).click();
  await expect(ctx.page.locator('.ProseMirror h1')).toHaveText(title, { timeout: 8_000 });
  return ctx.page.locator('.ProseMirror');
};
const body = async (file: string) =>
  (await readFile(join(ctx.vaultDir, file), 'utf-8')).replace(/^---\n[\s\S]*?\n---\n/, '');

test('editing one paragraph leaves the rest of the file untouched', async () => {
  const editor = await open('Rich');
  await expect(editor.locator('pre .hljs-keyword')).toHaveText('const');
  await editor.getByText('edit me').click();
  await ctx.page.keyboard.press('End');
  await ctx.page.keyboard.type('!');
  await expect.poll(() => body('Rich.md')).toBe(RICH.replace('edit me', 'edit me!'));
});

test('tables are edited with the toolbar and the drag handles', async () => {
  const editor = await open('Table');
  await editor.getByText('2', { exact: true }).click();
  await ctx.page.getByRole('button', { name: 'Insert row below' }).click();
  await expect
    .poll(() => body('Table.md'))
    .toBe('# Table\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n| | |\n| 3 | 4 |\n');

  const drag = async (from: string, to: string) => {
    const a = (await ctx.page.getByRole('button', { name: from }).boundingBox())!;
    const b = (await ctx.page.getByRole('button', { name: to }).boundingBox())!;
    await ctx.page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await ctx.page.mouse.down();
    await ctx.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 5 });
    await ctx.page.mouse.up();
  };
  await drag('Move row 4', 'Move row 2');
  await drag('Move column 1', 'Move column 2');
  await expect
    .poll(() => body('Table.md'))
    .toBe('# Table\n\n| b | a |\n| --- | --- |\n| 4 | 3 |\n| 2 | 1 |\n| | |\n');
});

test('a pasted image renders, also after reopening and renaming the note', async () => {
  const width = () =>
    ctx.page
      .locator('.ProseMirror img:not(.ProseMirror-separator)')
      .evaluate((img) => (img as HTMLImageElement).naturalWidth);
  await open('My Note');
  await ctx.page.locator('.ProseMirror').evaluate((el, png) => {
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, PNG);
  await expect.poll(width).toBe(1);
  await expect.poll(() => body('My Note.md')).toMatch(/!\[\]\(My%20Note\/[\w-]+\.png\)/);

  await open('Table');
  await open('My Note');
  await expect.poll(width).toBe(1);

  await ctx.page.locator('main h1').first().click();
  await ctx.page.keyboard.press('ControlOrMeta+a');
  await ctx.page.keyboard.type('Other Name');
  await ctx.page.keyboard.press('Enter');
  await expect.poll(() => body('Other Name.md')).toMatch(/!\[\]\(Other%20Name\/[\w-]+\.png\)/);
  expect(await readdir(join(ctx.vaultDir, 'Other Name'))).toHaveLength(1);
  await expect.poll(width).toBe(1);
});

test('an image alone in its paragraph has no empty lines around it', async () => {
  await writeFile(join(ctx.vaultDir, 'shot.png'), Buffer.from(PNG, 'base64'));
  await writeFile(join(ctx.vaultDir, 'Picture.md'), '# Picture\n\n![](shot.png)\n');
  await expect(ctx.page.locator('aside').getByText('Picture', { exact: true })).toBeVisible();
  const editor = await open('Picture');
  const image = editor.locator('img:not(.ProseMirror-separator)');
  await expect.poll(() => image.evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(1);
  const gaps = await image.evaluate((img) => {
    const paragraph = img.closest('p')!.getBoundingClientRect();
    const { top, bottom } = img.getBoundingClientRect();
    return { above: top - paragraph.top, below: paragraph.bottom - bottom };
  });
  // The line is higher than this image of one pixel, but there is only one.
  expect(gaps.above + gaps.below).toBeLessThan(30);
});

test('Ctrl+click opens a linked file, a click on an unresolved wikilink creates the note', async () => {
  await mkdir(join(ctx.vaultDir, 'docs'), { recursive: true });
  await writeFile(join(ctx.vaultDir, 'docs/a b.pdf'), '');
  await ctx.app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as Record<string, unknown>)['opened'] = opened;
    shell.openPath = async (path) => {
      opened.push(path);
      return '';
    };
  });
  const editor = await open('Links');
  await editor.getByText('pdf').click({ modifiers: ['ControlOrMeta'] });
  await expect
    .poll(() => ctx.app.evaluate(() => (globalThis as Record<string, unknown>)['opened']))
    .toEqual([join(ctx.vaultDir, 'docs/a b.pdf')]);

  await editor.locator('.wikilink').click();
  await expect(ctx.page.locator('main h1.cursor-text')).toHaveText('Brand New');
  expect(await body('Brand New.md')).toBe('');
});
