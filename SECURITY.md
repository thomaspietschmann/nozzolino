# Security

This is a personal project without an external audit. The newest version is the only one that gets
fixes.

## Model

- One user, own devices, own server. There are no accounts and no roles.
- Notes are plain files. The app does not encrypt them: use disk encryption on your devices and on
  the server.
- The content of notes and imported archives is not trusted. It cannot run scripts in the app.
  Imports have size limits and cannot write outside the vault.
- Other software that runs with your user account can read everything the app can read.

## The sync token

The token gives full access to all notes on the server.

- **Server:** only in the environment variable `SYNC_TOKEN`.
- **Desktop:** encrypted with the key ring of the system (GNOME Keyring, KWallet). Without one it is
  in `settings.json` as plain text, in a file that only your user can read. If the token field in the
  settings is empty although you entered a token, the key ring is locked or was changed.
- **Android:** in the private storage of the app, which other apps cannot read. It is excluded from
  backups. It has no encryption of its own beyond that of the device.

If a device is lost, start the server with a new token and enter it on the other devices.

## Running the server safely

- Use a random token: `openssl rand -hex 32`. Shorter ones than 32 characters are refused.
  Do not use a sentence or a password of your own: anybody who can reach the server can check
  guesses on their own computer, without being slowed down by the server.
- Put a reverse proxy with HTTPS in front, or use the server only inside a VPN. Publish the port on
  `127.0.0.1` or on the address of the VPN, as in the [README](README.md#sync-server).
- The container does not run as root and needs no privileges. `--read-only --cap-drop ALL
  --security-opt no-new-privileges` can be added to `docker run`.
- Make backups. Sync is not a backup: it also copies deletions and mistakes.

## Known limits

- Over `http://` the traffic is readable in the network. The apps check that the server knows the
  token before they send it, but somebody who relays the traffic can still read it.
- Pictures from the web in a note are loaded when you open the note. Their server then sees your
  IP address and the time.
- The desktop app follows symbolic links to files inside the vault. With server sync, the files behind
  them are uploaded, too.
- The desktop app opens documents of the vault in other programs without a question. Their safety
  is up to those programs.
- The AppImage runs without the sandbox of Chromium on systems that do not let normal programs
  create user namespaces, for example Ubuntu 23.10 and newer. The `.deb` package keeps the sandbox
  there.
- The server has no protection against overload except the size limit for uploads.
