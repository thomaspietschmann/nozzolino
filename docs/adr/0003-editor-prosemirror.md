# ADR-0003: Editor Engine — ProseMirror

- **Date:** 2026-06-22
- **Status:** Accepted
- **Source:** `technical-guidelines.md` §3 (Authoritative)
- **Resolves conflict:** See `source-reconciliation.md` — Conflict 4 (language count)

---

## Context

The editor is the most complex component. Key requirements that constrain the choice:

1. WYSIWYG with Typora-style cursor reveal — raw Markdown syntax is hidden everywhere
   except at the cursor position. This requires precise, programmable decoration control.
2. Custom `[[Title||TYPE]]` inline node for wiki-links with relationship types — not
   representable as a plain Markdown construct.
3. Visual table editing with drag-and-drop row/column reordering.
4. Syntax highlighting in code blocks without DOM mutation.
5. The implementation must be TypeScript-native and share cleanly with the Capacitor
   mobile build (same React tree).

---

## Decision

**Editor engine: ProseMirror** (`prosemirror-state`, `prosemirror-view`, `prosemirror-model`,
`prosemirror-markdown`, `prosemirror-inputrules`, `prosemirror-keymap`, `prosemirror-history`,
`prosemirror-tables`).

### Schema

| Node / Mark | Notes |
|---|---|
| Standard block nodes | `doc`, `paragraph`, `heading` (1–6), `blockquote`, `code_block` (with `language` attr), `horizontal_rule`, `hard_break` |
| List nodes | `ordered_list`, `bullet_list`, `list_item` |
| Table nodes | `table`, `table_row`, `table_cell`, `table_header` (from `prosemirror-tables`) |
| `image` | `src`, `alt`, `title` attrs; `src` is relative to the note's folder |
| `wiki_link` | Custom inline node. Attrs: `target` (note title string), `rel_type` (relationship type string or null) |
| Marks | `em`, `strong`, `code`, `link`, `strikethrough` |

### Custom plugins

| Plugin | Purpose |
|---|---|
| `cursorReveal` | Shows raw syntax at the cursor position only: marks, links, headings, quotes, bullets. Decorations and CSS, not text: the syntax cannot be edited, and numbers and checkboxes stay |
| `wikilinkAutocomplete` | Suggestions for note titles after `[[` and relationship types after `\|\|` |
| `wikilink` | Marks links to missing notes and offers to create them |
| `syntaxHighlight` | `highlight.js` decorations in code blocks (no DOM mutation) |
| `tables`, `tableControls` | Table shape, toolbar and drag handles for rows and columns |
| `images` | Image paste into the note's folder, image display |
| `links`, `tasks`, `inputRules`, `keymaps` | Links and file drop, task checkboxes, Markdown shortcuts |

The quick-peek overlay is a React component in `packages/ui`.

### Syntax highlight languages

Exactly **7** registered languages: `bash`, `java`, `rust`, `ruby`, `javascript`, `typescript`, `kotlin`.
Code blocks without a language, or with another one, are not highlighted.
(Note: `action-items.md` counted 8 by treating auto-detect as a language. This is incorrect —
see `source-reconciliation.md` Conflict 4.)

### Markdown round-trip

- Parse: a private `markdown-it` instance with extra rules (wiki-links, tables, strikethrough,
  tasks, footnotes) feeding a `prosemirror-markdown` `MarkdownParser`.
- Serialize: blocks that were not edited are written back exactly as they were read. Edited blocks
  are written by a `MarkdownSerializer`, which may normalise their style (for example reference
  links become inline links).

---

## Alternatives Rejected

**TipTap:** A ProseMirror wrapper explicitly rejected. It adds a React abstraction layer
that fights the decoration model needed for cursor-reveal. The `wiki_link` node requires
direct schema control that TipTap's extension API does not expose cleanly.

**Quill:** No programmable decoration API. Cannot implement cursor-reveal without hacks.
No `wiki_link` node concept.

**Milkdown:** Markdown-first, opinionated schema. The `[[Title||TYPE]]` syntax would require
overriding so much of the default schema that starting from ProseMirror directly is simpler.

**CodeMirror:** Text editor, not a rich-text editor. Would require building WYSIWYG rendering
from scratch. Wrong tool for this problem.

---

## Consequences

- ProseMirror has a steep learning curve and verbose API. The `packages/editor` package will
  be complex. This is accepted — the alternatives do not meet the requirements.
- The `wiki_link` inline node means the `.md` files, when opened in other editors, will show
  `[[Title||TYPE]]` as raw text (not rendered). This is acceptable: wikilink syntax is greppable
  and readable as-is. See [ADR-0011](0011-wikilink-relationship-syntax.md).
- ProseMirror is maintained but not actively developed (stable API, infrequent releases).
  This is a feature, not a bug, for a long-lived personal tool.
