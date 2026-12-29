import type { Plugin } from 'vite';

/**
 * The Content-Security-Policy in index.html is the one that ships. The dev server needs
 * two things more: the inline React refresh preamble and the hot reload socket.
 */
export function relaxCspForDev(html: string): string {
  return html
    .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
    .replace("connect-src 'self'", "connect-src 'self' ws:");
}

export const devCsp = (): Plugin => ({
  name: 'dev-csp',
  apply: 'serve',
  transformIndexHtml: relaxCspForDev,
});
