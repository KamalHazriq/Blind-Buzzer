import { defineConfig, type Plugin } from 'vite';
import { APP_NAME } from './src/config.ts';

const base = (globalThis as any).process?.env?.BASE_PATH || '/blind-buzzer/';

/** Emits manifest.webmanifest and a service worker that precaches every built file. */
function pwa(): Plugin {
  return {
    name: 'gut-clock-pwa',
    transformIndexHtml: (html) => html.replaceAll('%APP_NAME%', APP_NAME),
    generateBundle(_opts, bundle) {
      const manifest = {
        name: APP_NAME,
        short_name: 'Buzzer Game',
        description: 'Watch the timer, lose the digits, stop it by feel.',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#16111f',
        theme_color: '#16111f',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      };
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: JSON.stringify(manifest, null, 2) });
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const precache = ['./', 'index.html', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'fonts/archivo-latin.woff2', 'fonts/archivo-latin-ext.woff2', ...files];
      const version = Date.now().toString(36);
      const sw = `// generated at build time
const CACHE = 'gutclock-${version}';
const PRECACHE = ${JSON.stringify([...new Set(precache)])};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
// Keep the previous version's cache too: a page that was open during a deploy still needs its old lazy chunks.
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => {
    const old = keys.filter((k) => k.startsWith('gutclock-') && k !== CACHE).sort().reverse();
    return Promise.all(old.slice(1).map((k) => caches.delete(k)));
  }).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Pages: network first, so a new deploy is picked up on the next open. Offline falls back to the cache.
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('index.html', copy)); }
      return res;
    }).catch(() => caches.match('index.html')));
    return;
  }
  e.respondWith(
    caches.match(req, { ignoreSearch: true, ignoreVary: true }).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok && res.type === 'basic') { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => (req.mode === 'navigate' ? caches.match('index.html') : Response.error())))
  );
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: sw });
    },
  };
}

export default defineConfig({
  base,
  plugins: [pwa()],
  // shown in Settings so two devices can check they run the same version
  define: { __BUILD__: JSON.stringify(new Date().toISOString().slice(0, 16).replace('T', ' ')) },
  build: { target: 'es2020', sourcemap: false },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
} as any);
