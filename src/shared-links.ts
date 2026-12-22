// Links shared from other apps: Android's Share menu (the installed app is a
// share target) and an iPhone Shortcut, which opens this page at #add=<link>.
// A phone opens a new tab each time, so a tab that already has a list of links
// takes them; its list would otherwise be scattered over tabs.

import { parseLinks, sharedText } from "./util.ts";

/** Any page can link here: no more than someone would share at once. */
const MOST = 20;

type Tab = {
	/** Puts links in this tab's list. */
	add(links: string[]): void;
	/** This tab is making a list of links (so it takes links from another tab). */
	collecting(): boolean;
	say(text: string, action?: { label: string; run: () => void }): void;
};
type Message = { ask: string } | { here: string; tab: string } | { give: string[]; tab: string; id: string } | { taken: string };

let arrived = location.href;
const first = sharedText(arrived);
if (first !== undefined) {
	// out of the address, so a reload doesn't add them again
	const url = new URL(arrived);
	for (const name of ["url", "text", "title"]) url.searchParams.delete(name);
	history.replaceState(history.state, "", url.pathname + url.search);
}

export function initSharedLinks(tab: Tab) {
	const me = crypto.randomUUID();
	const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("epub-tools-links") : undefined;
	const send = (message: Message) => channel?.postMessage(message);
	channel?.addEventListener("message", ({ data }: MessageEvent) => {
		if (typeof data?.ask === "string" && tab.collecting()) {
			send({ here: data.ask, tab: me });
		} else if (Array.isArray(data?.give) && data.tab === me) {
			tab.add(data.give.map(String));
			send({ taken: data.id });
		}
	});
	/** Resolves with the first answer that fits, or undefined after a moment. */
	const reply = <T,>(pick: (data: Record<string, unknown>) => T | undefined) =>
		new Promise<T | undefined>((resolve) => {
			const done = (value?: T) => {
				clearTimeout(timer);
				channel?.removeEventListener("message", listen);
				resolve(value);
			};
			const listen = ({ data }: MessageEvent) => {
				const value = pick(data ?? {});
				if (value !== undefined) done(value);
			};
			const timer = setTimeout(done, 400);
			channel?.addEventListener("message", listen);
		});

	const take = async (text: string, elsewhere: boolean) => {
		const links = parseLinks(text).slice(0, MOST);
		if (!links.length) {
			tab.say("There was no link in what was shared.");
			return;
		}
		if (elsewhere && channel) {
			const id = crypto.randomUUID();
			const found = reply((data) => (data.here === id ? String(data.tab) : undefined));
			send({ ask: id });
			const other = await found;
			if (other) {
				const taken = reply((data) => (data.taken === id ? true : undefined));
				send({ give: links, tab: other, id });
				if (await taken) {
					tab.say("Added to the list in your other epub-tools tab.", { label: "Add here instead", run: () => tab.add(links) });
					return;
				}
			}
		}
		tab.add(links);
	};
	if (first !== undefined) {
		void take(first, true);
	}
	// the page was already open: the address changed, or the installed app was opened with a link
	addEventListener("hashchange", () => {
		const text = sharedText(location.href);
		if (text !== undefined) {
			history.replaceState(history.state, "", location.pathname + location.search);
			void take(text, false);
		}
	});
	(window as { launchQueue?: { setConsumer(use: (launch: { targetURL?: string }) => void): void } }).launchQueue?.setConsumer(({ targetURL }) => {
		if (!targetURL || targetURL === arrived) {
			arrived = ""; // this page's own opening, handled above
			return;
		}
		const text = sharedText(targetURL);
		if (text !== undefined) void take(text, false);
	});
}
