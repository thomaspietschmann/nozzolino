import { useState } from 'react';
import { linkPickedFile, pickImages } from '../activeEditor.js';
import { ContextMenu } from './ContextMenu.js';
import type { MenuState } from './ContextMenu.js';

/** Toolbar button that inserts an image or links a file at the cursor. */
export function AttachButton() {
  const [menu, setMenu] = useState<MenuState | null>(null);
  return (
    <>
      <button
        title="Insert image or link file"
        aria-label="Insert image or link file"
        // Keep the cursor in the editor: the image or link goes there.
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          const { left, bottom } = e.currentTarget.getBoundingClientRect();
          setMenu({
            x: left,
            y: bottom,
            items: [
              { label: 'Insert image…', run: () => void pickImages() },
              { label: 'Link file…', run: () => void linkPickedFile() },
            ],
          });
        }}
        className="p-1.5 rounded-sm transition-colors text-sm leading-none shrink-0 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
      >
        📎
      </button>
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
    </>
  );
}
