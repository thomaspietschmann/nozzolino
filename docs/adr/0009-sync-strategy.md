# ADR-0009: Sync Strategy

- **Date:** 2026-06-22
- **Status:** Accepted
- **Source:** `technical-guidelines.md` §8, §11 (Authoritative)
- **Resolves conflict:** See `source-reconciliation.md` — Conflict 3

---

## Context

The user explicitly rejects proprietary sync services. They already run Syncthing between
their devices. For the MVP, Syncthing is the primary sync mechanism. A self-hosted OCI-
containerised sync server is a post-MVP option (M7).

Core principles:
- Full offline support — app works without network
- Auto-refresh when files change externally
- Conflicts are surfaced to the user for manual resolution; no automatic merge
- Single-user only

---

## Decision

### Mode 1: Syncthing (MVP — M5)

The app does **not** bundle or manage Syncthing. The user runs Syncthing independently.
The app's obligations are:

1. **Atomic writes:** All file writes go through `atomicWrite(path, content)`:
   write to a hidden `.<name>.tmp` next to the file, then rename it into place. Syncthing
   never sees a partial note.
2. **No file locks:** `chokidar` is watch-only. The app never holds an exclusive file lock.
3. **Conflict file detection:** Syncthing names conflict copies `note.sync-conflict-*.md`.
   The `chokidar` watcher detects `add` events matching this pattern and routes them to
   the `conflictsSlice`.
4. **Auto-refresh:** External `change` events from `chokidar` (or mtime polling every 60 s on Android)
   trigger re-indexing. Behaviour when the editor is open: see [ADR-0010](0010-external-edit-reconciliation.md).

No further Syncthing integration is needed. Syncthing handles transport, encryption, delta sync.

### Mode 2: Bundled Sync Server (post-MVP — M7)

A minimal Node.js + Express sync server in `server/`. Purpose-built for this app;
not a generic sync framework.

#### API (authoritative — from `technical-guidelines.md` §11)

```
GET    /api/files              → [{ path, etag, mtime }]
GET    /api/files/:path        → file content (binary)
PUT    /api/files/:path        → upload; If-Match header for conflict check
DELETE /api/files/:path        → delete file; If-Match header for conflict check
GET    /api/health             → { ok: true, version }
```

- Base path: `/api/files` (not `/notes` as written in `action-items.md`)
- Port: `8080` (not `3000`)
- Auth env var: `SYNC_TOKEN` (not `AUTH_TOKEN`)
- Conflict response: `409 Conflict` (not `412 Precondition Failed`)

#### Conflict detection

Each file carries an ETag (SHA-256 of content, first 16 hex chars). On upload, the client
sends `If-Match: <last-known-etag>`. If the server's current ETag differs:

1. Server returns `409 Conflict` with the server-side content in the body
2. Client stores the conflicting version in `VaultIndex` as a `ConflictRecord`
3. The M5 conflict resolution UI is re-used (same flow as Syncthing conflict)

No three-way merge, no CRDT. Manual merge only.

#### OCI image

See `server/Dockerfile` (multi-stage, `node:26-alpine` pinned to a digest, runs as `node`, `VAULT_DIR=/data`, `PORT=8080`).
A `docker run` with `SYNC_TOKEN` and a volume mount is the whole deployment. The server refuses to
start while `SYNC_TOKEN` is missing or shorter than 32 characters. `/api/health` needs no token; everything
under `/api/files` does. Uploads are limited to 50 MB. CORS is open for all origins, because the
Android WebView calls the API from `https://localhost`; access is protected by the token alone.
HTTPS is handled by a reverse proxy (Caddy or nginx) in front of the container. Android requires
`https://` with a publicly trusted certificate, or a private address: requirements.md allows sync
through WireGuard, where HTTPS is not needed. Android itself can only allow or forbid plain HTTP as a
whole, so it is allowed there and the app checks the address (`serverUrl.ts`, `serverUrlAllowed`).

#### Proof of the server over plain HTTP

Private addresses exist in every network, so in a hotel another device may answer at `10.0.0.2`.
Before the token is sent over `http://` (except to the same computer), the client calls
`GET /api/health?challenge=<32 hex digits>`. The server adds `proof`, the HMAC-SHA256 with the token
as key over `"notes-app sync server\n" + challenge`. Without the right proof nothing is sent. A proof
counts for 30 seconds. This does not encrypt anything and does not stop somebody who relays the
traffic: that takes HTTPS or a VPN.

### Sync status

The 4-state sync dot on every screen:

| State | Visual | Meaning |
|---|---|---|
| Synced | Solid green | Fully synced, no issues |
| Syncing | Solid yellow | Sync in progress |
| Conflict/error | Solid red | Conflict detected or server unreachable / file permission error |
| No network | Hollow red circle | No network connection |

A grey dot stands for "not synced by this app" (Syncthing mode, or sync is off).
Conflicts and failed saves turn the dot red in every mode.

---

## Consequences

- **Syncthing mode requires no setup in the app.** The user manages Syncthing independently.
  The app cannot know the sync state in Syncthing mode, so the sync dot is grey instead of
  green there and says that Syncthing does the work.
- **Server mode (M7)** gives precise sync state (the client knows exactly which files have
  been acknowledged by the server).
- **Sync settings are stored per vault.** With shared settings, opening a second vault would
  copy the notes of each vault into the other one through the server. Settings from versions
  that shared them go to the vault used last.
- **Moved files do not count as a mass deletion.** A new file with the same content, or a note
  with the same name, accounts for one missing file. The JavaScript engine and the native Android
  pass apply the same rule.
- **Atomic writes** mean the app briefly creates a `.tmp` file next to a note on save.
  Syncthing ignores such files if the user adds `*.tmp` to the Syncthing ignore list.
  This is a recommendation to document, not an automatic configuration.
- **No rate limiting** on the sync server, apart from half a second of delay after a wrong token.
  Blocking addresses would lock out the owner behind a reverse proxy, where all clients share one. This is a single-user, self-hosted server.
  Rate limiting would add complexity with no security benefit. (This overrides
  `action-items.md` Phase 12 item 3.)
