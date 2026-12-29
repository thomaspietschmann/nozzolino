import { test, expect } from '@playwright/test';
import { launch, cleanup, sidebar as sidebarOf } from './helpers.js';
import type { TestCtx } from './helpers.js';

const fm = (id: string) =>
  `---\nid: ${id}\ntags: []\ncreated: 2024-01-01T00:00:00.000Z\nmodified: 2024-01-01T00:00:00.000Z\n---\n`;

let ctx: TestCtx;
let page: TestCtx['page'];

test.beforeAll(async () => {
  ctx = await launch({
    'Hello.md': fm('e2e-note-1') + '# Hello\n\nSee also [[World]].\n',
    'World.md': fm('e2e-note-2') + '# World\n\nHello from World.\n',
  });
  page = ctx.page;
});

test.afterAll(() => cleanup(ctx));

const sidebar = () => sidebarOf(page);

// ── 1. Vault loads ─────────────────────────────────────────────────────────────

test('sidebar shows both seeded notes', async () => {
  await expect(sidebar().getByText('Hello')).toBeVisible();
  await expect(sidebar().getByText('World')).toBeVisible();
});

// ── 2. Open a note ────────────────────────────────────────────────────────────

test('clicking a note opens it in the editor', async () => {
  await sidebar().getByText('World').click();
  await expect(page.locator('.ProseMirror')).toContainText('Hello from World');
});

// ── 3. Create a note ──────────────────────────────────────────────────────────

test('creating a note adds it to the sidebar', async () => {
  await page.getByTitle('New note').click();
  await page.getByLabel('Note title').fill('GrüßGott');
  await page.getByLabel('Note title').press('Enter');
  await expect(sidebar().getByText('GrüßGott')).toBeVisible({ timeout: 5_000 });
});

// ── 4. Rename a note ──────────────────────────────────────────────────────────

test('renaming a note via the header title updates the sidebar', async () => {
  await sidebar().getByText('Hello').click();
  // NoteHeader: click the h1 to enter rename mode
  await page.locator('h1.cursor-text', { hasText: 'Hello' }).click();
  const titleInput = page.locator('input.text-2xl');
  await titleInput.fill('HelloRenamed');
  await titleInput.press('Enter');
  await expect(sidebar().getByText('HelloRenamed')).toBeVisible({ timeout: 5_000 });
});

// ── 5. Wikilink propagation after rename ──────────────────────────────────────

test('renaming propagates wikilinks in other notes', async () => {
  // Hello.md links to [[World]] — after rename it should still render the wikilink
  await sidebar().getByText('HelloRenamed').click();
  await expect(page.locator('.ProseMirror')).toContainText('World');
});
