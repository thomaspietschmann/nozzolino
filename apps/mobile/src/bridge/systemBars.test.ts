import { afterEach, expect, it, vi } from 'vitest';

const calls: unknown[] = [];
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  SystemBarsStyle: { Dark: 'DARK', Light: 'LIGHT' },
  SystemBars: { setStyle: async (options: unknown) => void calls.push(options) },
  registerPlugin: () => ({ setTheme: async (options: unknown) => void calls.push(options) }),
}));

afterEach(() => vi.unstubAllGlobals());

it('gives the system bars the theme of the page', async () => {
  let dark = true;
  let changed = () => {};
  vi.stubGlobal('document', { documentElement: { classList: { contains: () => dark } } });
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(callback: () => void) {
        changed = callback;
      }
      observe() {}
    },
  );
  const { followTheme } = await import('./systemBars.js');
  followTheme();
  expect(calls).toEqual([]); // the app starts dark
  dark = false;
  changed();
  changed();
  await vi.waitFor(() => expect(calls).toEqual([{ dark: false }, { style: 'LIGHT' }]));
  dark = true;
  changed();
  await vi.waitFor(() => expect(calls.slice(2)).toEqual([{ dark: true }, { style: 'DARK' }]));
});
