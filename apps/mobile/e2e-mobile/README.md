# Mobile E2E Tests (Appium / WebdriverIO)

Gesture and UI tests for the Notes Android app. Replaces adb-coordinate-guessing
with proper element selectors for both native UI (SAF picker) and the React WebView.

## One-time setup

```bash
# 1. Install Appium and the UiAutomator2 driver (once per machine)
npm install -g appium
appium driver install uiautomator2
# uiautomator2 auto-manages the chromedriver needed for WebView interaction

# 2. Install test dependencies
cd apps/mobile/e2e-mobile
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
`NotesE2E…` in the internal storage. Your notes stay, but the app forgets which vault was
open. Typing on the on-screen keyboard expects Gboard in English.

With several devices connected, choose one with `ANDROID_UDID=emulator-5554 pnpm test`.

### Sync tests

`sync.e2e.ts` is skipped unless it knows a server. The app only accepts HTTPS, so put a
proxy with a certificate of your own CA in front of the bundled server:

```bash
# server/ in Docker, with an empty folder as its vault
docker build -t notes-app-test-server server
docker network create notes-app-test
docker run -d --name notes-app-test-server --network notes-app-test \
  -e SYNC_TOKEN=e2e-token -v "$VAULT_DIR":/data notes-app-test-server
# plus any HTTPS proxy, e.g. nginx on port 18443; its certificate needs
# subjectAltName=IP:10.0.2.2, which is this computer as seen from the emulator

# a debug APK that trusts the CA; release builds never do
./gradlew assembleDebug installDebug -PtestCa=/path/to/ca.crt

E2E_SYNC_URL=https://10.0.2.2:18443 E2E_SYNC_TOKEN=e2e-token \
  E2E_SYNC_VAULT="$VAULT_DIR" pnpm test     # deletes the contents of VAULT_DIR
```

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
- **Chromedriver mismatch**: Run `appium driver update uiautomator2` — the driver
  auto-downloads a matching chromedriver on first run (needs network).
- **SAF picker text varies by Android version**: The test uses `android:id/button1`
  (resource ID) instead of button text — this is stable across Android 10–15.
- **App not installed**: Make sure `./gradlew assembleDebug installDebug` completed
  without errors. Check `adb devices` shows the target.
