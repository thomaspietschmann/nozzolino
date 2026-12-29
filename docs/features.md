# Feature Guide

This guide covers everything the notes app can do, how to use it, and all keyboard shortcuts.

---

## Contents

1. [Getting started](#getting-started)
2. [Notes — CRUD](#notes--crud)
3. [Markdown editing](#markdown-editing)
4. [Wikilinks](#wikilinks)
5. [Command palette](#command-palette)
6. [Graph view](#graph-view)
7. [Tags & metadata](#tags--metadata)
8. [File tree & navigation](#file-tree--navigation)
9. [Month view](#month-view)
10. [Sync & conflicts](#sync--conflicts)
11. [Image paste](#image-paste)
12. [Themes & accent colour](#themes--accent-colour)
13. [Keyboard shortcut reference](#keyboard-shortcut-reference)
14. [Markdown autoformat reference](#markdown-autoformat-reference)

---

## Getting started

When you first open the app, you are prompted to pick a **vault folder** — a plain directory on disk where all your notes will live as `.md` files. Notes are never stored in a proprietary database; you can open them in any text editor at any time.

If the folder already has contents, the app asks before it indexes them. On the next start it reopens the last vault. To use another one, click the **vault name** at the top of the sidebar, or choose **Switch vault…** in the command palette.

---

## Notes — CRUD

### Creating a note

Ways to do it:
1. Press `Ctrl+N` / `⌘N`, or click the **`+`** button in the sidebar header.
2. Open the command palette (`Ctrl+K` / `⌘K`) and choose **New note** (or type a title and press Enter when "New note" is selected).
3. Right-click (or long-press) a folder in the folder tree and choose **New note here**.
4. Type `[[My New Note]]` anywhere in an existing note and click the unresolved link — the app creates the note for you.

A new note is empty and starts in its title. Type the title and press **Enter** to continue in the text.

### Opening a note

Click it in the sidebar, or open it via the command palette (`Ctrl+K`).

### Renaming a note

Click the note's title in the top header bar of the editor, edit it, and press **Enter** or click away. All `[[wikilinks]]` pointing to the old title are automatically rewritten.

### Deleting a note

Click the **⋯** menu in the note header and choose **Delete**.

---

## Markdown editing

The editor is a rich **Markdown editor powered by ProseMirror** — it renders Markdown visually while you type, and stores everything as standard `.md` files on disk.

### Formatting shortcuts

All shortcuts use **`Ctrl`** on Linux/Windows and **`⌘`** on macOS.

| Shortcut | Effect |
|---|---|
| `Ctrl/⌘+B` | Bold |
| `Ctrl/⌘+I` | Italic |
| `Ctrl/⌘+`` ` `` ` | Inline code |
| `Shift+Ctrl/⌘+S` | Strikethrough |
| `Ctrl/⌘+1` | Heading 1 |
| `Ctrl/⌘+2` | Heading 2 |
| `Ctrl/⌘+3` | Heading 3 |
| `Ctrl/⌘+0` | Paragraph (remove heading) |
| `Ctrl/⌘+>` | Blockquote |
| `Ctrl/⌘+Z` | Undo |
| `Shift+Ctrl/⌘+Z` | Redo |

### List shortcuts

| Shortcut | Effect |
|---|---|
| `Tab` | Indent list item |
| `Shift+Tab` | Outdent list item |
| `Enter` | New list item / split block |
| `Shift+Enter` | Exit code block |
| `Alt+↑` | Join with block above |
| `Alt+↓` | Join with block below |

### Markdown autoformat

Type these patterns at the **start of a line** (or inline) and they convert automatically:

| Pattern | Result |
|---|---|
| `# ` `## ` `### ` | Heading 1 / 2 / 3 |
| `> ` | Blockquote |
| `- ` or `* ` or `+ ` | Bullet list item |
| `1. ` | Ordered list item |
| `[ ] ` or `[x] ` (inside a list item) | Task with a checkbox |
| ```` ``` ```` (+ optional language) | Code block |
| `---` | Horizontal rule |
| `**text**` or `__text__` | Bold |
| `*text*` or `_text_` | Italic |
| `` `text` `` | Inline code |
| `~~text~~` | Strikethrough |
| `[text](url)` | Link to a page or file |
| `[^1]` and `[^1]: ` | Footnote reference / definition |

### Tables

Insert a table with the **▦** button in the note header, with **Insert table** in the command palette, or by typing the header row (`| Name | Age |`) and pressing `Enter`.

While the cursor is in a table, a toolbar above it adds and removes rows and columns and sets the column alignment. Drag the handles at the left and top edge to reorder rows and columns; click a handle to select the whole row or column.

| Shortcut | Effect |
|---|---|
| `Tab` / `Shift+Tab` | Next / previous cell (a new row is added after the last cell) |
| `Enter` | Next row |
| `Shift+Enter` | Line break inside the cell |
| `Shift+Alt+Ctrl/⌘+arrow` | Move the current row or column |

### Links to files and web pages

Type `[text](url)`, paste a URL over selected text, or drop a file from your file manager onto the note. Dropped files are linked with a relative path, not copied; dropped images are embedded. `Ctrl/⌘+click` (or a tap on Android) opens the link in your browser or in the default app for the file. The app asks before it opens files outside of the vault.

### What happens to Markdown written elsewhere

Blocks you do not edit are saved exactly as they were. Syntax without a visual form, such as HTML blocks, is shown as source text and kept unchanged.

---

## Wikilinks

Type `[[` anywhere in the editor to open the **wikilink autocomplete**. Start typing a note title to filter results; press `Enter` or `Tab`, or click a result, to insert the link.

Add `||` to name the relationship: `[[Acme||client of]]`. Types used anywhere in the vault are suggested, and any new text becomes a new type. `||` right behind an existing link adds a type to it. **Add relationship…** in the command palette and the **⇄** button above the editor ask for the note and the type and insert the link at the cursor.

- **Resolved link** (note exists) — hover over it (long-press on a phone) to read the whole note in a preview, click anywhere else to close it; **click it to open the linked note**.
- **Unresolved link** (note does not exist yet) — shown in red. Right after you typed it, a warning offers **Create note** (`Ctrl+Enter` / `⌘Enter`), which creates the note while you keep writing. Hovering or long-pressing the link offers the same. Click the link to create the note and open it.

All wikilinks are stored as plain Markdown `[[Title]]` syntax, compatible with Obsidian, Logseq, and other tools.

### Backlinks

Open the **metadata panel** via the command palette (`Ctrl+K` → "Toggle metadata panel") to see a list of all notes that link *to* the current note ("Referenced by N notes").

---

## Command palette

Press **`Ctrl+K`** (`⌘K`) to open the command palette at any time.

- **Search** — type to full-text search across all notes. Results rank by relevance.
- **Filter by tag** — tap a tag chip below the search bar to narrow results to notes with that tag.
- **Navigate** — use `↑`/`↓` to move through results, `Enter` to open, `Esc` to close.
- **Actions** — at the bottom of the palette you'll find vault-wide actions:
  - **New note** — creates a note (uses the current search text as the title).
  - **Toggle metadata panel** — opens/closes the frontmatter & backlinks panel.
  - **Export vault to ZIP…** — exports all notes and attachments as a ZIP archive. On Android the system asks where to save it.
  - **Keyboard shortcuts** — opens the shortcut overlay.

---

## Graph view

Press **`Ctrl+G`** (`⌘G`) to toggle the **graph view** for the current note. The graph shows all notes and their wikilink relationships, with the active note highlighted.

- **Pan** — click and drag the canvas.
- **Zoom** — scroll wheel or pinch.
- **Click a node** — opens that note.

Press `Ctrl+G` again (or `Esc`) to return to the editor.

---

## Tags & metadata

Each note has an optional YAML frontmatter block with `id`, `created`, `modified`, `tags`, and optional `emoji` fields.

### Adding tags

1. Open the metadata panel: `Ctrl+K` → "Toggle metadata panel".
2. Type in the **"Add tag…"** input and press `Enter`.
3. To remove a tag, click **×** next to it.

Tags appear in the sidebar and in the command palette as filter chips so you can narrow the results. Above ten tags the panel shows a small hint; you can still add more.

### Setting an emoji

Click the smiley next to the note's title, or in the metadata panel, and choose or type an emoji. **Remove emoji** takes it away again.

---

## File tree & navigation

The sidebar is hidden while you write. Open or hide it with the **☰** button or `Ctrl+\` / `⌘\` (the key next to Enter on many non-US keyboards).

At its top you can filter all notes by title and tag. Click **A–Z** for the **folder tree**, where notes inside subfolders of your vault appear nested under their folder.

- Click a **folder name** to expand/collapse it.
- Click a **note** to open it.
- **Keyboard navigation** inside the tree: use `↑`/`↓` to move focus, `Enter` to open, `←`/`→` to collapse/expand folders.
- **+ New folder**, or **New folder here…** in the menu of a folder, creates a folder.
- **Move to folder…** in the menu of a note moves it together with its attachments. Links are updated, and an existing note is never overwritten.

---

## Month view

By default the sidebar shows the **month browser** — notes grouped by the month they were last modified.

Click **A–Z** to switch to the folder tree and **📅** to switch back. The app remembers your choice.

---

## Sync & conflicts

The app supports two sync mechanisms (choose under **Settings → Sync**):

1. **Syncthing** (default) — point Syncthing (or any file-sync tool) at your vault folder. No app config required.
2. **Bundled server** — a self-hosted sync server you run yourself (see below).

### Sync modes (Settings → Sync)

Open the sidebar **⚙ Settings** panel → **Sync** and pick a mode:

- **Syncthing** — the app only watches files and resolves conflicts; transport is handled externally.
- **Server** — enter the server **URL** and **token**, then **Test** the connection. The app syncs when
  it starts, about two seconds after each save, as soon as the network is back, and every 60 seconds
  to pick up changes from other devices. To sync by hand, click the status dot → **Sync now**, or pull
  down the note list or a note on a touch screen.
  When both sides changed the same note, it falls back to the same conflict-resolution flow as Syncthing.
  If a sync would delete most of your notes (for example because the server volume is not mounted),
  it stops and asks first: you can restore the files or confirm the deletion.
- **None** — no sync.

The settings belong to the open vault, so two vaults never mix through one server. A folder opened as
a vault for the first time does not sync with a server until you set one up for it.

#### Background sync on Android (server mode)

The app syncs when you leave it, then about every 5 minutes in the background, and again the moment
you open it. Android has the last word on the background part:

- While the phone lies idle (Doze), Android bundles background work into rare windows, so a sync can
  be hours late. The same goes for apps you rarely open and for battery saver.
- A permanently running service would not help: Android 15 and newer stop it after 6 hours per day,
  and Doze cuts its network access, too.
- Notes that changed on both sides wait until you open the app, which then shows the conflict.
- If most of the vault seems to be missing on one side, nothing is deleted. A notification asks you
  to open the app, where you decide.

So notes can be out of date for the first moment after opening the app. The status dot is yellow until
that first sync has finished. With Syncthing, background sync is Syncthing's job.

### Running the bundled sync server

The server is a small self-hosted container (single user). Run it on a home server or VPS:

```bash
docker run -d \
  -e SYNC_TOKEN=your-secret-token \
  -p 8080:8080 \
  -v /path/to/your/vault:/data \
  ghcr.io/<owner>/notes-app-server:latest
```

Put HTTPS in front of it with a reverse proxy (Caddy/nginx); the Android app does not connect to
plain `http://` addresses. Then in the app set **Sync → Server**,
URL = your server URL, token = `SYNC_TOKEN`.

### Sync status dot

The dot in the top right corner of every screen shows the sync status. Click it for details: the reason
of an error, the time of the last complete sync (server mode) and the list of open conflicts.

| Colour | Meaning |
|---|---|
| 🟢 Green | Everything is synced (server mode only) |
| 🟡 Yellow | Syncing, or a change is waiting to be synced |
| 🔴 Red (solid) | Error: open conflict, server unreachable, token rejected, or a note could not be saved |
| 🔴 Red (ring) | No network connection |
| ⚪ Grey | The app does not sync: Syncthing does it, or sync is off |

With Syncthing the dot is never green, because the app cannot see how far Syncthing is.

### Conflicts

When the same note is edited on two devices between syncs, a conflict file (`.sync-conflict-…`) appears in the vault. The app detects this and shows a **conflict banner** above the editor. Click **"Review versions"** to see both versions side by side, edit the merged result, and click **"Mark as resolved"**.

The merge view covers only the note area. You can look at other notes in between; your merge text is kept until the conflict is resolved, also across a restart. If a newer version of the note arrives while you are merging, the app says so and keeps that version as another conflict.

**On a single device** — the app never creates false conflicts. Your own autosave writes are tracked internally and never trigger the conflict flow.

---

## Import from Anytype

Migrate an existing Anytype vault. Export your Anytype space as **Markdown** (a `.zip`), then in the app:

1. Open **⚙ Settings → "↑ Import from Anytype…"**.
2. Choose the exported `.zip`. A **preview** shows how many notes, tags and links will be imported.
3. Click **Import** to write the notes into your vault.

The importer maps Anytype **relations → tags** and **internal links → `[[wikilinks]]`**. Attachments are
counted in the preview but not copied in this version. Import currently runs on desktop.

---

## Image paste

Paste an image (from clipboard) directly into the editor. The app saves it as a file in a sibling folder named after the note and inserts a Markdown `![](note-name/image.png)` link relative to the note. Renaming the note renames the folder and updates the links.

---

## Themes & accent colour

Click the **⚙** button in the sidebar header to open settings.

- **Theme** — switch between **Dark** (default) and **Light** mode.
- **Accent colour** — pick one of several accent colours. Magenta is the default. The accent is used for links, active states, and the progress ring.

---

## Keyboard shortcut reference

Full reference. Modifier key: **`Ctrl`** on Linux/Windows, **`⌘`** on macOS.

### Global

| Shortcut | Action |
|---|---|
| `Ctrl/⌘+K` | Open command palette / search |
| `Ctrl/⌘+G` | Toggle graph view |
| `⌨` button | Open keyboard shortcut overlay |
| `Esc` | Close overlay / deselect |

### Editor — Formatting

| Shortcut | Action |
|---|---|
| `Ctrl/⌘+B` | Bold |
| `Ctrl/⌘+I` | Italic |
| `Ctrl/⌘+`` ` `` ` | Inline code |
| `Shift+Ctrl/⌘+S` | Strikethrough |
| `Ctrl/⌘+1` | Heading 1 |
| `Ctrl/⌘+2` | Heading 2 |
| `Ctrl/⌘+3` | Heading 3 |
| `Ctrl/⌘+0` | Paragraph (remove heading) |
| `Ctrl/⌘+>` | Blockquote |
| `Ctrl/⌘+Z` | Undo |
| `Shift+Ctrl/⌘+Z` | Redo |

### Editor — Lists & Blocks

| Shortcut | Action |
|---|---|
| `Tab` | Indent list item |
| `Shift+Tab` | Outdent list item |
| `Enter` | New list item / split block |
| `Shift+Enter` | Exit code block |
| `Alt+↑` | Join with block above |
| `Alt+↓` | Join with block below |

---

## Markdown autoformat reference

Type these triggers at the start of a line (or inline) and the editor converts them automatically.

| Trigger | Result |
|---|---|
| `# ` | Heading 1 |
| `## ` | Heading 2 |
| `### ` | Heading 3 |
| `> ` | Blockquote |
| `- ` or `* ` or `+ ` | Bullet list item |
| `1. ` | Ordered list item |
| `[ ] ` or `[x] ` (inside a list item) | Task with a checkbox |
| ```` ``` ```` | Code block (add language after, e.g. ```` ```js ````) |
| `---` | Horizontal rule |
| `**text**` or `__text__` | Bold |
| `*text*` or `_text_` | Italic |
| `` `text` `` | Inline code |
| `~~text~~` | Strikethrough |
