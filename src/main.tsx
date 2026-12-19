import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import { initPwaInstallTracking } from './utils/pwaInstall';

initPwaInstallTracking();

async function bootstrap() {
  if (typeof (globalThis as unknown as { Temporal?: unknown }).Temporal === 'undefined') {
    const mod = await import('temporal-polyfill');
    (globalThis as unknown as { Temporal: typeof mod.Temporal }).Temporal = mod.Temporal;
  }

  if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    await import('@oddbird/popover-polyfill');
  }

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service worker registration is progressive enhancement
    });
  }

  const { App } = await import('./App');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
