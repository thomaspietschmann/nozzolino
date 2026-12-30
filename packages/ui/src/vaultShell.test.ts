/** Start-up, onboarding, sidebar, folders and note metadata, driven through the real App. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { posixBasename, posixJoin } from '@notes-app/common';
import type { FolderOverview, NoteRecord } from '@notes-app/common';

vi.mock('./components/GraphView.js', () => ({ GraphView: () => null }));

// ─── Fake main process ────────────────────────────────────────────────────────

/** Notes of the vault that the next vault:open returns. */
let files: Map<string, { body: string; tags: string[]; emoji: string | null }>;
let recent: { path: string; name: string }[];
let overview: FolderOverview | null;
let emptyFolders: string[];
let openError: string | null;
/** While set, vault:open and file:move wait for it. */
let gate: Promise<void> | null;
const calls: [channel: string, ...args: unknown[]][] = [];
const listeners = new Map<string, (payload: unknown) => void>();

const record = (path: string): NoteRecord => {
  const file = files.get(path)!;
  return {
    id: `id-${posixBasename(path)}`,
    path,
    title: posixBasename(path, '.md'),
    emoji: file.emoji,
    tags: file.tags,
    outlinks: [],
    modified: new Date('2024-01-15'),
    bodyText: file.body,
  };
};
const seed = (path: string, body = '', tags: string[] = []) =>
  files.set(path, { body, tags, emoji: null });
const relocate = (from: string, to: string) => {
  files.set(to, files.get(from)!);
  files.delete(from);
  return { renamed: record(to), propagated: [], attachmentsMoved: false, conflictsMoved: [] };
};

const handlers: Record<string, (...args: never[]) => unknown> = {
  'vault:getRecent': () => recent,
  'vault:inspect': () => overview,
  'dialog:openFolder': () => '/picked/Folder',
  'vault:open': async () => {
    await gate;
    if (openError) throw new Error(openError);
    listeners.get('vault:conflictDetected')?.({ notePath: 'A.md', conflictFilePath: 'c.md' });
    return [...files.keys()].map(record);
  },
  'vault:getRelationshipTypes': () => [],
  'vault:getBacklinks': () => [],
  'folder:list': () => emptyFolders,
  'folder:create': (parent: string, name: string) => posixJoin(parent, name),
  'file:read': (path: string) => files.get(path)!.body,
  'file:write': (path: string, content: string) => {
    files.get(path)!.body = content;
    return null;
  },
  'file:create': (title: string, dir = '') => {
    const path = posixJoin(dir, `${title}.md`);
    seed(path);
    return record(path);
  },
  'file:rename': (path: string, title: string) => relocate(path, `${title}.md`),
  'file:move': async (path: string, dir: string) => {
    if (dir === 'taken') throw new Error('A note named "A" already exists.');
    const file = files.get(path)!;
    file.body = file.body.replace('(x.pdf)', '(../x.pdf)');
    const result = relocate(path, posixJoin(dir, posixBasename(path)));
    await gate;
    return result;
  },
  'file:updateFrontmatter': (path: string, patch: object) => {
    Object.assign(files.get(path)!, patch);
    return record(path);
  },
};

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
Element.prototype.scrollIntoView = () => {};
Range.prototype.getClientRects = () => [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;
Object.assign(window, {
  electronAPI: {
    invoke: async (channel: string, ...args: never[]) => {
      calls.push([channel, ...args]);
      return handlers[channel]?.(...args);
    },
    on: (channel: string, handler: (payload: unknown) => void) => {
      listeners.set(channel, handler);
      return () => void listeners.delete(channel);
    },
    platform: 'linux',
    e2eVaultPath: null,
  },
});

const { useStore } = await import('./store.js');
const { useVaultUi } = await import('./vaultUi.js');
const { firstEmoji } = await import('./components/EmojiPicker.js');
const { App } = await import('./App.js');
const { edgeSwipeBack, goBack } = await import('./back.js');
const initialState = useStore.getState();

// ─── Helpers ──────────────────────────────────────────────────────────────────

let root: Root;
let container: HTMLElement;
const state = () => useStore.getState();
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const byText = (text: string) =>
  all('button').find((b) => b.textContent?.trim() === text) ?? expect.fail(`no button "${text}"`);
const texts = (selector: string) => all(selector).map((e) => e.textContent?.trim());
const called = (channel: string) => calls.filter(([c]) => c === channel).map(([, ...args]) => args);

const click = async (element: HTMLElement | null) => {
  act(() => element!.click());
  await settle();
};
const menu = async (element: HTMLElement | undefined) => {
  act(() => void element!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })));
  await settle();
};
const input = async (element: HTMLInputElement | null, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const key = async (element: EventTarget | null, init: KeyboardEventInit) => {
  await act(async () => {
    element!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  });
  await settle();
};
const sidebarIsOpen = () => $('aside')!.dataset['open'] === 'true';

async function start() {
  act(() => root.render(createElement(App)));
  await settle();
}

beforeEach(() => {
  files = new Map();
  recent = [{ path: '/vaults/Last', name: 'Last' }];
  overview = null;
  emptyFolders = [];
  openError = null;
  gate = null;
  calls.length = 0;
  localStorage.clear();
  useStore.setState(initialState, true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('start-up', () => {
  it('reopens the last vault without a click and shows its conflicts', async () => {
    seed('A.md');
    await start();
    expect(called('vault:open')).toEqual([['/vaults/Last']]);
    expect(texts('[data-testid="note-row"]')).toEqual(['A']);
    expect(state().conflicts).toHaveLength(1);
  });

  it('offers the vaults and says why if the last one cannot be opened', async () => {
    openError = "ENOENT: no such file or directory, scandir '/vaults/Last'";
    await start();
    expect($('[data-testid="vault-error"]')!.textContent).toContain('ENOENT');
    expect(texts('[data-testid="recent-vault"]')).toEqual(['Last/vaults/Last']);
  });

  it('asks before it indexes a folder with contents', async () => {
    recent = [];
    overview = { noteCount: 7, isEmpty: false, complete: true };
    await start();
    await click($('[data-testid="open-vault-btn"]'));
    expect($('[data-testid="index-question"]')!.textContent).toBe(
      'Index 7 Markdown files in this folder?'
    );
    await click(byText('Cancel'));
    expect(called('vault:open')).toEqual([]);
    await click($('[data-testid="open-vault-btn"]'));
    await click(byText('Open vault'));
    expect(called('vault:open')).toEqual([['/picked/Folder']]);
  });

  it.each([
    ['empty', { noteCount: 0, isEmpty: true, complete: true }],
    ['known', null],
  ])('does not ask for an %s folder', async (_name, value) => {
    recent = [];
    overview = value;
    await start();
    await click($('[data-testid="open-vault-btn"]'));
    expect(called('vault:open')).toEqual([['/picked/Folder']]);
  });
});

describe('switching the vault', () => {
  const pickOther = async () => {
    recent = [...recent, { path: '/vaults/Other', name: 'Other' }];
    await click($('button[title="Switch vault"]'));
    await click(all('[data-testid="recent-vault"]')[1]!);
  };

  it('closes the open note first, so that its text cannot end up in the new vault', async () => {
    seed('A.md', 'old');
    await start();
    await act(() => state().selectNote('id-A.md'));
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    await pickOther();
    expect($('.ProseMirror')).toBeNull();
    expect(state().activeNoteId).toBeNull();
    files = new Map();
    seed('B.md');
    await act(async () => release());
    await settle();
    expect(state().vaultRoot).toBe('/vaults/Other');
    expect(texts('[data-testid="note-row"]')).toEqual(['B']);
    expect($('[data-testid="open-vault-btn"]')).toBeNull();
  });

  it('goes back to the open vault if the other one cannot be opened', async () => {
    seed('A.md');
    await start();
    openError = 'EACCES';
    await pickOther();
    expect($('[data-testid="vault-error"]')!.textContent).toBe('EACCES');
    await click(byText('Back'));
    expect(state().vaultRoot).toBe('/vaults/Last');
    expect(texts('[data-testid="note-row"]')).toEqual(['A']);
    expect(state().conflicts).toHaveLength(1);
  });
});

describe('empty states', () => {
  it('a fresh vault shows a single hint, which creates a note', async () => {
    await start();
    expect($('main [data-testid="empty-state"]')!.textContent).toBe('Create your first note');
    await click(byText('Create your first note'));
    expect(state().activeNoteId).toBe('id-Untitled.md');
  });

  it('with notes there is only a neutral placeholder', async () => {
    seed('A.md');
    await start();
    expect($('[data-testid="empty-state"]')!.textContent).toBe('No note open');
    expect($('[data-testid="empty-state"] button')).toBeNull();
  });
});

describe('new note', () => {
  it('starts in the title; Enter names the note and continues in the empty body', async () => {
    seed('A.md');
    await start();
    await click($('button[title="New note"]'));
    const title = $<HTMLInputElement>('input[aria-label="Note title"]')!;
    expect(document.activeElement).toBe(title);
    expect(title.value.slice(title.selectionStart!, title.selectionEnd!)).toBe('Untitled');
    expect($('.ProseMirror')!.textContent).toBe('');

    await input(title, 'Plan');
    await key(title, { key: 'Enter' });
    expect(called('file:rename')).toEqual([['Untitled.md', 'Plan']]);
    expect($('main h1')!.textContent).toBe('Plan');
    expect($('.ProseMirror')!.contains(document.activeElement)).toBe(true);
  });

  it('has its title selected although another note was open', async () => {
    seed('Other.md', 'text');
    await start();
    await act(() => state().selectNote('id-Other.md'));
    await act(async () => void (await state().createNote()));
    const title = $<HTMLInputElement>('input[aria-label="Note title"]')!;
    expect(document.activeElement).toBe(title);
    expect(title.value.slice(title.selectionStart!, title.selectionEnd!)).toBe('Untitled');
  });

  it('Escape keeps the title', async () => {
    await start();
    await act(() => state().createNote());
    const title = $<HTMLInputElement>('input[aria-label="Note title"]')!;
    await input(title, 'Plan');
    await key(title, { key: 'Escape' });
    expect(called('file:rename')).toEqual([]);
    expect($('main h1')!.textContent).toBe('Untitled');
  });

  it('Ctrl+N creates one', async () => {
    await start();
    await key(document, { key: 'n', ctrlKey: true });
    expect(called('file:create')).toHaveLength(1);
    expect(document.activeElement).toBe($('input[aria-label="Note title"]'));
  });

  it('a note whose title is already given starts in the body', async () => {
    await start();
    await act(() => state().createNote('Given'));
    expect($('input[aria-label="Note title"]')).toBeNull();
    expect($('.ProseMirror')!.contains(document.activeElement)).toBe(true);
  });
});

describe('the Back button of Android', () => {
  const back = async () => {
    let handled = false;
    act(() => {
      handled = goBack();
    });
    await settle();
    return handled;
  };

  it('closes what is open, the topmost first, and then leaves the app', async () => {
    seed('A.md');
    await start();
    await act(() => state().selectNote('id-A.md'));
    expect(await back()).toBe(false);

    await act(() => state().setGraphOpen(true));
    act(() => state().setSidebarOpen(true));
    await click($('button[title="Switch vault"]'));
    act(() => state().setSearchOpen(true));
    const open = () => [
      state().graphOpen,
      state().sidebarOpen,
      useVaultUi.getState().dialog !== null,
      state().searchOpen,
    ];
    for (let left = 4; left > 0; left--) {
      expect(open().filter(Boolean)).toHaveLength(left);
      expect(open()[left - 1]).toBe(true);
      expect(await back()).toBe(true);
    }
    expect(open()).toEqual([false, false, false, false]);
    expect(await back()).toBe(false);
  });

  it.each([
    ['menu', '[data-testid="note-menu-toggle"]', 'Delete note'],
    ['emoji', 'button[title="Add emoji"]', 'Type or paste an emoji'],
    ['sync panel', '[data-testid="sync-dot"]', 'Sync status'],
    ['attach menu', 'button[title="Insert image or link file"]', 'Link file…'],
    ['metadata', '[data-testid="note-menu-toggle"]', 'metadata-scrim'],
  ])('closes the %s', async (name, opener, shown) => {
    seed('A.md');
    await start();
    await act(() => state().selectNote('id-A.md'));
    await click($(opener));
    if (name === 'metadata') await click(byText('Tags and details'));
    expect(document.body.innerHTML).toContain(shown);
    expect(await back()).toBe(true);
    expect(await back()).toBe(false);
  });
});

describe('a swipe from the left edge', () => {
  it('is Back only while something covers the page', async () => {
    seed('A.md');
    await start();
    const swipe = async () => {
      let handled = false;
      act(() => void (handled = edgeSwipeBack()));
      await settle();
      return handled;
    };
    expect(await swipe()).toBe(false);
    await act(() => state().setGraphOpen(true));
    expect(await swipe()).toBe(false);
    expect(state().graphOpen).toBe(true);
    act(() => state().setSidebarOpen(true));
    act(() => state().setSearchOpen(true));
    expect(await swipe()).toBe(true);
    expect([state().searchOpen, state().sidebarOpen]).toEqual([false, true]);
    expect(await swipe()).toBe(true);
    expect([state().sidebarOpen, state().graphOpen]).toEqual([false, true]);
  });
});

describe('images and files', () => {
  const open = async () => {
    seed('A.md', 'text');
    await start();
    await act(() => state().selectNote('id-A.md'));
  };
  const choose = async (label: string) => {
    await click($('button[title="Insert image or link file"]'));
    await click(all('[role=menuitem]').find((e) => e.textContent === label)!);
  };
  const pick = async (...picked: File[]) => {
    const files = $<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(files, 'files', { value: picked });
    await act(async () => void files.dispatchEvent(new Event(picked.length ? 'change' : 'cancel')));
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect($('input[type=file]')).toBeNull();
  };
  const saved = async () => {
    await act(async () => void (await state().flushPendingEdits()));
    return files.get('A.md')!.body;
  };

  it('a chosen image is stored like a pasted one', async () => {
    handlers['image:save'] = (_data: string, ext: string, note: string) => `${note.slice(0, -3)}/1.${ext}`;
    await open();
    await choose('Insert image…');
    expect($<HTMLInputElement>('input[type=file]')!.accept).toBe('image/*');
    await pick(new File(['x'], 'p.png', { type: 'image/png' }));
    expect(called('image:save')).toEqual([[btoa('x'), 'png', 'A.md']]);
    expect(await saved()).toBe('![](A/1.png)text\n');
    await choose('Insert image…');
    await pick();
    expect(state().notice).toBeNull();
  });

  it('a chosen file is linked', async () => {
    handlers['link:pickFile'] = () => ({ name: 'x.pdf', href: '../x.pdf' });
    await open();
    await choose('Link file…');
    expect(called('link:pickFile')).toEqual([['A.md']]);
    expect(await saved()).toBe('[x.pdf](../x.pdf)text\n');
  });

  it('failures are shown, also of a link that cannot be opened', async () => {
    const fail = () => Promise.reject(new Error('no access'));
    Object.assign(handlers, { 'link:pickFile': fail, 'link:open': fail });
    await open();
    await choose('Link file…');
    expect(state().notice?.text).toBe('Could not link the file: no access');
    files.get('A.md')!.body = '[x](../x.pdf)';
    await act(() => state().discardPendingEdits());
    $('.ProseMirror a')!.dispatchEvent(
      Object.assign(new MouseEvent('click', { bubbles: true, cancelable: true }), { pointerType: 'touch' }),
    );
    await settle();
    expect(state().notice?.text).toBe('Could not open the link: no access');
  });
});

describe('a Markdown file from another app', () => {
  it('is copied into the vault only after asking', async () => {
    let request: unknown = { kind: 'copy', file: 'Mail.md' };
    handlers['app:openFileTake'] = () => request;
    handlers['app:openFileCopy'] = () => {
      seed('Mail.md', 'from a mail');
      return record('Mail.md');
    };
    Object.assign(window.electronAPI, { opensFiles: true });
    seed('A.md');
    await start();
    expect($('[role=dialog]')!.textContent).toContain('Mail.md is not in the open vault');
    await click(byText('Cancel'));
    expect(called('app:openFileCopy')).toEqual([]);

    listeners.get('app:openFileRequested')!(undefined);
    await settle();
    request = null;
    await click(byText('Copy into vault'));
    expect(state().activeNoteId).toBe('id-Mail.md');
    expect($('.ProseMirror')!.textContent).toBe('from a mail');
    Object.assign(window.electronAPI, { opensFiles: false });
  });
});

describe('sidebar', () => {
  it('has its close button next to the others, not above them', async () => {
    await start();
    const close = $('button[aria-label="Close sidebar"]')!;
    expect(close.parentElement).toBe($('button[title="Settings"]')!.parentElement);
    expect(close.className).not.toContain('absolute');
  });

  it('is hidden at first, opens by button and shortcut, and hides when a note is opened', async () => {
    seed('A.md');
    await start();
    expect(sidebarIsOpen()).toBe(false);
    await click($('[data-testid="sidebar-toggle"]'));
    expect(sidebarIsOpen()).toBe(true);
    await key(document, { key: '\\', ctrlKey: true });
    expect(sidebarIsOpen()).toBe(false);
    await key(document, { key: '#', code: 'Backslash', ctrlKey: true }); // German layout
    expect(sidebarIsOpen()).toBe(true);
    await click($('[data-testid="note-row"]'));
    expect(sidebarIsOpen()).toBe(false);
  });

  it('shows the sync dot exactly once, wherever the sidebar is', async () => {
    seed('A.md');
    await start();
    expect(all('[data-testid="sync-dot"]')).toHaveLength(1);
    act(() => state().toggleSidebar());
    expect(all('[data-testid="sync-dot"]')).toHaveLength(1);
  });

  it('lists by month first; the folder view is remembered', async () => {
    seed('work/A.md');
    await start();
    expect($('aside')!.textContent).toContain('2024');
    expect(all('[data-testid="folder-row"]')).toHaveLength(0);
    await click($('button[title="Switch to A–Z"]'));
    expect(all('[data-testid="folder-row"]')).toHaveLength(1);
    act(() => root.unmount());
    root = createRoot(container);
    await start();
    expect(all('[data-testid="folder-row"]')).toHaveLength(1);
  });

  it('filters by title and tag in every folder', async () => {
    seed('Alpha.md', '', ['home']);
    seed('work/Beta.md', '', ['home', 'urgent']);
    seed('work/Gamma.md');
    await start();
    const rows = () => all('[data-testid="note-row"] .truncate').map((e) => e.textContent).sort();
    await click(byText('home'));
    expect(rows()).toEqual(['Alpha', 'Beta']);
    await click(byText('urgent'));
    expect(rows()).toEqual(['Beta']);
    await click(byText('home'));
    await click(byText('urgent'));
    await input($<HTMLInputElement>('input[aria-label="Filter notes"]'), 'GAM');
    expect(rows()).toEqual(['Gamma']);
    await input($<HTMLInputElement>('input[aria-label="Filter notes"]'), 'urg');
    expect(rows()).toEqual(['Beta']);
  });
});

describe('folders', () => {
  beforeEach(async () => {
    localStorage.setItem('sidebarView', 'alpha');
    seed('A.md', '[x](x.pdf)');
    seed('a/b/Deep.md');
    emptyFolders = ['new'];
    await start();
  });
  const folder = (name: string) =>
    all('[data-testid="folder-row"]').find((e) => e.textContent?.includes(name));

  it('are shown with increasing indentation, empty ones too', () => {
    const indent = (e: HTMLElement | undefined) => parseInt(e!.style.paddingLeft);
    const row = (text: string) =>
      all('[data-testid="note-row"]').find((e) => e.textContent === text);
    expect(folder('new')).toBeDefined();
    expect(indent(folder('b'))).toBeGreaterThan(indent(folder('a')));
    expect(indent(row('Deep'))).toBeGreaterThan(indent(folder('b')));
    expect(indent(row('A'))).toBe(indent(folder('a')));
  });

  it('take new notes and folders through their menu', async () => {
    await menu(folder('new'));
    await click(byText('New note here'));
    expect(called('file:create')).toEqual([['Untitled', 'new']]);
    expect(document.activeElement).toBe($('input[aria-label="Note title"]'));

    await menu(folder('new'));
    await click(byText('New folder here…'));
    await input($<HTMLInputElement>('input[placeholder="Folder name…"]'), 'sub');
    await click(byText('Create'));
    expect(called('folder:create')).toEqual([['new', 'sub']]);
    expect(folder('sub')).toBeDefined();
  });

  it('receive notes from the move dialog, which reports a taken name', async () => {
    await menu(all('[data-testid="note-row"]').find((e) => e.textContent === 'A'));
    await click(byText('Move to folder…'));
    expect(texts('[data-testid="move-target"]')).toEqual(['Vault root', 'a', 'a/b', 'new']);
    expect(all('[data-testid="move-target"]')[0]).toHaveProperty('disabled', true);
    await input($<HTMLInputElement>('input[placeholder="New folder…"]'), 'taken');
    await click(byText('Move'));
    expect($('[role="dialog"] [role="alert"]')!.textContent).toContain('already exists');
    await click(byText('new'));
    expect($('[role="dialog"]')).toBeNull();
    expect(state().notes.map((n) => n.path)).toContain('new/A.md');
  });

  it('a move saves pending text first and rebases text typed meanwhile', async () => {
    await act(() => state().selectNote('id-A.md'));
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    let moved!: Promise<void>;
    act(() => void (moved = state().moveNote('id-A.md', 'new')));
    await settle();
    // A save of text that still has the links of the old folder.
    const saved = state().saveNote('[x](x.pdf) typed', 'id-A.md');
    await act(async () => {
      release();
      await moved;
      await saved;
    });
    expect(files.get('new/A.md')!.body).toBe('[x](../x.pdf) typed');
    expect(files.has('A.md')).toBe(false);
  });
});

describe('note metadata', () => {
  beforeEach(async () => {
    seed('A.md', 'text', Array.from({ length: 10 }, (_, i) => `t${i}`));
    await start();
    await act(() => state().selectNote('id-A.md'));
  });

  it('an emoji can be typed, changed and removed', async () => {
    await click($('button[aria-label="Add emoji"]'));
    await input($<HTMLInputElement>('input[placeholder="Type or paste an emoji…"]'), 'a 👩‍💻!');
    expect(called('file:updateFrontmatter')).toEqual([['A.md', { emoji: '👩‍💻' }]]);
    await click($('main button[title="Change emoji"]'));
    await click(byText('🚀'));
    expect(state().notes[0]!.emoji).toBe('🚀');
    await click($('main button[title="Change emoji"]'));
    await click(byText('Remove emoji'));
    expect(state().notes[0]!.emoji).toBeNull();
  });

  it('an emoji change saves the open text first', async () => {
    const order: string[] = [];
    act(() => {
      state().registerEditorFlush(async () => {
        order.push('flush');
        useStore.setState({ isDirty: false });
      });
      state().setDirty(true);
    });
    await act(() => state().setEmoji('id-A.md', '🚀'));
    order.push(...calls.map(([c]) => c).filter((c) => c === 'file:updateFrontmatter'));
    expect(order).toEqual(['flush', 'file:updateFrontmatter']);
  });

  it('recognises emoji only', () => {
    expect(['7', 'abc', '', '🇩🇪x', '1️⃣'].map(firstEmoji)).toEqual([null, null, null, '🇩🇪', '1️⃣']);
  });

  it('a hint appears above ten tags and does not block more', async () => {
    act(() => state().toggleFrontmatterPanel());
    expect($('[data-testid="tag-hint"]')).toBeNull();
    await act(() => state().setTags('id-A.md', [...state().notes[0]!.tags, 'eleven']));
    expect($('[data-testid="tag-hint"]')!.textContent).toContain('11 tags');
  });
});

it('the default accent is magenta', () => {
  expect(initialState.accent).toBe('magenta');
});

it('dialogs of one vault do not show up in the next', async () => {
  await start();
  act(() => useVaultUi.getState().openDialog({ kind: 'newFolder', parent: '' }));
  await act(() => state().openVault('/vaults/Other'));
  await settle();
  expect(useVaultUi.getState().dialog).toBeNull();
});
