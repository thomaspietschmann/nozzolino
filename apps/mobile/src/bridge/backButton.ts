import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';

/** Android's Back button closes what is open above the note, and otherwise leaves the app. */
export function handleBackButton(goBack: () => boolean): void {
  if (!Capacitor.isNativePlatform()) return;
  void App.addListener('backButton', () => {
    if (!goBack()) void App.minimizeApp();
  });
}
