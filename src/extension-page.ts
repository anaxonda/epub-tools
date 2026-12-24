// epub-tools packaged inside dala's extension, as its "Reading queue & books"
// page. There the extension reads the pages itself (with the reader's logins,
// and no other site's permission needed), the popup's queue can be brought in,
// and books its downloads kept are moved to My books.

import { onPage } from "./tools.ts";
import type { Capture } from "./types.ts";

/** Whether this page is one of the extension's own. */
export const inExtension = /^(moz|chrome)-extension:$/.test(location.protocol);

// biome-ignore lint/suspicious/noExplicitAny: the browsers' extension API
const api = (): any => {
	// biome-ignore lint/suspicious/noExplicitAny: as above
	const all = globalThis as any;
	return all.browser?.runtime?.id ? all.browser : all.chrome;
};

export const extensionVersion = (): string => api().runtime.getManifest().version;

type State = { tab?: number; queue: string[]; drafts: number };
/** The popup's queue, and how many downloads didn't finish. */
export async function extensionState(): Promise<State> {
	const state = (await api().runtime.sendMessage({ action: "dala-tools-state" }).catch(() => undefined)) as State | undefined;
	return state ?? { queue: [], drafts: 0 };
}

let fetcher: unknown;
/** Reads a page the extension's way: open tab, request, background tab, relay. */
export async function captureHere(url: string, onArchived: (url: string, timestamp: string) => void): Promise<Capture> {
	const dala = await onPage("dala");
	fetcher ??= dala.extensionFetcher({
		onSource: (source: { url: string; timestamp?: string }) => {
			if (source.timestamp) {
				onArchived(source.url, source.timestamp);
			}
		},
	});
	return dala.capture(url, { fetcher });
}

/** Pages sent by the popup: one waiting in the address, and later ones while this tab is open. */
export async function onSentPages(add: (capture: Capture) => Promise<void> | void) {
	const take = async (key: string) => {
		if (!key.startsWith("dalaCapture:")) {
			return;
		}
		const found = (await api().storage.local.get(key))[key];
		await api().storage.local.remove(key);
		for (const capture of [found].flat().filter(Boolean) as (Capture & { html?: string })[]) {
			await add(capture);
		}
	};
	const { tab } = await extensionState();
	api().runtime.onMessage.addListener((message: { action?: string; key?: string }, _sender: unknown, respond: (answer: unknown) => void) => {
		if (message?.action !== "dala-tools" || document.hidden === undefined) {
			return;
		}
		respond({ tab });
		if (message.key) {
			void take(message.key);
		}
	});
	const key = new URLSearchParams(location.search).get("capture");
	if (key) {
		history.replaceState(null, "", location.pathname);
		await take(key);
	}
}

/** The popup's downloads follow "Save my books in this browser" too. */
export function keepDownloads(save: boolean) {
	if (inExtension) {
		localStorage.setItem("dala:persist", String(save));
	}
}

type Kept = { id: string; title: string; bytes: ArrayBuffer };
/** Books the extension's downloads kept, moved one by one into My books. */
export async function moveKeptBooks(put: (title: string, epub: Uint8Array) => Promise<void>): Promise<number> {
	const db = await new Promise<IDBDatabase | undefined>((resolve) => {
		const request = indexedDB.open("dala");
		// never create it: that's the job page's to do
		request.onupgradeneeded = () => request.transaction?.abort();
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => resolve(undefined);
	});
	if (!db) {
		return 0;
	}
	const run = <T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>) =>
		new Promise<T>((resolve, reject) => {
			const tx = db.transaction("books", mode);
			const request = work(tx.objectStore("books"));
			tx.oncomplete = () => resolve(request.result);
			tx.onabort = () => reject(tx.error);
		});
	let moved = 0;
	try {
		for (const book of await run<Kept[]>("readonly", (store) => store.getAll())) {
			await put(book.title, new Uint8Array(book.bytes));
			await run("readwrite", (store) => store.delete(book.id));
			moved++;
		}
	} finally {
		db.close();
	}
	return moved;
}

/** The reader's page with its script, and its voices' engine, from the extension: nothing else runs there. */
export function packagedReader(html: string): string {
	const at = html.lastIndexOf("<script>");
	const end = html.indexOf("</script>", at);
	if (at < 0 || end < 0) return html;
	const page = `${html.slice(0, at)}<script src="${new URL("reader.js", location.href).href}">${html.slice(end)}`;
	return page.replace("<html ", `<html data-speech="${new URL("speech/speech.js", location.href).href}" `);
}
