// Maket requires its local server for document and agent operations. The
// service worker deliberately owns no offline asset cache: caching the
// workspace shell while its server is unavailable would present a misleading,
// unusable application and risks stale release assets. Failed navigations
// receive a minimal inline fallback response instead.
const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
<meta name="text-scale" content="scale" />
<meta name="color-scheme" content="light dark" />
<title>Maket — Offline</title>
<style>
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; font-family: system-ui, sans-serif; padding: 1.5rem; box-sizing: border-box; }
  main { max-width: 26rem; text-align: center; }
  h1 { font-size: 1.25rem; margin: 0 0 0.5rem; }
  p { margin: 0; opacity: 0.8; line-height: 1.5; }
</style>
</head>
<body>
<main>
  <h1>Maket server unavailable</h1>
  <p>The local Maket server could not be reached. Start or reconnect the server and reload this page.</p>
</main>
</body>
</html>`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
	event.waitUntil(self.clients.claim());
});
self.addEventListener("fetch", (event) => {
	if (event.request.mode !== "navigate") return;
	event.respondWith(
		fetch(event.request).catch(
			() =>
				new Response(OFFLINE_HTML, {
					status: 503,
					headers: {
						"Content-Type": "text/html; charset=utf-8",
						"Cache-Control": "no-store",
					},
				}),
		),
	);
});
