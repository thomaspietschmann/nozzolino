import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' }, dialog: {}, shell: {} }));
vi.mock('./mainWindow.js', () => ({ getMainWindow: () => null, sendToRenderer: send }));

import { closeVault, noteAt, openVault } from './vaultManager.js';

describe('switching vaults', () => {
  it('does not report a removal of the old vault against the new one', async () => {
    const first = await mkdtemp(join(tmpdir(), 'notes-switch-a-'));
    const second = await mkdtemp(join(tmpdir(), 'notes-switch-b-'));
    await writeFile(join(first, 'Same.md'), 'a');
    await writeFile(join(second, 'Same.md'), 'b');

    await openVault(first);
    // Let the watcher start before the removal it has to report.
    await new Promise((r) => setTimeout(r, 500));
    await unlink(join(first, 'Same.md'));
    // The removal is held back for a moment to detect renames.
    await new Promise((r) => setTimeout(r, 800));
    send.mockClear();
    await openVault(second);
    await new Promise((r) => setTimeout(r, 1800));

    expect(send.mock.calls.filter(([, e]) => e?.event === 'unlink')).toEqual([]);
    expect((await noteAt(second, 'Same.md')).bodyText).toContain('b');
    await expect(noteAt(first, 'Same.md')).rejects.toThrow('not open');

    await closeVault();
    await rm(first, { recursive: true, force: true });
    await rm(second, { recursive: true, force: true });
  }, 10_000);
});
