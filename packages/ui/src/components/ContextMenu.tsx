import { createPortal } from 'react-dom';
import { useBack } from '../back.js';
import { useStore } from '../store.js';
import { useVaultUi } from '../vaultUi.js';

export interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

const ITEM_HEIGHT = 36;
const MENU_WIDTH = 180;

/** Menu at the pointer; also opened by a long press on touch screens. */
export function ContextMenu({ menu, onClose }: { menu: MenuState | null; onClose: () => void }) {
  useBack(menu !== null, onClose);
  if (!menu) return null;
  const left = Math.max(0, Math.min(menu.x, window.innerWidth - MENU_WIDTH));
  const top = Math.max(0, Math.min(menu.y, window.innerHeight - menu.items.length * ITEM_HEIGHT - 8));
  // In the body: inside the sidebar, "fixed" would mean relative to the sidebar.
  return createPortal(
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        role="menu"
        className="fixed z-50 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg shadow-xl py-1 min-w-36"
        style={{ left, top }}
      >
        {menu.items.map((item) => (
          <button
            key={item.label}
            role="menuitem"
            className={`w-full text-left px-4 py-2 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors ${
              item.danger ? 'text-red-500 dark:text-red-400' : 'text-zinc-700 dark:text-zinc-200'
            }`}
            onClick={() => {
              onClose();
              item.run();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </>,
    document.body
  );
}

/** Deletes a note after asking; every delete action of the UI goes through here. */
export async function confirmDeleteNote(noteId: string): Promise<void> {
  const note = useStore.getState().notes.find((n) => n.id === noteId);
  if (!note || !window.confirm(`Delete “${note.title}”?`)) return;
  try {
    await useStore.getState().deleteNote(noteId);
  } catch (err) {
    useStore.getState().setNotice({ text: `Could not delete: ${String(err)}`, isError: true });
  }
}

export function noteMenuItems(noteId: string): MenuItem[] {
  return [
    {
      label: 'Move to folder…',
      run: () => useVaultUi.getState().openDialog({ kind: 'moveNote', noteId }),
    },
    {
      label: 'Delete note',
      danger: true,
      run: () => void confirmDeleteNote(noteId),
    },
  ];
}

export function folderMenuItems(folder: string): MenuItem[] {
  return [
    {
      label: 'New note here',
      run: () => void useStore.getState().createNote(undefined, { dir: folder }),
    },
    {
      label: 'New folder here…',
      run: () => useVaultUi.getState().openDialog({ kind: 'newFolder', parent: folder }),
    },
  ];
}
