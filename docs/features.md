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
11. [Export](#export)
12. [Import from Anytype](#import-from-anytype)
13. [Images](#images)
14. [Themes & accent colour](#themes--accent-colour)
15. [Keyboard shortcut reference](#keyboard-shortcut-reference)
16. [Markdown autoformat reference](#markdown-autoformat-reference)

---

## Getting started

When you first open the app, you are prompted to pick a **vault folder** — a plain directory on disk where all your notes will live as `.md` files. Notes are never stored in a proprietary database; you can open them in any text editor at any time.

If the folder already has contents, the app asks before it indexes them (once per folder). An empty vault shows only one hint: **Create your first note**. On the next start it reopens the last vault. To use another one, click the **vault name** at the top of the sidebar, or choose **Switch vault…** in the command palette.

---

## Notes — CRUD

### Creating a note

Ways to do it:
1. Press `Ctrl+N` / `⌘N`, or click the **`+`** button in the sidebar header.
2. Open the command palette (`Ctrl+K` / `⌘K`) and choose **New note** (or type a title and press Enter when "New note" is selected).
3. Right-click (or long-press) a folder in the folder tree and choose **New note here**.
4. Type `[[My New Note]]` in a note and click the red link. The app creates the note.

A new note is empty and starts in its title. Type the title and press **Enter** to continue in the text.

### Opening a note

Click it in the sidebar, or open it via the command palette (`Ctrl+K`).

### Renaming a note

Click the title above the text, edit it, and press **Enter** or click away. All `[[wikilinks]]` to the old title are rewritten. A title that is already taken is refused, so no note is overwritten.

### Deleting a note

Click **⋮** in the top bar and choose **Delete note**, or right-click (long-press) the note in the sidebar. The app asks first. There is no trash and no version history.

### Saving

Notes are saved one second after you stop typing, and when you leave the note or close the app. If saving fails, a red banner says why.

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
| `Ctrl/⌘+[` | Lift out of a list or quote |
| `Ctrl/⌘+Z` | Undo |
| `Shift+Ctrl/⌘+Z` | Redo |

Code blocks are highlighted for bash, java, rust, ruby, javascript, typescript and kotlin.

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

Type `[text](url)`, paste a URL over selected text, or drop a file from your file manager onto the note. **📎 → Link file…** in the note header lets you choose a file, also on Android. On the desktop, dropped files are linked with a relative path, not copied; dropped images are embedded. `Ctrl/⌘+click` (or a tap on Android) opens the link in your browser or in the default app for the file. The desktop app opens documents, pictures, audio and video of the vault directly. It asks before it opens any other type (HTML, scripts, programs, unknown types) and before files outside of the vault.

On Android, a file inside the vault gets a relative link, which works on all your devices. The link to any other file is an address that only this phone understands (`content://…`). Other devices show a message instead of opening it. The same happens if the file was moved or deleted. Android limits how many such files an app may remember: when about 100 are linked (480 from Android 11), the app asks you to copy the file into the vault instead. Relative links that lead out of the vault cannot be opened on Android, because the app has access to the vault folder only.

### Opening Markdown files from other apps

On Linux and Android you can open a `.md` file with Nozzolino from a file manager. If it belongs to a vault that the app knows, its note opens. If not, the desktop app offers to open its folder as a vault. Android gives the app access to this one file only, so there the app offers to copy it into the open vault as a new note. The file itself is not changed.

### Markdown at the cursor

The Markdown characters are hidden, except where the cursor is: `**`, `*`, `` ` `` and `~~` around the text, the address of a link, `##` in front of a heading, `>` in front of a quote and the bullet of a list item. They only show how the text is stored. To change them, use the shortcuts or type the pattern. Numbers and checkboxes of lists stay as they are.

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

- **Search** — type to search titles and note text. It finds exact parts of words, ignores upper and lower case, and does not guess (no fuzzy search). Several words must occur exactly like that, one after the other. Title hits come first. The result shows the text around the match. In the opened note the hit is marked until you type or move the cursor.
- **Find a tag** — type a tag name to see the tag and its notes.
- **Filter by tag** — tap a tag chip below the search bar to narrow results to notes with that tag.
- **Navigate** — use `↑`/`↓` to move through results, `Enter` to open, `Esc` to close.
- **Actions** — at the bottom of the palette you'll find vault-wide actions:
  - **New note** — creates a note (uses the current search text as the title).
  - **Add relationship…**, **Insert table**, **Insert image…** and **Link file…** — for the open note.
  - **Move note to folder…**, **New folder…**, **Switch vault…**
  - **Open / close graph view**
  - **Toggle metadata panel** — opens/closes the frontmatter & backlinks panel.
  - **Export vault to ZIP…** — exports all notes and attachments as a ZIP archive. On Android the system asks where to save it.
  - **Keyboard shortcuts** — opens the shortcut overlay.

---

## Graph view

Press **`Ctrl+G`** (`⌘G`) or click **⬡** to open or close the graph. It starts with the current note and its direct neighbours. Without an open note it shows the whole vault. Nodes show the note's emoji, or else the first letter of its title. Arrows carry the relationship type (in the full view only when zoomed in).

- **Pan** — drag the canvas.
- **Zoom** — scroll wheel, pinch, or the **+** / **−** / **⊡** buttons.
- **Click a node** — adds its neighbours and shows the note next to the graph (on a phone below it), together with its outgoing and incoming links. You can edit the note there. **Open note** closes the graph.
- **Depth** — **−** and **+** next to "Depth" show fewer or more steps of neighbours. On a phone, pinching far out or far in does the same.
- **Full graph / Neighbours** — switches between the whole vault and the neighbourhood.
- **Relationship types** — click the chips, or type in the field and press `Enter`. `Esc` in the field clears the filter.

The layout is computed anew each time, so positions change.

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

The sidebar is hidden while you write. Open or hide it with the **☰** button or `Ctrl+\` / `⌘\` (the key next to Enter on many non-US keyboards). On Android you can also swipe from the left edge.

Android's **Back** closes what is open on top of the note: a dialog, a menu, the sidebar, the graph. If nothing is open, it leaves the app.

At its top you can filter all notes by title and tag. Click **A–Z** for the **folder tree**, where notes inside subfolders of your vault appear nested under their folder.

- Click a **folder name** to expand/collapse it.
- Click a **note** to open it.
- **Keyboard navigation** inside the tree: use `↑`/`↓` to move focus, `Enter` to open, `←`/`→` to collapse/expand folders.
- **+ New folder**, or **New folder here…** in the menu of a folder, creates a folder.
- **Move to folder…** in the menu of a note moves it together with its attachments. Links are updated, and an existing note is never overwritten.
- Folders cannot be renamed or deleted in the app. Use your file manager.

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
- **Server** — enter the server **URL** and **token**, then **Save**. **Test** checks both. The app syncs when
  it starts, about two seconds after each save, as soon as the network is back, and every 60 seconds
  to pick up changes from other devices. To sync by hand, click the status dot → **Sync now**, or pull
  down the note list or a note on a touch screen.
  When both sides changed the same note, it falls back to the same conflict-resolution flow as Syncthing.
  If a sync would delete most of your notes (for example because the server volume is not mounted),
  it stops and asks first: you can restore the files or confirm the deletion.
- **None** — no sync.

The settings belong to the open vault, so two vaults never mix through one server. A folder opened as
a vault for the first time does not sync with a server until you set one up for it. (Older versions had one setting for all vaults. It was given to the vault used last; set up the others again.)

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

The server is one small container for a single user. `SYNC_TOKEN` is required: without it,
or with less than 32 characters, the server does not start. Use a random value
(`openssl rand -hex 32`). If your old token is shorter, change it on the server and in every app.

After a release the image is on GHCR (or build it with `docker build -t notes-sync-server ./server`):

```bash
docker run -d --restart unless-stopped \
  --user "$(id -u):$(id -g)" \
  -e SYNC_TOKEN=your-token \
  -p 127.0.0.1:8080:8080 \
  -v /path/to/server-vault:/data \
  ghcr.io/<owner>/<repo>-server:latest
```

With `--user` the files belong to you, so that you or Syncthing can edit them too. The folder must
belong to you before the first start. Without `--user` the server runs as `node` (id 1000). A folder
or volume from an older version belongs to root then: change its owner, or the server stops at the
start and says so. Symbolic links in the folder are not followed.

Put **HTTPS** in front of it with a reverse proxy (Caddy, nginx). The server itself speaks
plain HTTP. In the app, set **Server**, URL = your `https://` address, token = `SYNC_TOKEN`.

- Without HTTPS, use the server only inside a VPN such as WireGuard (which encrypts the traffic) or
  a network you trust. Start the container with the VPN address, e.g. `-p 10.0.0.2:8080:8080`.
- The Android app accepts `http://` only for private addresses: `10.x`, `172.16-31.x`, `192.168.x`,
  `100.64-127.x` (Tailscale), private IPv6, names without a dot (`nas`), and names that end in
  `.local`, `.lan`, `.internal` or `.home.arpa`. It never accepts self-signed certificates or private certificate authorities.
- The desktop app accepts every `http://` address and shows a warning.
- Over `http://` both apps ask the server to prove that it knows the token before they send it. In a
  foreign network another device could have the address of your server. Older servers cannot answer
  that: update the server together with the apps.
- Files larger than 50 MB are rejected by the server.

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

When the same note is edited on two devices between syncs, a conflict file (`.sync-conflict-…`) appears in the vault. The app detects this and shows a **conflict banner** above the editor. Tap the banner to see both versions side by side, edit the merged result, and click **"Mark as resolved"**.

The merge view covers only the note area. You can look at other notes in between; your merge text is kept until the conflict is resolved, also across a restart. If a newer version of the note arrives while you are merging, the app says so and keeps that version as another conflict.

**On a single device** — the app never creates false conflicts. Your own autosave writes are tracked internally and never trigger the conflict flow.

---

## Export

**Export vault to ZIP…** (command palette or **⚙**) packs all notes, attachments and folders. Hidden files and `.tmp` files are left out, and the archive does not contain itself. On Android the system asks where to save it.

---

## Import from Anytype

Migrate an existing Anytype vault. Export your Anytype space as **Markdown** (a `.zip`), then in the app:

1. Open **⚙ Settings → "↑ Import from Anytype…"**.
2. Choose the exported `.zip`. A **preview** shows how many notes, tags and links will be imported.
3. Click **Import** to write the notes into your vault.

The importer maps the Anytype **Tag** relation to tags and internal links to `[[wikilinks]]`. Attachments are
copied into `files/`. Existing notes and files are never overwritten. See
[anytype-import.md](anytype-import.md). Import works on desktop and Android.

---

## Images

Paste an image, drop it onto the note, or choose one with **📎 → Insert image…** (on Android from your photos). The app saves it as a file in a sibling folder named after the note and inserts a Markdown `![](note-name/image.png)` link relative to the note. Renaming or moving the note takes the folder along and updates the links.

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
| `Ctrl/⌘+N` | New note |
| `Ctrl/⌘+G` | Toggle graph view |
| `Ctrl/⌘+\` | Show or hide the sidebar |
| `Ctrl/⌘+↵` | Create the missing note of the link before the cursor |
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
| `Ctrl/⌘+[` | Lift out of a list or quote |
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
