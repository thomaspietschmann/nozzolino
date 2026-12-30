import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useBack } from '../back.js';
import { useStore } from '../store.js';
import { getAllTags } from '@notes-app/search';
import { SEARCH_DEBOUNCE_MS } from '@notes-app/common';
import { insertTableInActiveEditor, linkPickedFile, pickImages } from '../activeEditor.js';
import { openRelationshipDialog } from './AddRelationshipDialog.js';
import { useVaultUi } from '../vaultUi.js';
import { TagResultRow, tagEntriesFor } from './TagResults.js';

export function CommandPalette() {
  const searchOpen = useStore((s) => s.searchOpen);
  // Mounted anew each time it opens, so it starts with an empty state.
  return searchOpen ? <OpenPalette /> : null;
}

function OpenPalette() {
  const {
    searchQuery,
    selectedTags,
    notes,
    activeNoteId,
    graphOpen,
    setSearchOpen,
    setSearchQuery,
    toggleSelectedTag,
    setPendingScrollTerm,
    runSearch,
    getTagFilteredNotes,
    selectNote,
    createNote,
    exportVault,
    toggleFrontmatterPanel,
    toggleHelp,
    toggleGraph,
  } = useStore();

  const openDialog = useVaultUi((s) => s.openDialog);

  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [debounced, setDebounced] = useState(searchQuery);

  // Debounce the search query
  useEffect(() => {
    const t = setTimeout(() => setDebounced(searchQuery), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);

  // Reset selection when results change
  const resultsKey = [debounced, ...selectedTags].join('\n');
  const [shownResultsKey, setShownResultsKey] = useState(resultsKey);
  if (resultsKey !== shownResultsKey) {
    setShownResultsKey(resultsKey);
    setSelectedIndex(0);
  }

  const close = useCallback(() => {
    setSearchOpen(false);
  }, [setSearchOpen]);
  useBack(true, close);

  const allTags = getAllTags(notes);

  // Build result list: search and tag hits when a query is present, tag-filtered notes otherwise
  const resultsFor = (query: string) => {
    let noteResults;
    if (query.trim()) {
      noteResults = runSearch(query);
    } else {
      const filtered = getTagFilteredNotes().sort((a, b) => b.modified.getTime() - a.modified.getTime());
      // Without a tag filter this is only a list of recent notes.
      noteResults = (selectedTags.length > 0 ? filtered : filtered.slice(0, 12))
        .map((n) => ({ noteId: n.id, title: n.title, snippet: { before: '', match: '', after: '' }, score: 0 }));
    }
    const tags = tagEntriesFor(getTagFilteredNotes(), query);
    // Tag hits lead only when the query names a tag, so Enter still opens title hits otherwise.
    const tagStart = tags.exact ? 0 : noteResults.length;
    const noteStart = tags.exact ? tags.entries.length : 0;
    return { noteResults, tagEntries: tags.entries, tagStart, noteStart };
  };
  const { noteResults, tagEntries, tagStart, noteStart } = resultsFor(debounced);
  const resultCount = noteResults.length + tagEntries.length;

  // Vault-wide actions always shown below results
  const actions: { label: string; icon: string; run: () => void }[] = [
    {
      label: 'New note',
      icon: '＋',
      run: () => {
        close();
        void createNote(searchQuery.trim() || undefined);
      },
    },
    ...(activeNoteId && !graphOpen
      ? [
          {
            label: 'Add relationship…',
            icon: '⇄',
            run: () => {
              close();
              openRelationshipDialog();
            },
          },
          {
            label: 'Insert table',
            icon: '▦',
            run: () => {
              close();
              insertTableInActiveEditor();
            },
          },
          {
            label: 'Insert image…',
            icon: '▣',
            run: () => {
              close();
              void pickImages();
            },
          },
          {
            label: 'Link file…',
            icon: '📎',
            run: () => {
              close();
              void linkPickedFile();
            },
          },
        ]
      : []),
    ...(activeNoteId
      ? [
          {
            label: 'Move note to folder…',
            icon: '→',
            run: () => {
              close();
              openDialog({ kind: 'moveNote', noteId: activeNoteId });
            },
          },
        ]
      : []),
    {
      label: 'New folder…',
      icon: '▤',
      run: () => {
        close();
        openDialog({ kind: 'newFolder', parent: '' });
      },
    },
    {
      label: 'Switch vault…',
      icon: '⇄',
      run: () => {
        close();
        openDialog({ kind: 'switchVault' });
      },
    },
    {
      label: graphOpen ? 'Close graph view' : 'Open graph view',
      icon: '⬡',
      run: () => {
        close();
        void toggleGraph();
      },
    },
    {
      label: 'Toggle metadata panel',
      icon: '≡',
      run: () => {
        close();
        toggleFrontmatterPanel();
      },
    },
    {
      label: 'Export vault to ZIP…',
      icon: '↓',
      run: () => {
        close();
        void exportVault();
      },
    },
    {
      label: 'Keyboard shortcuts',
      icon: '⌨',
      run: () => {
        close();
        toggleHelp();
      },
    },
  ];

  const totalItems = resultCount + actions.length;

  const navigate = (id: string, match?: string) => {
    close();
    // Scroll to the text that actually matched; a multi-word query may not occur verbatim.
    setPendingScrollTerm(match || null);
    void selectNote(id);
  };

  const openHit = (hit: (typeof noteResults)[number], query = debounced) =>
    navigate(hit.noteId, hit.snippet.match || query.trim());

  const runTagEntry = (entry: (typeof tagEntries)[number]) => {
    if (entry.note) return navigate(entry.note.id);
    // A tag row narrows the list to all notes carrying the tag.
    if (!selectedTags.includes(entry.tag)) toggleSelectedTag(entry.tag);
    setSearchQuery('');
    setDebounced('');
  };

  const runItem = (index: number, results: ReturnType<typeof resultsFor>, query: string) => {
    const hit = results.noteResults[index - results.noteStart];
    const tagEntry = results.tagEntries[index - results.tagStart];
    if (hit) openHit(hit, query);
    else if (tagEntry) runTagEntry(tagEntry);
    else actions[index - results.noteResults.length - results.tagEntries.length]?.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % totalItems);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => (i - 1 + totalItems) % totalItems);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Enter within the debounce delay acts on what was typed, not on the old list.
      if (searchQuery !== debounced) {
        setDebounced(searchQuery);
        runItem(0, resultsFor(searchQuery), searchQuery);
      } else {
        runItem(selectedIndex, { noteResults, tagEntries, tagStart, noteStart }, debounced);
      }
    } else if (e.key === 'Escape') {
      close();
    }
  };

  return (
    <>
      {/* Backdrop */}
      <div className="fixed inset-0 z-40 bg-black/50" onClick={close} />

      {/* Panel */}
      <div className="fixed z-50 top-[15vh] left-1/2 -translate-x-1/2 w-full max-w-2xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-xl shadow-2xl overflow-hidden flex flex-col">

        {/* Input */}
        <div className="flex items-center px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
          <span className="text-zinc-400 dark:text-zinc-500 mr-3 text-lg">🔍</span>
          <input
            ref={inputRef}
            type="text"
            data-testid="palette-input"
            placeholder="Search notes… (Ctrl+K)"
            className="flex-1 bg-transparent text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 outline-hidden text-sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          {searchQuery && (
            <button
              className="text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 ml-2 text-xs"
              onClick={() => setSearchQuery('')}
            >
              ✕
            </button>
          )}
          <kbd className="ml-3 text-xs text-zinc-400 dark:text-zinc-600 border border-zinc-300 dark:border-zinc-700 rounded-sm px-1 py-0.5">Esc</kbd>
        </div>

        {/* Tag filter chips */}
        {allTags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-4 py-2 border-b border-zinc-200 dark:border-zinc-800">
            {allTags.map((tag) => (
              <button
                key={tag}
                onClick={() => toggleSelectedTag(tag)}
                className={`text-xs px-2 py-0.5 rounded-full border transition-colors ${
                  selectedTags.includes(tag)
                    ? 'bg-accent/30 border-accent/60 text-zinc-900 dark:text-white'
                    : 'border-zinc-300 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200'
                }`}
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        {/* Results */}
        <div className="overflow-y-auto max-h-80">
          {resultCount === 0 && debounced.trim() && (
            <p className="px-4 py-6 text-center text-zinc-400 dark:text-zinc-500 text-sm">No notes found for "{debounced}"</p>
          )}

          {/* Full-text hits and tag hits stay apart; an exact tag name puts the tags first. */}
          <div className="flex flex-col">
              {noteResults.map((result, i) => {
                const note = notes.find((n) => n.id === result.noteId);
                const idx = noteStart + i;
                return (
                  <button
                    key={result.noteId}
                    className={`w-full text-left px-4 py-2.5 flex flex-col gap-0.5 transition-colors ${
                      idx === selectedIndex ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-100/50 dark:hover:bg-zinc-800/50'
                    }`}
                    onMouseDown={() => openHit(result)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <div className="flex items-center gap-2">
                      {note?.emoji && <span className="shrink-0">{note.emoji}</span>}
                      <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100 truncate">{result.title}</span>
                      {note && note.tags.length > 0 && (
                        <span className="text-xs text-zinc-400 dark:text-zinc-600 ml-auto shrink-0">{note.tags.join(', ')}</span>
                      )}
                    </div>
                    {(result.snippet.before || result.snippet.match) && (
                      <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate pl-0">
                        {result.snippet.before}
                        {result.snippet.match && <mark>{result.snippet.match}</mark>}
                        {result.snippet.after}
                      </p>
                    )}
                  </button>
                );
              })}

            {tagEntries.length > 0 && (
              <div data-testid="tag-results" className={tagStart === 0 ? 'order-first' : ''}>
                <p className="px-4 pt-2 pb-1 text-xs uppercase tracking-wider text-zinc-400 dark:text-zinc-500">Tags</p>
                {tagEntries.map((entry, i) => (
                  <TagResultRow
                    key={entry.key}
                    entry={entry}
                    selected={tagStart + i === selectedIndex}
                    onRun={() => runTagEntry(entry)}
                    onHover={() => setSelectedIndex(tagStart + i)}
                  />
                ))}
              </div>
            )}
          </div>

          {/* Divider + vault-wide actions */}
          {resultCount > 0 && <div className="border-t border-zinc-200 dark:border-zinc-800 my-1" />}
          {actions.map((action, i) => {
            const idx = resultCount + i;
            return (
              <button
                key={action.label}
                className={`w-full text-left px-4 py-2.5 flex items-center gap-3 transition-colors ${
                  idx === selectedIndex ? 'bg-zinc-100 dark:bg-zinc-800' : 'hover:bg-zinc-100/50 dark:hover:bg-zinc-800/50'
                }`}
                onMouseDown={action.run}
                onMouseEnter={() => setSelectedIndex(idx)}
              >
                <span className="text-zinc-400 dark:text-zinc-500">{action.icon}</span>
                <span className="text-sm text-zinc-700 dark:text-zinc-300">{action.label}</span>
              </button>
            );
          })}
        </div>

        {/* Footer hint */}
        <div className="px-4 py-2 border-t border-zinc-200 dark:border-zinc-800 flex items-center gap-3 text-xs text-zinc-400 dark:text-zinc-600">
          <span><kbd className="border border-zinc-300 dark:border-zinc-700 rounded-sm px-1">↑↓</kbd> navigate</span>
          <span><kbd className="border border-zinc-300 dark:border-zinc-700 rounded-sm px-1">↵</kbd> open</span>
          <span><kbd className="border border-zinc-300 dark:border-zinc-700 rounded-sm px-1">Esc</kbd> close</span>
        </div>
      </div>
    </>
  );
}
