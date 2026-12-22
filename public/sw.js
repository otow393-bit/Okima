self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open("okima3-text1")
      .then((c) => c.addAll(["/font.woff2", "/icon192.png", "/offline.html"])),
  ),
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (
    u.origin !== location.origin ||
    u.pathname.startsWith("/api/") ||
    e.request.method !== "GET"
  )
    return;
  if (e.request.mode === "navigate")
    e.respondWith(fetch(e.request).catch(() => caches.match("/offline.html")));
  else if (["/font.woff2", "/icon192.png"].includes(u.pathname))
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
