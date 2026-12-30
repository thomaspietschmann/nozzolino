import { useState } from 'react';
import { useStore } from '../store.js';
import { Dialog, SECONDARY_BUTTON } from './Dialog.js';

const SUGGESTIONS = [
  '📝', '📌', '⭐', '💡', '🔥', '✅', '❓', '⚠️', '📅', '📖', '📚', '🎯',
  '🏠', '💼', '🛠️', '💻', '🖥️', '🔒', '🧪', '📈', '💰', '🧾', '📦', '🚀',
  '👤', '👥', '🤝', '❤️', '🎉', '🎵', '🎬', '🎮', '🍳', '☕', '🏃', '🩺',
  '✈️', '🚲', '🌍', '🌱', '🐈', '🐕', '☀️', '🌙',
];

/** The first emoji in a text, e.g. from the keyboard's emoji picker; null if there is none. */
export function firstEmoji(text: string): string | null {
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    // Digits count as emoji characters only in keycaps such as 1️⃣.
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(segment)) return segment;
  }
  return null;
}

/** Shows the emoji of a note and lets the user set or remove it. */
export function EmojiPicker({ noteId, className = '' }: { noteId: string; className?: string }) {
  const emoji = useStore((s) => s.notes.find((n) => n.id === noteId)?.emoji ?? null);
  const setEmoji = useStore((s) => s.setEmoji);
  const [open, setOpen] = useState(false);

  const choose = (value: string | null) => {
    setOpen(false);
    if (value !== emoji) void setEmoji(noteId, value);
  };

  return (
    <>
      <button
        aria-label={emoji ? `Change emoji ${emoji}` : 'Add emoji'}
        title={emoji ? 'Change emoji' : 'Add emoji'}
        onClick={() => setOpen(true)}
        className={`shrink-0 leading-none rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${className} ${
          emoji ? '' : 'opacity-30 grayscale hover:opacity-70'
        }`}
      >
        {emoji ?? '🙂'}
      </button>
      {open && (
        <Dialog title="Emoji" onClose={() => setOpen(false)}>
          <input
            autoFocus
            placeholder="Type or paste an emoji…"
            onChange={(e) => {
              const typed = firstEmoji(e.target.value);
              if (typed) choose(typed);
            }}
            className="w-full px-2 py-1.5 rounded-sm bg-zinc-200 dark:bg-zinc-800 outline-hidden focus:ring-1 ring-accent"
          />
          <div className="grid grid-cols-8 gap-1 overflow-y-auto min-h-0">
            {SUGGESTIONS.map((suggestion) => (
              <button
                key={suggestion}
                aria-label={suggestion}
                onClick={() => choose(suggestion)}
                className="p-1 text-xl leading-none rounded-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
              >
                {suggestion}
              </button>
            ))}
          </div>
          {emoji && (
            <button className={SECONDARY_BUTTON} onClick={() => choose(null)}>Remove emoji</button>
          )}
        </Dialog>
      )}
    </>
  );
}
