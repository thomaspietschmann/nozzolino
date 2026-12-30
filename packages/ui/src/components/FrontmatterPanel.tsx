import React, { useState, useEffect } from 'react';
import { TAG_SOFT_CAP } from '@notes-app/common';
import type { NoteRecord } from '@notes-app/common';
import { useStore } from '../store.js';
import { ipc } from '../ipc.js';
import { EmojiPicker } from './EmojiPicker.js';

interface FrontmatterPanelProps {
  noteId: string;
}

export function FrontmatterPanel({ noteId }: FrontmatterPanelProps) {
  const note = useStore((s) => s.notes.find((n) => n.id === noteId));
  const { selectNote, setTags } = useStore();
  const [loaded, setLoaded] = useState<{ noteId: string; backlinks: NoteRecord[] } | null>(null);
  // Never show the links of the previous note while those of this one load.
  const backlinks = loaded?.noteId === noteId ? loaded.backlinks : [];
  const [newTag, setNewTag] = useState('');

  useEffect(() => {
    let current = true;
    const show = (backlinks: NoteRecord[]) => {
      if (current) setLoaded({ noteId, backlinks });
    };
    ipc.getBacklinks(noteId).then(show).catch(() => show([]));
    return () => {
      current = false;
    };
  }, [noteId]);

  if (!note) return null;

  function handleAddTag(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return;
    const tag = newTag.trim();
    if (!tag || note!.tags.includes(tag)) {
      setNewTag('');
      return;
    }
    void setTags(noteId, [...note!.tags, tag]);
    setNewTag('');
  }

  function handleRemoveTag(tag: string) {
    void setTags(noteId, note!.tags.filter((t) => t !== tag));
  }

  function fmt(d: Date | undefined): string {
    if (!d) return '—';
    return (d instanceof Date ? d : new Date(d)).toLocaleString();
  }

  return (
    <aside className="w-64 shrink-0 border-l border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-4 overflow-y-auto text-sm">
      <h3 className="font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider text-xs mb-3">
        Frontmatter
      </h3>

      <div className="space-y-4">
        {/* UUID */}
        <div>
          <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">ID</dt>
          <dd className="font-mono text-xs text-zinc-500 dark:text-zinc-400 break-all">{note.id}</dd>
        </div>

        {/* Emoji */}
        <div>
          <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">Emoji</dt>
          <dd><EmojiPicker noteId={noteId} className="text-xl" /></dd>
        </div>

        {/* Tags */}
        <div>
          <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">Tags</dt>
          <dd className="flex flex-wrap gap-1">
            {note.tags.map((tag) => (
              <span
                key={tag}
                className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 text-xs"
              >
                {tag}
                <button
                  onClick={() => handleRemoveTag(tag)}
                  className="text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-200 leading-none"
                  aria-label={`Remove tag ${tag}`}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              value={newTag}
              onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={handleAddTag}
              placeholder="Add tag…"
              className="px-2 py-0.5 rounded-full bg-zinc-200 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 text-xs outline-hidden w-24 placeholder-zinc-500 dark:placeholder-zinc-600"
            />
          </dd>
          {note.tags.length > TAG_SOFT_CAP && (
            <p data-testid="tag-hint" className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">
              {note.tags.length} tags. Up to {TAG_SOFT_CAP} are easier to keep track of.
            </p>
          )}
        </div>

        {/* Outlinks */}
        {note.outlinks.length > 0 && (
          <div>
            <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">
              Links to ({note.outlinks.length})
            </dt>
            <dd className="space-y-1">
              {note.outlinks.map((link, i) => (
                <div key={i} className="text-xs text-accent">
                  {link.targetTitle}
                  {link.relationshipType && (
                    <span className="text-zinc-500 ml-1">({link.relationshipType})</span>
                  )}
                </div>
              ))}
            </dd>
          </div>
        )}

        {/* Backlinks */}
        {backlinks.length > 0 && (
          <div>
            <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">
              Referenced by ({backlinks.length})
            </dt>
            <dd className="space-y-1">
              {backlinks.map((bl) => (
                <button
                  key={bl.id}
                  onClick={() => void selectNote(bl.id)}
                  className="block w-full text-left text-xs text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white truncate"
                >
                  {bl.emoji && <span className="mr-1">{bl.emoji}</span>}
                  {bl.title}
                </button>
              ))}
            </dd>
          </div>
        )}

        {/* Dates */}
        <div>
          <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">Created</dt>
          <dd className="text-xs text-zinc-500 dark:text-zinc-400">{fmt(note.created)}</dd>
        </div>
        <div>
          <dt className="text-zinc-400 dark:text-zinc-500 text-xs mb-1">Modified</dt>
          <dd className="text-xs text-zinc-500 dark:text-zinc-400">{fmt(note.modified)}</dd>
        </div>
      </div>
    </aside>
  );
}
