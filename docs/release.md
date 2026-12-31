# Releasing notes-app

Releases are driven entirely by Git tags. Pushing a tag that matches `v*`
(e.g. `v0.1.0`) triggers the release workflows; nothing else is required.

## Cutting a release

1. Make sure `main` is green. The version of all artifacts comes from the tag. The
   `0.1.0` in the `package.json` files and in `build.gradle` is only used for local builds.
2. Tag and push:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. CI creates/updates the GitHub Release for the tag and attaches the
   artifacts below.

## What CI produces

`release.yml` runs on a `v*` tag. It first runs all checks of `ci.yml` (type
check, lint, tests, Android unit tests, package builds); nothing is published if
one of them fails.

| Job | Output |
| --- | ------ |
| `version` | Version numbers from the tag; stops if the tag has another form than `v1.2.3` or `v1.2.3-beta.1` |
| `build-desktop` | Linux desktop `*.AppImage` and `*.deb` |
| `build-macos` | `*.dmg` for Macs with Apple silicon, not notarized by Apple |
| `build-android` | APK with a debug signature |
| `sign-android` | `notes-<tag>.apk`, signed with the key from the secrets |
| `publish` | GitHub Release with these files, `SHA256SUMS` and a build attestation |
| `server-image` | Sync server OCI image on GHCR (`ghcr.io/<owner>/<repo>-server:<tag>`; `:latest` too, except for a beta) |

The build jobs run code of many packages, so they get no secrets and cannot write to the
repository. All actions are pinned to a commit; Dependabot proposes updates every month.

To check a downloaded file:

```bash
sha256sum --check --ignore-missing SHA256SUMS
gh attestation verify <file> --repo <owner>/<repo>   # built by this workflow?
```

The version of the desktop packages, the APK and the server is the tag without the `v`.
The APK's `versionCode` is derived from it, too (`v1.2.3` is `1002003`), so the tag must
have that form.

- Desktop artifacts are built with electron-builder (`appId
  com.notes-app.desktop`, targets AppImage + deb, and dmg on macOS) into `apps/desktop/release`.
- The Android APK is built with JDK 21, `cap sync android`, then
  `./gradlew assembleRelease`; `apksigner` then replaces the debug signature.

## Required GitHub secrets

The server image uses the built-in `GITHUB_TOKEN` (no setup needed). The
signed Android build requires these repository secrets:

| Secret                      | Description |
| --------------------------- | ----------- |
| `ANDROID_KEYSTORE_BASE64`   | Base64-encoded release keystore (`.jks`/`.keystore`). Create with `base64 -w0 release.keystore` (use `base64 -b0` on macOS). |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore (store) password. |
| `ANDROID_KEY_ALIAS`         | Key alias inside the keystore. |
| `ANDROID_KEY_PASSWORD`      | Password for the key alias. |

The job `sign-android` stops if one of these secrets is missing. A local
`./gradlew assembleRelease` without `ANDROID_KEYSTORE_PATH` signs with the debug
key.

> The keystore is never committed. CI decodes it to a temp file for signing
> and deletes it afterwards.

### Generating a keystore (one-time, do not commit)

```bash
keytool -genkeypair -v -keystore release.keystore \
  -alias notes -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.keystore   # macOS: base64 -b0
```

Paste the base64 output into `ANDROID_KEYSTORE_BASE64` and set the matching
password/alias secrets.

## Running the sync server image

After a release the server image is available on GHCR:

```bash
docker run -d --restart unless-stopped \
  -p 127.0.0.1:8080:8080 \
  -e SYNC_TOKEN=paste-your-token-here \
  -v notes-data:/data \
  ghcr.io/<owner>/<repo>-server:v0.1.0
```

Replace `<owner>/<repo>` with your GitHub repository (lowercased). The server
runs as `node` (id 1000) unless you add `--user`, listens on port `8080`, stores the vault in the `/data` volume, and
authenticates requests with `SYNC_TOKEN`.

`SYNC_TOKEN` is mandatory: the server refuses to start when it is missing or
shorter than 32 characters (`openssl rand -hex 32` makes a good one). The server speaks plain HTTP, so publish it only through a reverse proxy
with HTTPS. The Android app requires `https://` with a publicly trusted certificate,
unless the server has a private address (home network or VPN).

## Android limits

- Android 8.0 (API 26) or newer with WebView 111 or newer; the app targets API 36.
- A release APK can only update an installed one that was signed with the same key.
  A locally built debug APK must be uninstalled first.
- Background sync (server mode) runs about every 5 minutes at best. Doze and battery
  savers can delay it for hours.

## Not yet verified

The workflows have not run on GitHub in their current form. The current .deb was only installed
and started in a Debian container (arm64) without the Chromium sandbox, not on a real desktop
or on Ubuntu. The current AppImage was only built. The Android app was only tested in an emulator.
