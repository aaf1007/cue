import React from 'react';
import {createRoot} from 'react-dom/client';
import {App} from './App.tsx';
import {PreviewTest} from './PreviewTest.tsx';
import './styles.css';
import {ActivityProvider} from './components/AgentActivity.tsx';
import './assistant.css';
import './source.css';
import './ideas.css';

// The bin handles file drops. A miss elsewhere must not navigate away from an unsaved cut.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// /__test/preview shows one frame of the editor's player at 100%, for scripts/preview-check.mjs.
const Root = location.pathname === '/__test/preview' ? PreviewTest : App;
createRoot(document.getElementById('root')!).render(<ActivityProvider><Root /></ActivityProvider>);
