// binly service worker: keeps the app shell available offline.
// API calls are never cached; the collector app queues pickups itself when offline.
const CACHE = "binly-shell-v1";
const SHELL = ["/collector", "/household", "/ward", "/partner", "/assets/binly.css", "/assets/binly.js", "/assets/icon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.pathname.startsWith("/api/")) return;
  const isFont = url.hostname.includes("fonts.g");
  if (url.origin !== location.origin && !isFont) return;
  // network first, fall back to cache (so updates show immediately when online)
  e.respondWith(
    fetch(e.request)
      .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); } return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match(url.pathname)))
  );
});
