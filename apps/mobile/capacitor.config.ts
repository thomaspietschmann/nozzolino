import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.notes.mobile',
  appName: 'Notes',
  webDir: 'dist',
  android: {
    // Below that, the page may not work: the bundler and Tailwind CSS target Chrome 111.
    minWebViewVersion: 111,
    // For a sync server in a VPN without HTTPS. The page itself runs on https://localhost.
    // serverUrl.ts in packages/sync decides which http:// addresses are used.
    allowMixedContent: true,
  },
  // The system bars are dark in both themes, so they need light icons.
  plugins: { SystemBars: { style: 'DARK' } },
};

export default config;
