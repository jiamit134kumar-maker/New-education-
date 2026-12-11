const APP_SHELL_CACHE = 'sankalp-shell-v8';
const CDN_CACHE = 'sankalp-cdn-v8';
const AVATAR_CACHE = 'sankalp-avatar-v8';
const ALLOWED_CACHES = new Set([APP_SHELL_CACHE, CDN_CACHE, AVATAR_CACHE]);

const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/admin',
  '/manifest.json',
  '/manifest-admin.json',
  '/icons/student-192.png',
  '/icons/student-512.png',
  '/icons/admin-192.png',
  '/icons/admin-512.png',
  '/icon-student.svg',
  '/icon-admin.svg',
  '/icon.svg',
  '/apple-touch-icon.png',
];

const CDN_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'api.iconify.design',
];

const BYPASS_HOSTS = [
  'firestore.googleapis.com',
  'firebaseio.com',
  'firebasedatabase.app',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'googleapis.com',
  'api.cloudinary.com',
  'res.cloudinary.com',
  'api.groq.com',
  'openrouter.ai',
  'generativelanguage.googleapis.com',
];

const OUTBOX_DB_NAME = 'sankalp_chat_outbox_db';
const OUTBOX_DB_VERSION = 1;
const OUTBOX_STORE = 'pending_chat_outbox';
const OUTBOX_META_STORE = 'outbox_rtdb_meta';

function fetchWithTimeout(request, timeoutMs, options) {
  return new Promise((resolve, reject) => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => {
      if (controller) {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }
      reject(new Error('Network timeout'));
    }, timeoutMs);

    const init = Object.assign({}, options || {});
    if (controller) {
      init.signal = controller.signal;
    }

    fetch(request, init)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function buildOfflineRecoveryHtml() {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"/>' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>' +
    '<title>Offline Mode</title>' +
    '<style>html,body{margin:0;padding:0;min-height:100vh;background:#0B0F17;color:#F8FAFC;' +
    'font-family:Inter,system-ui,sans-serif;display:flex;align-items:center;justify-content:center}' +
    '.box{max-width:320px;margin:24px;padding:24px;border-radius:20px;background:#121826;' +
    'border:1px solid rgba(255,255,255,.1);text-align:center}' +
    'h1{margin:0 0 8px;font-size:17px}p{margin:0 0 18px;font-size:13px;color:#94A3B8;line-height:1.5}' +
    'button{width:100%;height:44px;border:0;border-radius:12px;background:#2563EB;color:#fff;' +
    'font-weight:600;font-size:14px;cursor:pointer}</style></head><body>' +
    '<div class="box"><h1>You are offline</h1>' +
    '<p>Connect once to load the latest app shell, then everything opens offline instantly.</p>' +
    '<button onclick="window.location.reload()">Retry</button></div></body></html>'
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(APP_SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => !ALLOWED_CACHES.has(name))
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  // Active Vite Hashed-Asset Auto-Prewarm Handshake (eliminates offline white screen)
  if (data.type === 'CACHE_ACTIVE_ASSETS' && Array.isArray(data.urls)) {
    const rawUrls = data.urls.filter((u) => typeof u === 'string' && u.length > 0).slice(0, 80);
    event.waitUntil(
      Promise.all([caches.open(APP_SHELL_CACHE), caches.open(CDN_CACHE)]).then(
        async ([shellCache, cdnCache]) => {
          await Promise.allSettled(
            rawUrls.map(async (rawUrl) => {
              try {
                const parsed = new URL(rawUrl, self.location.origin);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;

                if (parsed.origin === self.location.origin) {
                  const existing = await shellCache.match(parsed.href);
                  if (existing) return;
                  const resp = await fetch(new Request(parsed.href, { credentials: 'same-origin' }));
                  if (resp && resp.ok && resp.type === 'basic') {
                    await shellCache.put(parsed.href, resp.clone());
                  }
                } else if (CDN_HOSTS.some((h) => parsed.hostname === h || parsed.hostname.endsWith('.' + h))) {
                  const existing = await cdnCache.match(parsed.href);
                  if (existing) return;
                  const resp = await fetch(new Request(parsed.href, { mode: 'cors', credentials: 'omit' }));
                  if (resp && (resp.ok || resp.type === 'opaque')) {
                    await cdnCache.put(parsed.href, resp.clone());
                  }
                }
              } catch {
                // Non-fatal prewarm skip
              }
            })
          );
        }
      )
    );
    return;
  }

  if (data.type === 'CLEAR_STALE_SHELL_CACHES') {
    event.waitUntil(
      caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter(
                (name) =>
                  name.startsWith('sankalp-shell-') || name.startsWith('sankalp-runtime-')
              )
              .map((name) => caches.delete(name))
          )
        )
        .catch(() => {})
    );
    return;
  }

  if (data.type === 'CACHE_TEACHER_AVATAR' && typeof data.url === 'string' && data.url.startsWith('http')) {
    const avatarUrl = data.url;
    event.waitUntil(
      caches.open(AVATAR_CACHE).then(async (cache) => {
        try {
          const existing = await cache.match(avatarUrl);
          if (existing) return;
          const keys = await cache.keys();
          await Promise.all(keys.map((k) => cache.delete(k)));
          const resp = await fetch(new Request(avatarUrl, { mode: 'cors', credentials: 'omit' }));
          if (resp && (resp.ok || resp.type === 'opaque')) {
            await cache.put(avatarUrl, resp.clone());
          }
        } catch {
          // Non-fatal offline/CORS error
        }
      })
    );
  } else if (data.type === 'CLEAR_TEACHER_AVATAR') {
    event.waitUntil(caches.delete(AVATAR_CACHE).catch(() => {}));
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Never intercept API proxy routes, service worker updates, or Vite dev HMR internals
  if (
    url.pathname === '/sw.js' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/@vite') ||
    url.pathname.startsWith('/__vite')
  ) {
    return;
  }

  // External CDN assets (KaTeX, Google Fonts, Iconify): Cache-First + Background Refresh
  if (
    url.origin !== self.location.origin &&
    CDN_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))
  ) {
    event.respondWith(
      caches.open(CDN_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const networkPromise = fetch(request)
          .then((resp) => {
            if (resp && (resp.ok || resp.type === 'opaque')) {
              cache.put(request, resp.clone()).catch(() => {});
            }
            return resp;
          })
          .catch(() => cached);
        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const fresh = await networkPromise;
        return fresh || new Response('', { status: 504 });
      })
    );
    return;
  }

  // Serve cached permanent Teacher Avatar from AVATAR_CACHE even when 100% offline
  if (url.hostname === 'res.cloudinary.com') {
    event.respondWith(
      caches.open(AVATAR_CACHE).then(async (cache) => {
        const cached = await cache.match(request.url);
        if (cached) return cached;
        return fetch(request).catch(() => new Response('', { status: 404 }));
      })
    );
    return;
  }

  // Bypass Firebase / Cloudinary / External AI APIs (handled by IndexedDB + SDKs)
  if (
    url.origin !== self.location.origin &&
    BYPASS_HOSTS.some((h) => url.hostname.endsWith(h))
  ) {
    return;
  }

  // Only cache same-origin app shell & static assets
  if (url.origin !== self.location.origin) return;

  // Dual-PWA Manifests: Network-First (2s timeout) -> Cache Fallback
  if (url.pathname === '/manifest.json' || url.pathname === '/manifest-admin.json') {
    event.respondWith(
      caches.open(APP_SHELL_CACHE).then(async (cache) => {
        try {
          const fresh = await fetchWithTimeout(request, 2000, { cache: 'no-cache' });
          if (fresh && fresh.ok) {
            cache.put(request, fresh.clone()).catch(() => {});
          }
          return fresh;
        } catch {
          const cached = await cache.match(request);
          return (
            cached ||
            new Response('{}', {
              status: 503,
              headers: { 'Content-Type': 'application/manifest+json' },
            })
          );
        }
      })
    );
    return;
  }

  // SPA Navigation requests (/ or /admin) & /index.html: Network-First (2000ms, no-store) -> /index.html fallback
  if (request.mode === 'navigate' || url.pathname === '/index.html') {
    event.respondWith(
      caches.open(APP_SHELL_CACHE).then(async (cache) => {
        try {
          const fresh = await fetchWithTimeout(request, 2000, { cache: 'no-store' });
          if (fresh && fresh.ok && fresh.type === 'basic') {
            cache.put('/index.html', fresh.clone()).catch(() => {});
            if (url.pathname === '/' || url.pathname === '/admin') {
              cache.put(url.pathname, fresh.clone()).catch(() => {});
            }
            return fresh;
          }
        } catch {
          // Offline or timeout — serve cached shell immediately
        }

        const cachedShell =
          (await cache.match('/index.html')) ||
          (await cache.match('/')) ||
          (await cache.match(request));
        if (cachedShell) return cachedShell;

        return new Response(buildOfflineRecoveryHtml(), {
          status: 503,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      })
    );
    return;
  }

  // Same-origin Vite hashed bundles (/assets/*) & static JS/CSS/Fonts/Icons: Cache-First + Background Refresh
  event.respondWith(
    caches.open(APP_SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const networkFetch = fetch(request)
        .then((resp) => {
          if (resp && resp.ok && resp.type === 'basic') {
            cache.put(request, resp.clone()).catch(() => {});
          }
          return resp;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }

      const fresh = await networkFetch;
      if (fresh) return fresh;
      return new Response('', { status: 504 });
    })
  );
});

// ====================================================================
// WHATSAPP-STYLE BACKGROUND SYNC FOR OFFLINE CHAT OUTBOX
// ====================================================================
function openOutboxDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OUTBOX_DB_NAME, OUTBOX_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        db.createObjectStore(OUTBOX_STORE, { keyPath: 'clientMsgId' });
      }
      if (!db.objectStoreNames.contains(OUTBOX_META_STORE)) {
        db.createObjectStore(OUTBOX_META_STORE, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGetAll(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function idbDelete(db, storeName, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function flushOutboxInServiceWorker() {
  let db;
  try {
    db = await openOutboxDb();
    const meta = await idbGet(db, OUTBOX_META_STORE, 'rtdb_config');
    const items = await idbGetAll(db, OUTBOX_STORE);
    if (!items.length || !meta || !meta.databaseURL) return;

    const baseUrl = String(meta.databaseURL).replace(/\/+$/, '');
    const authQuery = meta.idToken ? `?auth=${encodeURIComponent(meta.idToken)}` : '';
    const sorted = items.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    for (const item of sorted) {
      if (!item || !item.clientMsgId || !item.rtdbPath || !item.messagePayload) continue;
      const cleanPath = String(item.rtdbPath).replace(/^\/+|\/+$/g, '');
      const putUrl = `${baseUrl}/${cleanPath}/${encodeURIComponent(item.clientMsgId)}.json${authQuery}`;

      try {
        const res = await fetch(putUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item.messagePayload),
        });
        if (!res.ok) continue;

        // Also keep chat preview metadata up to date
        if (item.metaUpdatePath && item.metaUpdatePayload) {
          const metaPath = String(item.metaUpdatePath).replace(/^\/+|\/+$/g, '');
          await fetch(`${baseUrl}/${metaPath}.json${authQuery}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item.metaUpdatePayload),
          }).catch(() => {});
        }

        await idbDelete(db, OUTBOX_STORE, item.clientMsgId);

        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
          client.postMessage({
            type: 'OUTBOX_ITEM_FLUSHED',
            clientMsgId: item.clientMsgId,
            groupId: item.groupId,
          });
        }
      } catch {
        // Still offline or transient error — keep in outbox for next sync
      }
    }
  } catch {
    // Non-fatal SW outbox failure — foreground online listener will flush
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === 'flush-chat-outbox') {
    event.waitUntil(flushOutboxInServiceWorker());
  }
});

// Level-1 Mobile Status-Bar Notification Click -> Focus/Open Installed PWA directly to target tab
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetPath =
    (event.notification &&
      event.notification.data &&
      typeof event.notification.data.url === 'string' &&
      event.notification.data.url) ||
    '/?tab=home';

  const resolvedUrl = new URL(targetPath, self.location.origin).href;
  const tabMatch = targetPath.match(/[?&]tab=([a-z_]+)/i);
  const targetTab = tabMatch ? tabMatch[1] : 'home';

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        for (const client of clientList) {
          if (client.url.startsWith(self.location.origin) && !client.url.includes('/admin')) {
            client.postMessage({ type: 'NAVIGATE_TAB', tab: targetTab });
            if ('focus' in client) {
              return client.focus();
            }
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(resolvedUrl);
        }
        return undefined;
      })
  );
});
