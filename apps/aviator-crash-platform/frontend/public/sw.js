// Minimal service worker for Aviator Crash Platform PWA.
// Registered in src/main.tsx: navigator.serviceWorker.register("/sw.js", { scope: "/" })
const CACHE_NAME = "aviator-crash-platform-v2";

// Activate new builds immediately and take control of open pages.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

// Network-first for same-origin app-shell GET requests, with a cache
// fallback for offline use. API, WebSocket and download traffic is never
// cached: those must always reach the live backend.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith("/v1/") ||
    url.pathname.startsWith("/ws") ||
    url.pathname.startsWith("/download") ||
    url.pathname === "/healthz"
  ) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        if (request.mode === "navigate") {
          const shell = await caches.match("/index.html");
          if (shell) return shell;
        }
        return new Response("Offline", {
          status: 503,
          statusText: "Offline",
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }),
  );
});

// --- Push notifications ---------------------------------------------------
// Payload shape from the backend: { title, body, type, data, url }.
self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "Aviator Crash", body: event.data ? event.data.text() : "" };
  }
  const title = payload.title || "Aviator Crash";
  const options = {
    body: payload.body || "",
    icon: "/assets/icons/icon-192x192.png",
    badge: "/assets/icons/icon-32x32.png",
    tag: payload.type || "aviator",
    data: { url: payload.url || "/", ...(payload.data || {}) },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ("focus" in client) {
          if ("navigate" in client) client.navigate(target);
          return client.focus();
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});
