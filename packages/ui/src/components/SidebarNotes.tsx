import { useState } from 'react';
import type { NoteRecord } from '@notes-app/common';
import { filterByTags, getAllTags } from '@notes-app/search';
import { FileTree } from './FileTree.js';
import { MonthBrowser } from './MonthBrowser.js';

export type SidebarView = 'month' | 'alpha';
const VIEW_KEY = 'sidebarView';

/** The view of the note list. Folders are secondary, so the default is by month. */
export function useSidebarView(): [SidebarView, () => void] {
  const [view, setView] = useState<SidebarView>(() =>
    localStorage.getItem(VIEW_KEY) === 'alpha' ? 'alpha' : 'month'
  );
  const toggle = () => {
    const next = view === 'alpha' ? 'month' : 'alpha';
    localStorage.setItem(VIEW_KEY, next);
    setView(next);
  };
  return [view, toggle];
}

/** Note list of the sidebar: a title and tag filter first, then the notes by month or folder. */
export function SidebarNotes({ notes, view }: { notes: NoteRecord[]; view: SidebarView }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);

  const tags = getAllTags(notes);
  // A selected tag may have been removed from its last note.
  const activeTags = selected.filter((t) => tags.includes(t));
  const needle = query.trim().toLowerCase();
  const isFiltered = needle !== '' || activeTags.length > 0;
  const matches = filterByTags(notes, activeTags).filter((n) =>
    [n.title, ...n.tags].some((text) => text.toLowerCase().includes(needle))
  );

  const toggleTag = (tag: string) =>
    setSelected(activeTags.includes(tag) ? activeTags.filter((t) => t !== tag) : [...activeTags, tag]);

  return (
    <>
      {notes.length > 0 && (
        <div className="px-3 py-2 space-y-2 border-b border-zinc-200 dark:border-zinc-800">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('');
            }}
            placeholder="Filter by title or tag…"
            aria-label="Filter notes"
            className="w-full bg-zinc-200 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 text-xs rounded-sm px-2 py-1 outline-hidden placeholder-zinc-500 focus:ring-1 ring-accent"
          />
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1 max-h-20 overflow-y-auto" data-testid="sidebar-tags">
              {tags.map((tag) => (
                <button
                  key={tag}
                  aria-pressed={activeTags.includes(tag)}
                  onClick={() => toggleTag(tag)}
                  className={`text-xs px-1.5 py-0.5 rounded-full transition-colors ${
                    activeTags.includes(tag)
                      ? 'bg-accent/30 text-zinc-900 dark:text-white'
                      : 'bg-zinc-200/60 dark:bg-zinc-800/60 text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200'
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {isFiltered && matches.length === 0 ? (
        <p className="flex-1 px-4 py-8 text-center text-zinc-400 dark:text-zinc-500 text-sm">No matching notes</p>
      ) : isFiltered || view === 'month' ? (
        <MonthBrowser notes={matches} />
      ) : (
        <FileTree notes={notes} />
      )}
    </>
  );
}
