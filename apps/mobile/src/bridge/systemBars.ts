import { Capacitor, SystemBars, SystemBarsStyle, registerPlugin } from '@capacitor/core';

interface ThemePlugin {
  /** Sets the colour behind the bars. The SystemBars plugin only sets that of their icons. */
  setTheme(options: { dark: boolean }): Promise<void>;
}

/** Keeps the system bars in the theme of the page: the class `dark` of the html element. */
export function followTheme(): void {
  if (!Capacitor.isNativePlatform()) return;
  const native = registerPlugin<ThemePlugin>('ThemePlugin');
  const { classList } = document.documentElement;
  let applied = true; // the app starts with dark bars
  const update = async () => {
    const dark = classList.contains('dark');
    if (dark === applied) return;
    applied = dark;
    await native.setTheme({ dark });
    // Afterwards, because it also paints the background again.
    await SystemBars.setStyle({ style: dark ? SystemBarsStyle.Dark : SystemBarsStyle.Light });
  };
  new MutationObserver(() => void update().catch(console.error)).observe(document.documentElement, {
    attributeFilter: ['class'],
  });
  void update().catch(console.error);
}
