import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { initPwaManager } from './lib/pwaManager';
import './index.css';

// Capture `beforeinstallprompt` immediately at boot so neither Banner nor Install Modal misses it
initPwaManager();

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);

function collectActiveRuntimeAssetUrls(): string[] {
  const urls = new Set<string>();
  try {
    document.querySelectorAll<HTMLScriptElement>('script[src]').forEach((el) => {
      if (el.src) urls.add(el.src);
    });
    document
      .querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href], link[rel="modulepreload"][href]')
      .forEach((el) => {
        if (el.href) urls.add(el.href);
      });

    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      for (const entry of resources) {
        const name = entry.name || '';
        if (!name) continue;
        if (
          name.startsWith(window.location.origin + '/assets/') ||
          name.includes('fonts.googleapis.com') ||
          name.includes('fonts.gstatic.com') ||
          name.includes('cdn.jsdelivr.net')
        ) {
          urls.add(name);
        }
      }
    }
  } catch {
    // non-fatal
  }
  return Array.from(urls);
}

function prewarmActiveAssetsWithSw(reg?: ServiceWorkerRegistration | null): void {
  if (typeof navigator === 'undefined' || !navigator.onLine) return;
  const target = navigator.serviceWorker.controller || reg?.active || null;
  if (!target) return;
  const urls = collectActiveRuntimeAssetUrls();
  if (urls.length === 0) return;
  try {
    target.postMessage({ type: 'CACHE_ACTIVE_ASSETS', urls });
  } catch {
    // ignore
  }
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        reg.update().catch(() => {});
        prewarmActiveAssetsWithSw(reg);
        navigator.serviceWorker.ready
          .then((readyReg) => {
            window.setTimeout(() => prewarmActiveAssetsWithSw(readyReg), 600);
          })
          .catch(() => {});
      })
      .catch(() => {
        // Ignore if running in a restricted preview frame
      });
  });

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    window.setTimeout(() => prewarmActiveAssetsWithSw(), 300);
  });
}
