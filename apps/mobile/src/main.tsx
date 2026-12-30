import { installBridge } from './bridge/bridge.js';
import { openSidebarOnEdgeSwipe } from './bridge/edgeSwipe.js';
import { handleBackButton } from './bridge/backButton.js';

// Install window.electronAPI before any UI code imports or runs.
// On native: wires CapacitorVaultFS (SAF). On web: wires WebVaultFS (IndexedDB).
installBridge();
openSidebarOnEdgeSwipe();

import React from 'react';
import { createRoot } from 'react-dom/client';
import { App, goBack } from '@notes-app/ui';
import '@notes-app/ui/styles';

handleBackButton(goBack);

const el = document.getElementById('root');
if (!el) throw new Error('Root element not found');

createRoot(el).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
