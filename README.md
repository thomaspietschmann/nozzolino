# Nozzolino

> ⚠️ **EXPERIMENTAL — use at your own risk.**
> This is an early, experimental personal project. It has **not** been audited or
> hardened for production use. Expect bugs, breaking changes, and rough edges.
> **Keep backups of your vault** — sync and import can modify or overwrite files.
> The Android app was only tested in an emulator, not on a real device yet.

A self-hosted, cross-platform note-taking app for personal use. Notes are stored as plain Markdown files on disk — no proprietary database, no vendor lock-in. Sync runs through your own Syncthing setup or a self-hosted server you control.

Runs on **Linux desktop** (Electron) and **Android** (Capacitor). Both platforms share the same React codebase.

---

## Screenshots

| Note list by month, with tags and emojis | Editor: tables, tasks, code and Markdown at the cursor |
|---|---|
| ![Sidebar with notes grouped by month and a recipe with links](apps/desktop/docs/screenshots/02-note-list.png) | ![Note with task list, table, quote and highlighted code; the bold text at the cursor shows its asterisks](apps/desktop/docs/screenshots/03-markdown.png) |

| Full-text search | Graph view with named links |
|---|---|
| ![Search for "water" with snippets from five notes](apps/desktop/docs/screenshots/04-search.png) | ![Graph of seven notes shown as emojis, joined by named arrows](apps/desktop/docs/screenshots/05-graph.png) |

---

## What you need

| Tool | Version |
|---|---|
| [Node.js](https://nodejs.org/) | 26 (24 also works, from 24.22.1) |
| [pnpm](https://pnpm.io/) | 12.x (the exact version is in `package.json`) |

**Install pnpm** (if you don't have it):

```bash
npm install -g corepack@latest   # Node.js no longer brings it, and old versions reject current pnpm
corepack enable                  # pnpm then runs in the version this project asks for
```

---

## Quick start (desktop)

```bash
# 1. Install all dependencies
pnpm install

# 2. Build the shared packages (needed once, and after you change them)
pnpm build

# 3. Start the desktop app
pnpm --filter @notes-app/desktop dev
```

A window opens. Click **Open vault folder** and pick a folder. An empty folder is fine.
Your notes are saved there as plain `.md` files.

To build an installable Linux app (AppImage and .deb):

```bash
pnpm build
pnpm --filter @notes-app/desktop package   # result: apps/desktop/release/
```

- **.deb** (Debian, Ubuntu): `sudo apt install ./Nozzolino-*.deb`. The command is `notes-app`.
- **AppImage**: `chmod +x Nozzolino-*.AppImage`, then start it. It needs FUSE 2: install `libfuse2`
  (`libfuse2t64` on Ubuntu 24.04), or start it with `--appimage-extract-and-run`.

On a Mac with Apple silicon, build a `.dmg` instead:

```bash
pnpm build
pnpm --filter @notes-app/desktop package --mac   # result: apps/desktop/release/
```

Open the `.dmg` and drag Nozzolino to your Applications folder.

**A downloaded `.dmg` is blocked at first**, because the app is not signed with a paid Apple
certificate. Try to open the app once, then go to **System Settings → Privacy & Security** and click
**Open Anyway**. You need to do this once per version.

---

## Android app

You need the Android SDK (set `ANDROID_HOME`) and JDK 21.

```bash
pnpm build
pnpm --filter @notes-app/mobile build
pnpm --filter @notes-app/mobile exec cap sync android
cd apps/mobile/android && ./gradlew assembleDebug
```

The APK is in `apps/mobile/android/app/build/outputs/apk/debug/`.

Good to know:

- Android 8.0 or newer, with "Android System WebView" 111 or newer (the Play Store updates it).
- You pick the vault folder with the Android folder picker.
- A sync server needs `https://` with a certificate that Android trusts, except at home or in a
  VPN. See below.
- Background sync is not punctual. Android decides when it runs.

---

## Sync

You have two choices. Both are optional.

- **Syncthing** (default): you run Syncthing yourself. It syncs the vault folder.
- **Your own sync server**: a small container that you run.

### Sync server

```bash
# Make a long random token and keep it. The app needs the same one.
openssl rand -hex 32

docker build -t notes-sync-server ./server
docker run -d --restart unless-stopped \
  --user "$(id -u):$(id -g)" \
  -e SYNC_TOKEN=paste-your-token-here \
  -p 127.0.0.1:8080:8080 \
  -v /path/to/server-vault:/data \
  notes-sync-server
```

1. **`SYNC_TOKEN` is required**, with at least 32 characters. The server does not start without it.
   `--user` makes the files yours, so that you or Syncthing can edit them. The folder must belong
   to you. If the server ran without `--user` before, run `sudo chown -R "$(id -u):$(id -g)"` on it.
   Without `--user` the server runs as the user `node` (id 1000), not as root.
2. **Use HTTPS.** Put a reverse proxy in front of the server. With
   [Caddy](https://caddyserver.com/) this is the whole config:

   ```
   sync.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

3. In the app, open the sidebar, click **⚙**, pick **Server**, enter URL and token, click **Save**.

**Without HTTPS:** plain `http://` is fine inside a VPN such as WireGuard, because the VPN encrypts
it. Do not use it over the internet: the token would be readable. The Android app therefore accepts
`http://` only for private addresses, for example `http://10.0.0.2:8080`, `http://nas.lan:8080` or `http://nas:8080`.
Over `http://` the apps first ask the server to prove that it knows the token. Servers from before
this check cannot do that, so update the server together with the apps.
Android also rejects self-signed certificates and private certificate authorities.

The **Test** button checks the address and the token.

Files larger than 50 MB are not accepted by the server.

---

## Development

```bash
pnpm typecheck   # TypeScript strict mode
pnpm lint        # ESLint
pnpm test        # unit tests (Vitest)

# End-to-end tests
pnpm build
pnpm --filter @notes-app/desktop build
pnpm --filter @notes-app/desktop test:e2e     # desktop (Playwright)
pnpm --filter @notes-app/mobile-e2e test      # Android (Appium, needs an emulator)
```

The Android tests were last run in an emulator with Android 17 (API 37). See
[`apps/mobile/e2e-mobile/README.md`](apps/mobile/e2e-mobile/README.md).

---

## Project structure

```
notes-app/
├── packages/           Shared TypeScript packages (used by all platforms)
│   ├── common/         Types, constants, frontmatter parser, wikilink utilities
│   ├── editor/         ProseMirror schema + plugins  (M1)
│   ├── vault/          File system abstraction, note indexer, file watcher  (M1)
│   ├── search/         Full-text search, exact substring  (M3)
│   ├── graph/          Graph data model for Cytoscape  (M4)
│   ├── sync/           Sync client + bidirectional SyncEngine  (M5/M7)
│   ├── import/         Anytype import (parser + relation/link mapping)  (M8)
│   └── ui/             All React components, shared across platforms  (M1)
├── apps/
│   ├── desktop/        Electron shell (main process, IPC, electron-builder)  (M1)
│   └── mobile/         Capacitor project + Kotlin plugins  (M6)
├── server/             Self-hosted sync server (Node.js + Express, OCI image)  (M7)
└── docs/               Architecture decisions (ADRs), user stories, roadmap
```

See [`docs/roadmap.md`](docs/roadmap.md) for the build plan and what is still missing.
The features of milestones M0–M8 are built. Several were only finished later.
The Android app was only tested in an emulator, not on a real device yet.

---

## Where to go next

- **[`docs/features.md`](docs/features.md)** — end-user feature guide and full keyboard shortcut reference
- **[`docs/README.md`](docs/README.md)** — overview of all planning documents and how they fit together
- **[`docs/roadmap.md`](docs/roadmap.md)** — milestone-by-milestone build plan (M0–M8)
- **[`docs/adr/`](docs/adr/)** — one file per major technical decision, with context and rationale

---

## Security

[`SECURITY.md`](SECURITY.md) explains what is protected, how the token is stored and what the limits are.

---

## Contributing

This is a personal project. There is no contribution process.

---

## License

[MIT](LICENSE) — use, change and share it freely. The licenses of the packages in the app are listed
under **Keyboard shortcuts → Third-party licenses**.
