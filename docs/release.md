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

| Job               | Output |
| ----------------- | ------ |
| `server-image`    | Sync server OCI image pushed to GHCR (`ghcr.io/<owner>/<repo>-server:<tag>` and `:latest`) |
| `release-desktop` | Linux desktop `*.AppImage` and `*.deb` attached to the GitHub Release |
| `release-android` | Signed `notes-<tag>.apk` attached to the GitHub Release |

The version of the desktop packages, the APK and the server is the tag without the `v`.
The APK's `versionCode` is derived from it, too (`v1.2.3` is `1002003`), so the tag must
have that form.

- Desktop artifacts are built with electron-builder (`appId
  com.notes-app.desktop`, targets AppImage + deb) into `apps/desktop/release`.
- The Android APK is built with JDK 21, `cap sync android`, then
  `./gradlew assembleRelease`, signed with the keystore from secrets.

## Required GitHub secrets

The server image uses the built-in `GITHUB_TOKEN` (no setup needed). The
signed Android build requires these repository secrets:

| Secret                      | Description |
| --------------------------- | ----------- |
| `ANDROID_KEYSTORE_BASE64`   | Base64-encoded release keystore (`.jks`/`.keystore`). Create with `base64 -w0 release.keystore` (use `base64 -b0` on macOS). |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore (store) password. |
| `ANDROID_KEY_ALIAS`         | Key alias inside the keystore. |
| `ANDROID_KEY_PASSWORD`      | Password for the key alias. |

The release job stops if one of these secrets is missing. A local
`./gradlew assembleRelease` without `ANDROID_KEYSTORE_PATH` signs with the debug
key.

> The keystore is never committed. CI decodes it to a temp file at build time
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
  -e SYNC_TOKEN=your-secret-token \
  -v notes-data:/data \
  ghcr.io/<owner>/<repo>-server:v0.1.0
```

Replace `<owner>/<repo>` with your GitHub repository (lowercased). The server
runs as root unless you add `--user`, listens on port `8080`, stores the vault in the `/data` volume, and
authenticates requests with `SYNC_TOKEN`.

`SYNC_TOKEN` is mandatory: the server refuses to start when it is missing, blank or
`changeme`. The server speaks plain HTTP, so publish it only through a reverse proxy
with HTTPS. The Android app requires `https://` with a publicly trusted certificate,
unless the server has a private address (home network or VPN).

## Android limits

- Android 7.0 (API 24) or newer with WebView 111 or newer; the app targets API 36.
- A release APK can only update an installed one that was signed with the same key.
  A locally built debug APK must be uninstalled first.
- Background sync (server mode) runs about every 5 minutes at best. Doze and battery
  savers can delay it for hours.

## Not yet verified

The workflows have not run on GitHub in their current form. The current .deb was only installed
and started in a Debian container (arm64) without the Chromium sandbox, not on a real desktop
or on Ubuntu. The current AppImage was only built. The Android app was only tested in an emulator.
