// Keeps the site working offline once visited. The site's files are one
// version (named by their contents): a new version is fetched in the
// background and waits until the page asks for it, so a page never mixes two
// versions. Word lists are kept once used. Requests to other sites (articles,
// translators, Wiktionary, the relay) are left alone.

const VERSION = "__VERSION__";
const FILES = __FILES__;
const SITE = `epub-tools-site-${VERSION}`;
const EXTRA = "epub-tools-extra";

self.addEventListener("install", (event) => {
	// past the browser's own cache, so the files are all from this version
	event.waitUntil(caches.open(SITE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" })))));
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((key) => key.startsWith("epub-tools-site-") && key !== SITE).map((key) => caches.delete(key))))
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("message", (event) => {
	if (event.data === "skip-waiting") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
	const { request } = event;
	const url = new URL(request.url);
	if (request.method !== "GET" || url.origin !== location.origin || !(url.href.startsWith(self.registration.scope) || url.pathname.includes("/lib/speech/"))) return;
	event.respondWith(
		(async () => {
			const own = await (await caches.open(SITE)).match(request, { ignoreSearch: true });
			if (own) return own;
			const extra = await caches.open(EXTRA);
			try {
				const response = await fetch(request);
				if (response.ok && /\/(dictionaries|speech)\//.test(url.pathname)) await extra.put(request, response.clone());
				return response;
			} catch (error) {
				const kept = await extra.match(request, { ignoreSearch: true });
				if (kept) return kept;
				throw error;
			}
		})(),
	);
});
