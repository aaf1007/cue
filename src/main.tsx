import './theme.css';
import React, {lazy, Suspense} from 'react';
import {createRoot} from 'react-dom/client';
import './styles.css';
import {ActivityProvider} from './components/AgentActivity.tsx';
import './assistant.css';
import './source.css';

// The bin handles file drops. A miss elsewhere must not navigate away from an unsaved cut.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// /__test/preview shows one frame of the editor's player at 100%, for scripts/preview-check.mjs.
const Root = document.documentElement.dataset.desktop === 'mac'
  ? lazy(async () => ({default: (await import('./desktop/DesktopApp.tsx')).DesktopApp}))
  : location.pathname === '/__test/preview'
    ? lazy(async () => ({default: (await import('./PreviewTest.tsx')).PreviewTest}))
    : lazy(async () => ({default: (await import('./App.tsx')).App}));
createRoot(document.getElementById('root')!).render(
  <ActivityProvider><Suspense fallback={null}><Root /></Suspense></ActivityProvider>
);
