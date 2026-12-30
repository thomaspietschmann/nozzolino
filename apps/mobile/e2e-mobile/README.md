# Mobile E2E Tests (Appium / WebdriverIO)

Gesture and UI tests for the Notes Android app. Replaces adb-coordinate-guessing
with proper element selectors for both native UI (SAF picker) and the React WebView.

## One-time setup

```bash
# In the root of the repository. Installs Appium and its UiAutomator2 driver, too;
# an Appium of your own is neither used nor changed.
pnpm install
```

## Before each test run

```bash
# Build the web app and sync Capacitor assets
pnpm --filter @notes-app/mobile build
cd apps/mobile
npx cap sync android

# Build and install the debug APK onto the emulator / device
cd apps/mobile/android
./gradlew assembleDebug installDebug

# Or use the convenience script from apps/mobile/:
#   npx cap run android
```

Make sure a Pixel_9 emulator (or real Android device) is running/connected
before starting the test suite.

## Running tests

```bash
cd apps/mobile/e2e-mobile

# Full suite
pnpm test

# Gesture tests only
pnpm test:gestures
```

The specs reset the settings of the app (`pm clear`) and use their own folders
`NotesE2E…` in the internal storage and files of that name in Downloads. Your notes stay, but the app forgets which vault was
open. Typing on the on-screen keyboard expects Gboard in English.

With several devices connected, choose one with `ANDROID_UDID=emulator-5554 pnpm test`.

### Sync tests

`sync.e2e.ts` is skipped unless it knows a server. `10.0.2.2` is this computer as seen from the
emulator, a private address, so plain `http://` works:

```bash
# server/ in Docker, with an empty folder as its vault
docker build -t notes-app-test-server server
docker run -d --name notes-app-test-server --user "$(id -u):$(id -g)" \
  -e SYNC_TOKEN=e2e-token-of-at-least-32-characters -v "$VAULT_DIR":/data -p 127.0.0.1:18099:8080 notes-app-test-server

E2E_SYNC_URL=http://10.0.2.2:18099 E2E_SYNC_TOKEN=e2e-token-of-at-least-32-characters \
  E2E_SYNC_VAULT="$VAULT_DIR" pnpm test     # deletes the contents of VAULT_DIR
```

For HTTPS with a certificate of your own CA, build a debug APK that trusts it (release builds
never do): `./gradlew assembleDebug installDebug -PtestCa=/path/to/ca.crt`.

Appium server is started automatically by the `@wdio/appium-service` — no
separate `appium &` needed.

## Configuration

`wdio.conf.ts` — key capabilities:

| Capability | Value |
|---|---|
| `platformName` | `Android` |
| `automationName` | `UiAutomator2` |
| `appPackage` | `app.notes.mobile` |
| `appActivity` | `.MainActivity` |
| `noReset` | `true` (the specs reset the app themselves) |

Uncomment `appium:app` in `wdio.conf.ts` to reinstall the APK on every run.

## Context switching

The tests switch between two Appium contexts:

- **`NATIVE_APP`** — for native Android UI (SAF folder picker from `com.android.documentsui`,
  swipe gestures via screen coordinates, device buttons).
- **`WEBVIEW_app.notes.mobile`** — for the React UI running inside the Android System WebView.
  Element selectors work like CSS/DOM selectors.

```typescript
// Switch to WebView
await driver.switchContext('WEBVIEW_app.notes.mobile');

// Back to native
await driver.switchContext('NATIVE_APP');
```

## Gestures

`support/device.ts` has helpers for real touches (`touch`, `swipe`, `pullDown`), the
on-screen keyboard and the system pickers. They go through Android's input, so system
gestures apply as well. Events dispatched with JavaScript bypass those and can pass
although the gesture does not work for a finger.

## Troubleshooting

- **WebView context not found**: The app must be fully loaded. The tests wait up to 15 s;
  increase `waitforTimeout` in `wdio.conf.ts` on slow emulators.
- **Chromedriver mismatch**: The driver downloads the chromedriver that matches the WebView
  on the first run (needs network). For a WebView newer than the driver knows, update
  `appium-uiautomator2-driver` in `package.json`.
- **"strict mode violation"**: `$` accepts exactly one match. Narrow the selector down, or
  use `$$` if there may be several.
- **All tests of one file fail with "WebView never appeared"**: On an emulator with the Play
  Store, an update of the WebView may arrive during the run and ends the app. Run it again.
- **SAF picker text varies by Android version**: The test uses `android:id/button1`
  (resource ID) instead of button text — this is stable across Android 10–15.
- **App not installed**: Make sure `./gradlew assembleDebug installDebug` completed
  without errors. Check `adb devices` shows the target.
