import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.notes.mobile',
  appName: 'Notes',
  webDir: 'dist',
  android: {
    // For a sync server in a VPN without HTTPS. The page itself runs on https://localhost.
    // serverUrl.ts in packages/sync decides which http:// addresses are used.
    allowMixedContent: true,
  },
  // The app is always dark, so the system bars need light icons.
  plugins: { SystemBars: { style: 'DARK' } },
};

export default config;
