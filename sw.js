const CACHE_NAME = 'ledgerflow-cache-v53';
const ASSETS = [
  './',
  'index.html',
  'manifest.json',
  'icon-192.png',
  'icon-512.png',
  'js/config.js?v=25',
  'js/auto-cloud.js?v=44',
  'https://cdn.tailwindcss.com',
  'https://cdn.jsdelivr.net/npm/chart.js',
  'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght=300;400;500;600;700&display=swap'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      Promise.all(
        ASSETS.map(url => {
          // Cross-origin CDN assets (Tailwind, Chart.js, fonts) don't send CORS
          // headers, so fetch them in no-cors mode to cache the opaque response.
          // cache.addAll() with cors mode would reject and abort the whole
          // install — failing every future offline load.
          const isCrossOrigin = new URL(url, self.location.href).origin !== self.location.origin;
          return cache.add(new Request(url, { mode: isCrossOrigin ? 'no-cors' : 'cors' })).catch(() => {});
        })
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => {
      return Promise.all(
        keys.map(key => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;

  // Never cache or intercept API/function requests. Cloud bootstrap and sync
  // must always reach Vercel Functions so a stale service-worker response
  // can never turn a healthy backend into a cached 404.
  const requestUrl = new URL(request.url);
  // Requests to other origins are not application assets.
  if (requestUrl.origin !== self.location.origin) return;
  
  if (
    requestUrl.origin === self.location.origin &&
    requestUrl.pathname.startsWith('/api/')
  ) {
    // Do not synthesize a successful API response while offline.
    event.respondWith(fetch(request, { cache: 'no-store' }).catch(() =>
      new Response(JSON.stringify({status:'error',message:'Network unavailable; cloud request was not sent.'}),
        {status:503,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})
    ));
  
    return;
  }

  // Navigation (the HTML page): network-first so mobile clients always pull the
  // latest app when online, falling back to the cache when offline. This is what
  // fixes "works on laptop but not mobile" — a stale cache-first index.html no
  // longer survives a new deployment.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          const responseToCache = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(request, responseToCache));
          return response;
        })
        .catch(() =>
          caches.match(request).then(cached =>
            cached ||
            caches.match(request, { ignoreSearch: true }).then(c2 =>
              c2 || caches.match('./').then(home => home || new Response('Offline', {status:503,headers:{'Content-Type':'text/plain'}}))
            )
          )
        )
    );
    return;
  }

    /*
     * JavaScript and CSS application files must always use the network first.
     *
     * A cache-first response can cause index.html to use newly deployed code
     * while auto-cloud.js remains an older cached version.
     */
    if (
      requestUrl.origin ===
        self.location.origin &&
      (
        requestUrl.pathname.endsWith('.js') ||
        requestUrl.pathname.endsWith('.css')
      )
    ) {
      event.respondWith(
        fetch(request)
          .then(
            response => {
              if (
                response &&
                response.ok
              ) {
                const responseToCache =
                  response.clone();
  
                caches
                  .open(
                    CACHE_NAME
                  )
                  .then(
                    cache =>
                      cache.put(
                        request,
                        responseToCache
                      )
                  );
              }
  
              return response;
            }
          )
          .catch(() => caches.match(request).then(cached => cached || new Response('Offline', {status:503,headers:{'Content-Type':'text/plain'}})))
      );
  
      return;
    }
  
    /*
     * Static assets such as icons and images can safely use cache-first.
     */
    event.respondWith(
      caches
        .match(
          request
        )
        .then(
          cachedResponse => {
            if (
              cachedResponse
            ) {
              return cachedResponse;
            }
  
            return fetch(
              request
            )
              .then(
                response => {
                  if (
                    !response ||
                    !response.ok
                  ) {
                    return response;
                  }
  
                  const responseToCache =
                    response.clone();
  
                  if (
                    request.url.startsWith(
                      self.location.origin
                    )
                  ) {
                    caches
                      .open(
                        CACHE_NAME
                      )
                      .then(
                        cache =>
                          cache.put(
                            request,
                            responseToCache
                          )
                      );
                  }
  
                  return response;
                }
              ).catch(() => new Response('Offline', {status:503,headers:{'Content-Type':'text/plain'}}));
          }
        )
    );
});
