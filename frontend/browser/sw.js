// Adds cross-origin isolation headers, which GitHub Pages can't send, so speech recognition can use every core.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (new URL(r.url).origin !== self.location.origin || (r.cache === "only-if-cached" && r.mode !== "same-origin")) return;
  e.respondWith(
    fetch(r).then((res) => {
      if (res.type === "opaque" || res.type === "opaqueredirect" || res.status === 0) return res;
      if (res.redirected && r.mode === "navigate") return Response.redirect(res.url);
      const headers = new Headers(res.headers);
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      headers.set("Cross-Origin-Embedder-Policy", "require-corp");
      headers.set("Cross-Origin-Resource-Policy", "same-origin");
      const empty = [204, 205, 304].includes(res.status);
      return new Response(empty ? null : res.body, { status: res.status, statusText: res.statusText, headers });
    }),
  );
});
