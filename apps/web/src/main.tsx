import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// DESIGN.md §3 — fonts are bundled locally and served from the app origin so the
// production CSP can stay `default-src 'self'` with no external font hosts.
import '@fontsource-variable/public-sans';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/600.css';

import './index.css';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

const container = document.getElementById('root');

if (!container) {
  throw new Error('Root container #root is missing from index.html');
}

createRoot(container).render(
  <StrictMode>
    {/* Last resort: without this, any render throw blanks the whole app. */}
    <ErrorBoundary scope="Mothership Code">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
