import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'path';
import { devCsp } from '../../scripts/viteDevCsp.ts';
import { thirdPartyNotices } from '../../scripts/viteNotices.ts';

const MORE_NOTICES = `## Other parts of the desktop app

The packages in node_modules of resources/app.asar contain their licence files. Those of Electron and
Chromium are in the folder of the program (LICENSE.electron.txt, LICENSES.chromium.html).
`;

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@notes-app/common': resolve('../../packages/common/src/index.ts'),
        '@notes-app/vault': resolve('../../packages/vault/src/index.ts'),
        '@notes-app/sync': resolve('../../packages/sync/src/index.ts'),
      },
    },
    build: {
      outDir: 'dist/main',
    },
  },
  preload: {
    resolve: {
      alias: {
        '@notes-app/common': resolve('../../packages/common/src/index.ts'),
      },
    },
    build: {
      outDir: 'dist/preload',
      // A sandboxed preload script has to be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } },
    },
  },
  renderer: {
    root: 'src/renderer',
    build: {
      outDir: 'dist/renderer',
    },
    resolve: {
      alias: {
        '@notes-app/common': resolve('../../packages/common/src/index.ts'),
        '@notes-app/editor': resolve('../../packages/editor/src/index.ts'),
        '@notes-app/ui/styles': resolve('../../packages/ui/src/styles.css'),
        '@notes-app/ui': resolve('../../packages/ui/src/index.ts'),
        '@notes-app/search': resolve('../../packages/search/src/index.ts'),
        '@notes-app/graph': resolve('../../packages/graph/src/index.ts'),
        '@notes-app/sync': resolve('../../packages/sync/src/index.ts'),
        '@': resolve('../../packages/ui/src'),
      },
    },
    plugins: [react(), tailwindcss(), devCsp(), thirdPartyNotices(MORE_NOTICES)],
  },
});
