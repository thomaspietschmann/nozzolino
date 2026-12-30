/**
 * Canonical keyboard shortcut and Markdown autoformat reference.
 * Drives the HelpOverlay component and mirrors the tables in docs/features.md.
 * Keep both in sync when adding new shortcuts.
 */

export interface ShortcutRow {
  keys: string[];
  description: string;
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

// Resolved at module load time — fine for both Electron (navigator.platform) and tests.
const isMac =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
export const MOD = isMac ? '⌘' : 'Ctrl';

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Global',
    rows: [
      { keys: [`${MOD}+K`], description: 'Open command palette / search' },
      { keys: [`${MOD}+N`], description: 'New note' },
      { keys: [`${MOD}+G`], description: 'Toggle graph view' },
      { keys: [`${MOD}+\\`], description: 'Show or hide the sidebar' },
      { keys: ['⌨ button'], description: 'Show keyboard shortcuts (this overlay)' },
      { keys: ['Esc'], description: 'Close overlay / deselect' },
    ],
  },
  {
    title: 'Editor — Formatting',
    rows: [
      { keys: [`${MOD}+B`], description: 'Bold' },
      { keys: [`${MOD}+I`], description: 'Italic' },
      { keys: [`${MOD}+\``], description: 'Inline code' },
      { keys: [`Shift+${MOD}+S`], description: 'Strikethrough' },
      { keys: [`${MOD}+1`], description: 'Heading 1' },
      { keys: [`${MOD}+2`], description: 'Heading 2' },
      { keys: [`${MOD}+3`], description: 'Heading 3' },
      { keys: [`${MOD}+0`], description: 'Paragraph (remove heading)' },
      { keys: [`${MOD}+>`], description: 'Blockquote' },
      { keys: [`${MOD}+[`], description: 'Lift out of a list or quote' },
      { keys: [`${MOD}+Z`], description: 'Undo' },
      { keys: [`Shift+${MOD}+Z`], description: 'Redo' },
    ],
  },
  {
    title: 'Editor — Lists & Blocks',
    rows: [
      { keys: ['Tab'], description: 'Indent list item' },
      { keys: ['Shift+Tab'], description: 'Outdent list item' },
      { keys: ['Enter'], description: 'New list item / split block' },
      { keys: ['Shift+Enter'], description: 'Exit code block' },
      { keys: ['Alt+↑'], description: 'Join with block above' },
      { keys: ['Alt+↓'], description: 'Join with block below' },
    ],
  },
  {
    title: 'Editor — Tables & Links',
    rows: [
      { keys: ['▦ button'], description: 'Insert a table at the cursor (also in the palette)' },
      { keys: ['| a | b | ↵'], description: 'Turn a typed row into a table' },
      { keys: ['Tab', 'Shift+Tab'], description: 'Next / previous cell' },
      { keys: ['Enter'], description: 'Next row' },
      { keys: ['Shift+Enter'], description: 'Line break inside a cell' },
      { keys: ['Drag handle'], description: 'Move a row or column; click to select it' },
      { keys: [`Shift+Alt+${MOD}+arrow`], description: 'Move the current row or column' },
      { keys: [`${MOD}+Click`], description: 'Open a link or linked file' },
    ],
  },
  {
    title: 'Markdown Autoformat',
    rows: [
      { keys: ['# ', '## ', '### '], description: 'Heading 1 / 2 / 3' },
      { keys: ['> '], description: 'Blockquote' },
      { keys: ['- ', '* ', '+ '], description: 'Bullet list' },
      { keys: ['1. '], description: 'Ordered list' },
      { keys: ['[ ] ', '[x] '], description: 'Task (inside a list item)' },
      { keys: ['``` '], description: 'Code block (add language after ```)' },
      { keys: ['---'], description: 'Horizontal rule' },
      { keys: ['**text**', '__text__'], description: 'Bold' },
      { keys: ['*text*', '_text_'], description: 'Italic' },
      { keys: ['`text`'], description: 'Inline code' },
      { keys: ['~~text~~'], description: 'Strikethrough' },
      { keys: ['[text](url)'], description: 'Link to a page or file' },
      { keys: ['[^1]', '[^1]: '], description: 'Footnote reference / definition' },
    ],
  },
  {
    title: 'Navigation & Wikilinks',
    rows: [
      { keys: ['[['], description: 'Link a note, with suggestions' },
      { keys: ['||'], description: 'Add a relationship type, inside or right behind a link' },
      { keys: ['⇄ button'], description: 'Add a relationship at the cursor (also in the palette)' },
      { keys: [`${MOD}+↵`], description: 'Create the missing note of the link in front of the cursor' },
      { keys: ['↑ ↓'], description: 'Navigate results in palette / autocomplete' },
      { keys: ['↵', 'Tab'], description: 'Confirm selection / open note' },
      { keys: ['Esc'], description: 'Close palette / autocomplete / overlay' },
    ],
  },
];
