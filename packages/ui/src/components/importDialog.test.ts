/** The import preview names renamed, skipped and missing files (jsdom). */
import { describe, it, expect, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

describe('ImportDialog preview', () => {
  it('lists renamed, skipped and missing files', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const summary = {
      noteCount: 1,
      tagCount: 0,
      linkCount: 0,
      unresolvedLinks: 0,
      attachmentCount: 0,
      renamed: [{ from: 'Todo.md', to: 'Todo 2.md' }],
      skipped: ['files/a.png'],
      missingAttachments: ['files/gone.pdf'],
    };
    Object.assign(window, {
      electronAPI: {
        invoke: vi.fn(async (channel: string) =>
          channel.toLowerCase().includes('pick') ? '/export.zip' : summary
        ),
        on: () => () => {},
        platform: 'linux',
      },
    });
    const { ImportDialog } = await import('./ImportDialog.js');

    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(createElement(ImportDialog, { onClose: () => {} })));
    await act(async () => host.querySelector<HTMLElement>('[data-testid="import-pick"]')!.click());

    const text = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent;
    expect(text('import-renamed')).toContain('Todo.md → Todo 2.md');
    expect(text('import-skipped')).toContain('files/a.png');
    expect(text('import-missing')).toContain('files/gone.pdf');
    act(() => root.unmount());
  });
});
