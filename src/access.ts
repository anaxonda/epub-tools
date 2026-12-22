// How pages from sites that block other websites get here: dala's browser
// extension (detected on this page) and dala's bookmarklet (which can't be
// detected, so the page remembers when a page last came through it).
//
// With "Save my books in this browser" off, that is kept in memory for the
// tab only. Other epub-tools tabs hear about it over a BroadcastChannel: the
// bookmarklet opens a new tab, and "Check it works" waits in the first one.

import { extensionVersion, inExtension } from "./extension-page.ts";
import { onPage } from "./tools.ts";

export type ExtensionInfo = { version?: string; capabilities: string[] };

const KEY = "epub-tools:bookmarklet";
const listeners = new Set<() => void>();
const changed = () => {
	for (const listener of listeners) {
		listener();
	}
};
/** Calls `listener` whenever the extension or the bookmarklet's state changes. */
export function onAccessChange(listener: () => void) {
	listeners.add(listener);
}

// ---- the extension

let extension: ExtensionInfo | null = inExtension ? { version: extensionVersion(), capabilities: [] } : null;
let detecting: Promise<ExtensionInfo | null> | undefined;

export const extensionInfo = () => extension;

function normal(info: unknown): ExtensionInfo | null {
	if (!info || typeof info !== "object") {
		return null;
	}
	const { version, capabilities } = info as { version?: unknown; capabilities?: unknown };
	return {
		version: typeof version === "string" && version ? version : undefined,
		capabilities: Array.isArray(capabilities) ? capabilities.map(String) : [],
	};
}

/** The extension's mark on this page (older versions: data-dala="1"). */
function marker(): ExtensionInfo | null {
	const data = document.documentElement.dataset;
	if (data.dalaExtension !== undefined) {
		return { version: /\d/.test(data.dalaExtension) ? data.dalaExtension : undefined, capabilities: [] };
	}
	return data.dala === "1" ? { capabilities: [] } : null;
}

/** Asks the extension's content script: {type:"dala:ping"} → {type:"dala:pong", version, capabilities}. */
function ping(timeout: number): Promise<ExtensionInfo | null> {
	return new Promise((resolve) => {
		const done = (info: ExtensionInfo | null) => {
			clearTimeout(timer);
			removeEventListener("message", listen);
			resolve(info);
		};
		const listen = (event: MessageEvent) => {
			if (event.source === window && event.data?.type === "dala:pong") {
				done(normal(event.data));
			}
		};
		addEventListener("message", listen);
		const timer = setTimeout(() => done(null), timeout);
		window.postMessage({ type: "dala:ping" }, location.origin);
	});
}

/**
 * Finds the extension: dala's extensionInfo() when the bundle has it, else
 * the ping, else the page mark. Never throws; null when there's none.
 */
export function detectExtension(timeout = 1200): Promise<ExtensionInfo | null> {
	detecting ??= inExtension ? Promise.resolve(extension) : (async () => {
		let info: ExtensionInfo | null = null;
		// biome-ignore lint/suspicious/noExplicitAny: an untyped bundle
		let dala: Record<string, any> | undefined;
		try {
			dala = await onPage("dala");
		} catch {}
		try {
			info = normal(typeof dala?.extensionInfo === "function" ? await dala.extensionInfo(timeout) : await ping(timeout));
		} catch {}
		if (!info) {
			let present = false;
			try {
				present = Boolean(await dala?.extensionPresent?.());
			} catch {}
			info = marker() ?? (present ? { capabilities: [] } : null);
		}
		if (info) {
			extension = info;
			changed();
		}
		return extension;
	})();
	return detecting;
}

// the content script may mark the page after it has loaded
new MutationObserver(() => {
	const found = marker();
	if (found && !extension) {
		extension = found;
		changed();
	}
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-dala", "data-dala-extension"] });

// ---- the bookmarklet

let saving = true;
let lastUsed: number | undefined;
let checking: number | undefined;
let checked = false;

const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("epub-tools") : undefined;
channel?.addEventListener("message", (event: MessageEvent) => {
	const data = event.data as { type?: string; at?: unknown } | undefined;
	if (data?.type === "bookmarklet" && typeof data.at === "number") {
		used(data.at);
	}
});

function stored(): number | undefined {
	try {
		const value = JSON.parse(localStorage.getItem(KEY) ?? "null") as { at?: unknown } | null;
		return typeof value?.at === "number" ? value.at : undefined;
	} catch {
		return undefined;
	}
}
function store() {
	try {
		if (saving && lastUsed !== undefined) {
			localStorage.setItem(KEY, JSON.stringify({ at: lastUsed }));
		} else if (!saving) {
			localStorage.removeItem(KEY);
		}
	} catch {}
}

/** Follows "Save my books in this browser": on keeps it in localStorage, off in this tab only. */
export function setSaving(save: boolean) {
	saving = save;
	if (save) {
		lastUsed = Math.max(lastUsed ?? 0, stored() ?? 0) || undefined;
	}
	store();
	changed();
}

/** When a page last came through the bookmarklet (ms), if known. */
export const bookmarkletUsed = () => lastUsed;

function used(at: number) {
	lastUsed = Math.max(lastUsed ?? 0, at);
	if (checking !== undefined) {
		// any page that arrives while checking shows it works
		checking = undefined;
		checked = true;
	}
	store();
	changed();
}

/** A page arrived through the bookmarklet in this tab. */
export function noteBookmarklet(at = Date.now()) {
	used(at);
	channel?.postMessage({ type: "bookmarklet", at });
}

/** How a received page came: the capture says (newer dala), or the extension isn't here. */
export async function viaOf(capture: { via?: unknown }): Promise<"bookmarklet" | "extension"> {
	if (capture.via === "bookmarklet" || capture.via === "extension") {
		return capture.via;
	}
	return (await detectExtension()) ? "extension" : "bookmarklet";
}

// ---- "Check it works"

export function startCheck() {
	checking = Date.now();
	checked = false;
	changed();
}
/** The check page arrived in this tab. */
export function checkPassed() {
	checking = undefined;
	checked = true;
	changed();
}
export const checkState = (): "idle" | "waiting" | "ok" => (checked ? "ok" : checking !== undefined ? "waiting" : "idle");
