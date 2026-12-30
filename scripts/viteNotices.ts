import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const NOTICES_FILE = 'THIRD-PARTY-NOTICES.txt';

/**
 * Writes the licences of all bundled packages next to the page, because most of them have to
 * be passed on with every copy. The help overlay in packages/ui loads them as a script: pages
 * from file:// cannot fetch, and the content security policy forbids frames. `more` is about what the bundler does not see.
 * Typed by shape like viteDevCsp.ts.
 */
export function thirdPartyNotices(more: string) {
  let outDir = '';
  return {
    name: 'third-party-notices',
    apply: 'build' as const,
    config: () => ({ build: { license: { fileName: NOTICES_FILE } } }),
    configResolved: (config: { root: string; build: { outDir: string } }) => {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      order: 'post' as const,
      sequential: true,
      handler: () => {
        const notices = `${readFileSync(resolve(outDir, NOTICES_FILE), 'utf8')}\n${more}`;
        writeFileSync(resolve(outDir, NOTICES_FILE), notices);
        writeFileSync(resolve(outDir, 'third-party-notices.js'), `export default ${JSON.stringify(notices)};\n`);
      },
    },
  };
}
