// The build injects only static bundle URLs. API responses and project data never enter this cache.
const assets = new Set(globalThis.virtaAssets);
const version = "virta-shell-" + globalThis.virtaVersion;
globalThis.addEventListener("install", (event) => {
  event.waitUntil(globalThis.caches.open(version).then((cache) => cache.addAll([...assets])));
});
globalThis.addEventListener("activate", (event) => {
  event.waitUntil(
    globalThis.caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("virta-shell-") && key !== version)
            .map((key) => globalThis.caches.delete(key)),
        ),
      ),
  );
});
globalThis.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== globalThis.location.origin) return;
  const editor = request.mode === "navigate" && url.pathname.startsWith("/p/");
  if (!editor && !assets.has(url.pathname)) return;
  event.respondWith(
    fetch(request).catch(async (error) => {
      const response = await (
        await globalThis.caches.open(version)
      ).match(editor ? "/" : url.pathname);
      if (!response) throw error;
      return response;
    }),
  );
});
