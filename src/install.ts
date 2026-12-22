// The page as an app: kept for offline use by a service worker (sw.js), and
// installable. On iPhone and iPad an app on the Home Screen has quirks this
// file knows about: its own library, separate from Safari's; plain downloads
// that can get stuck; a sign-in that may not find its way back.

import { inExtension } from "./extension-page.ts";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const ua = navigator.userAgent;
export const onApple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

/** Opened as an app rather than in a browser tab. */
export const installed = () =>
	(navigator as { standalone?: boolean }).standalone === true || matchMedia("(display-mode: standalone)").matches;

/** An iPhone or iPad Home Screen app: files go through the share sheet. */
export const homeScreenApp = () => onApple && installed();

type InstallPrompt = Event & { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: string }> };
let ask: InstallPrompt | undefined;

/** Settings → Install as an app: a button where the browser offers one, else its steps. */
export function initInstall() {
	const section = $("install");
	if (inExtension) {
		section.hidden = true;
		return;
	}
	const show = () => {
		const done = installed();
		$("install-done").hidden = !done;
		$("install-button").hidden = done || !ask;
		$("install-ios").hidden = done || !onApple;
		$("install-other").hidden = done || onApple || Boolean(ask);
		$("install-apple-note").hidden = !onApple;
	};
	addEventListener("beforeinstallprompt", (event) => {
		event.preventDefault();
		ask = event as InstallPrompt;
		show();
	});
	addEventListener("appinstalled", () => {
		ask = undefined;
		show();
	});
	$("install-button").addEventListener("click", async () => {
		const prompt = ask;
		ask = undefined; // it can be shown once
		await prompt?.prompt();
		show();
	});
	show();
}

/**
 * Works offline once visited. A new version waits until the user reloads, so
 * the page never mixes two versions' files.
 */
export function keepOffline(offer: (reload: () => void) => void) {
	if (inExtension || !("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) {
		return;
	}
	const workers = navigator.serviceWorker;
	// reload only when asked, not when the first one takes over on a first visit
	let updating = false;
	workers.addEventListener("controllerchange", () => {
		if (updating) {
			updating = false;
			location.reload();
		}
	});
	workers
		.register("sw.js")
		.then((registration) => {
			const check = () => {
				const waiting = registration.waiting;
				if (waiting && workers.controller) {
					offer(() => {
						updating = true;
						waiting.postMessage("skip-waiting");
					});
				}
			};
			check();
			registration.addEventListener("updatefound", () => {
				registration.installing?.addEventListener("statechange", check);
			});
			// an app can stay open for days
			document.addEventListener("visibilitychange", () => {
				if (document.visibilityState === "visible") registration.update().catch(() => {});
			});
		})
		.catch(() => {
			// not available here (private browsing): the page works as before
		});
}
