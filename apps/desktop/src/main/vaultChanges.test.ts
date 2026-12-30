import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const changed = vi.hoisted(() => vi.fn());
const saveDialog = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  app: { getPath: () => '/nonexistent' },
  dialog: { showSaveDialog: saveDialog },
  shell: {},
}));
vi.mock('./mainWindow.js', () => ({ getMainWindow: () => null, sendToRenderer: vi.fn() }));
vi.mock('./syncManager.js', () => ({
  noteLocalChange: changed,
  startSync: vi.fn(),
  stopSync: vi.fn(),
}));
// Without the watcher only the operations themselves can trigger a sync.
vi.mock('@notes-app/vault', async (original) => ({
  ...(await original<typeof import('@notes-app/vault')>()),
  watchVault: () => ({ close: async () => undefined }),
}));

import { closeVault, createFile, exportZip, moveFile, openVault } from './vaultManager.js';

let vault: string;
beforeEach(async () => {
  vault = await mkdtemp(join(tmpdir(), 'notes-changes-'));
  await writeFile(join(vault, 'A.md'), 'a');
  await openVault(vault);
  changed.mockClear();
});
afterEach(async () => {
  await closeVault();
  await rm(vault, { recursive: true, force: true });
});

describe('sync trigger', () => {
  it('fires after a note is created', async () => {
    await createFile('B');
    expect(changed).toHaveBeenCalled();
  });

  it('fires after a note is moved', async () => {
    await moveFile('A.md', 'sub');
    expect(changed).toHaveBeenCalled();
  });
});

describe('ZIP export', () => {
  it('does not pack itself when saved inside the vault', async () => {
    const target = join(vault, 'backup (1).zip');
    await writeFile(target, 'an older export');
    await writeFile(join(vault, 'other.zip'), 'an attachment');
    saveDialog.mockResolvedValue({ canceled: false, filePath: target });

    await exportZip();

    const zip = await JSZip.loadAsync(await readFile(target));
    expect(Object.keys(zip.files).sort()).toEqual(['A.md', 'other.zip']);
  });
});
