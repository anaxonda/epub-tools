// The page: three steps (what you have, what to do with it, and making a
// new book when that's what was chosen), My books and Settings. It only wires things together: every EPUB is made, changed,
// read and stored by the two tool bundles (dala for web pages, bitextual
// for translations, conversions, the reader and the saved books), run in a
// worker through tools.ts.

import {
	bookmarkletUsed,
	checkPassed,
	checkState,
	detectExtension,
	extensionInfo,
	noteBookmarklet,
	onAccessChange,
	setSaving,
	startCheck,
	viaOf,
} from "./access.ts";
import { deleteReadAloud, readAloudSize } from "./read-aloud.ts";
import { homeScreenApp, initInstall, keepOffline } from "./install.ts";
import { captureHere, extensionState, inExtension, keepDownloads, moveKeptBooks, onSentPages, packagedReader } from "./extension-page.ts";
import {
	connectOpenRouter,
	finishOpenRouter,
	getKey,
	type KeyProvider,
	keyStatus,
	onKeysChange,
	PROVIDER_NAMES,
	setKey,
	VOICES_ONLY,
} from "./keys.ts";
import { putPending, takePending } from "./pending.ts";
import { type Prepared, saveFile, sendHelp, shareButton, shareSheet } from "./share.ts";
import { initSharedLinks } from "./shared-links.ts";
import { call, onPage, ToolFailure } from "./tools.ts";
import type {
	BookEntry,
	BookInfo,
	BookMeta,
	Capture,
	Estimate,
	Omitted,
	StoredBook,
} from "./types.ts";
import {
	browserLanguage,
	searchTargets,
	TARGETS,
	targetNames,
	CHECK_PAGE,
	captureSummary,
	describeBook,
	describeEstimate,
	describeQueue,
	fileBase,
	fileKind,
	formatSize,
	isCheckPage,
	languageName,
	parseLinks,
	recommendedWay,
	type Row,
	siteOf,
	usedAgo,
	type Way,
} from "./util.ts";

/** theme.js, which runs before the page is drawn */
declare const siteTheme: { choice(): "system" | "light" | "dark"; choose(value: string): void };

const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
	...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
	const node = Object.assign(document.createElement(tag), props);
	node.append(...children);
	return node;
};

// ------------------------------------------------------------------ state

type FileInput = {
	kind: "file";
	name: string;
	bytes: Uint8Array;
	info: BookInfo;
	/** the saved book it is (opened from My books, or saved when something was chosen) */
	into?: string;
	/** saved just now, from this page (shown on the card) */
	saved?: boolean;
};
type LinksInput = { kind: "links" };

type Book = {
	id?: string;
	title: string;
	master: Uint8Array;
	original?: Uint8Array;
	meta: BookMeta;
};

const state = {
	input: undefined as FileInput | LinksInput | undefined,
	rows: [] as Row[],
	translation: undefined as { name: string; bytes: Uint8Array } | undefined,
	result: undefined as Book | undefined,
	madeFrom: "",
	running: undefined as AbortController | undefined,
	save: localStorage.getItem("epub-tools:save") !== "off",
};

const MEDIA_EPUB = "application/epub+zip";

// ------------------------------------------------------------------ errors and toasts

function message(error: unknown): string {
	if (error instanceof ToolFailure || error instanceof Error) {
		return error.message;
	}
	return String(error);
}
function codeOf(error: unknown): string | undefined {
	return (error as { code?: string } | undefined)?.code;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
/** A short note at the bottom; with `action`, a button in it (such as Undo). */
function toast(text: string, action?: { label: string; run: () => void; ms?: number }) {
	const box = $("toast");
	clearTimeout(toastTimer);
	box.replaceChildren(text);
	if (action) {
		const button = el("button", { type: "button", className: "link", textContent: action.label });
		button.addEventListener("click", () => {
			clearTimeout(toastTimer);
			box.hidden = true;
			action.run();
		});
		box.append(" · ", button);
	}
	box.hidden = false;
	toastTimer = setTimeout(() => {
		box.hidden = true;
	}, action?.ms ?? 3500);
}

function showError(id: string, error: unknown) {
	const box = $(id);
	if (error === undefined) {
		box.hidden = true;
		box.textContent = "";
		return;
	}
	box.textContent = message(error);
	box.hidden = false;
}

// ------------------------------------------------------------------ step 1: what to read

const fileInput = $<HTMLInputElement>("file");
const linksBox = $<HTMLTextAreaElement>("links");

fileInput.addEventListener("change", () => {
	const file = fileInput.files?.[0];
	fileInput.value = "";
	if (file) {
		void openFile(file);
	}
});

const drop = $("drop");
for (const type of ["dragenter", "dragover"]) {
	drop.addEventListener(type, (event) => {
		event.preventDefault();
		drop.classList.add("over");
	});
}
for (const type of ["dragleave", "drop"]) {
	drop.addEventListener(type, () => drop.classList.remove("over"));
}
drop.addEventListener("drop", (event) => {
	event.preventDefault();
	const file = event.dataTransfer?.files?.[0];
	if (file) {
		void openFile(file);
		return;
	}
	const text =
		event.dataTransfer?.getData("text/uri-list") ||
		event.dataTransfer?.getData("text/plain");
	if (text) {
		addLinks(text);
	}
});
// a file dropped anywhere else shouldn't open in the tab
for (const type of ["dragover", "drop"]) {
	window.addEventListener(type, (event) => event.preventDefault());
}

async function openFile(file: File) {
	showError("input-error", undefined);
	const bytes = new Uint8Array(await file.arrayBuffer());
	const kind = fileKind(file.name, bytes.subarray(0, 128));
	if (kind === "backup") {
		await importBackup(bytes);
		return;
	}
	if (kind === "unknown") {
		showError(
			"input-error",
			"That isn't a file this page can open. Choose an EPUB, a PDF, a reader page (.html) or a My books backup (.zip).",
		);
		return;
	}
	if (kind === "pdf") {
		$("summary").textContent = "Reading the PDF…";
		try {
			const dala = await onPage("dala");
			const capture = await dala.fromPdf(bytes.slice(), { name: file.name });
			const { epub } = await dala.makeEpub([capture], { ...dalaOptions() });
			$("summary").textContent = "";
			await chooseFile(file.name.replace(/\.pdf$/i, "") + ".epub", new Uint8Array(epub));
		} catch (error) {
			$("summary").textContent = "";
			showError("input-error", error);
		}
		return;
	}
	await chooseFile(file.name, bytes);
}

/** A book to do something with: its card, and the choices for it. Nothing opens yet. */
async function chooseFile(name: string, bytes: Uint8Array, into?: string, then?: Choice) {
	$("summary").textContent = "Reading the book…";
	try {
		const info = await call<BookInfo>("bitextual", "describeEpub", [
			bytes.slice(),
		]);
		state.input = { kind: "file", name, bytes, info, into };
		state.rows = [];
		state.translation = undefined;
		$("translation-label").textContent = "Choose the published translation";
		$("summary").textContent = "";
		setChoice(then);
	} catch (error) {
		$("summary").textContent = "";
		showError(
			"input-error",
			codeOf(error) === "drm"
				? "This book is locked (DRM), so it can't be opened here. Use a DRM-free copy."
				: error,
		);
		return;
	}
	clearResult();
	render();
	$("step-do").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

$("chosen-clear").addEventListener("click", () => {
	state.input = undefined;
	state.rows = [];
	$("summary").textContent = "";
	setChoice(undefined);
	clearResult();
	render();
});

/**
 * Saves the opened book in My books (once), when something is chosen for
 * it: its choices are there later too. A book opened from My books is
 * already there; the same file opened again is found, not saved twice.
 */
const keeping = new WeakMap<object, Promise<string | undefined>>();
function keepOpened(): Promise<string | undefined> {
	const input = state.input;
	if (input?.kind !== "file") {
		return Promise.resolve(undefined);
	}
	if (input.into) {
		return Promise.resolve(input.into);
	}
	// one save per opened book, even when a choice and Make it both ask at once
	let pending = keeping.get(input);
	if (!pending) {
		pending = saveOpened(input).finally(() => keeping.delete(input));
		keeping.set(input, pending);
	}
	return pending;
}

async function saveOpened(input: Extract<NonNullable<typeof state.input>, { kind: "file" }>): Promise<string | undefined> {
	const info = input.info;
	try {
		const entries = await call<BookEntry[]>("books", "list", [state.save]);
		const same = entries.find((e) => e.title === (info.title || input.name) && e.meta?.source === input.name && e.meta?.bytes === input.bytes.length);
		const id =
			same?.id ??
			(await call<string>("books", "put", [
				state.save,
				{
					title: info.title || input.name,
					master: input.bytes.slice(),
					meta: { ...metaOf(info), source: input.name, bytes: input.bytes.length },
				},
			]));
		if (state.input === input) {
			input.into = id;
			input.saved = true;
		}
		void renderBooks();
		render();
		return id;
	} catch (error) {
		toast(message(error));
		return undefined;
	}
}

const metaOf = (info: BookInfo): BookMeta => ({
	language: info.language,
	translationLanguage: info.translationLanguage,
	author: info.author,
	kind: info.kind,
	chapters: info.chapters?.length,
	machine: info.machine,
});

// links: pasted, typed, dropped, or handed over by the bookmarklet or the extension
linksBox.addEventListener("paste", () =>
	setTimeout(() => {
		if (parseLinks(linksBox.value).length) {
			addLinks(linksBox.value);
		}
	}),
);
linksBox.addEventListener("input", () => {
	$<HTMLButtonElement>("add-links").disabled = !parseLinks(linksBox.value).length;
});
linksBox.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey) {
		event.preventDefault();
		addLinks(linksBox.value);
	}
});
$("add-links").addEventListener("click", () => addLinks(linksBox.value));

function addLinks(text: string) {
	const links = parseLinks(text);
	if (!links.length) {
		showError(
			"input-error",
			"No links found. Paste addresses that start with https://",
		);
		return;
	}
	showError("input-error", undefined);
	linksBox.value = "";
	$<HTMLButtonElement>("add-links").disabled = true;
	startLinks();
	for (const url of links) {
		if (state.rows.some((row) => row.url === url)) {
			continue;
		}
		const row: Row = { url, status: "busy" };
		state.rows.push(row);
		void fetchRow(row);
	}
	render();
}

function startLinks(keep = false) {
	if (state.input?.kind !== "links") {
		state.input = { kind: "links" };
		setChoice("book");
		if (!keep) {
			clearResult();
		}
	}
}

/** "ask" | "always" | "never": whether blocked links go through dala's relay */
function relayUse(): string {
	// inside the extension, its own options decide
	return inExtension ? "never" : localStorage.getItem("epub-tools:relay") ?? "always";
}
/** The first time the relay is used without being asked for, say so (once). */
function relayNotice() {
	if (!localStorage.getItem("epub-tools:relay-noted")) {
		$("relay-note").hidden = false;
	}
}
function relayNoted() {
	localStorage.setItem("epub-tools:relay-noted", "1");
	$("relay-note").hidden = true;
}
type RelayConfig = { url: string; turnstileSiteKey: string };
/** The reader's own relay (Settings), if they set one; else the shared one is used. */
function ownRelay(): RelayConfig | undefined {
	try {
		return (JSON.parse(localStorage.getItem("epub-tools:own-relay") ?? "null") as RelayConfig | null) ?? undefined;
	} catch {
		return undefined;
	}
}
let relayFetcher: unknown;
const archivedAt = new Map<string, string>();
/** One relay fetcher for the page (it keeps a short session after the Cloudflare check). */
async function getRelay() {
	if (!relayFetcher) {
		const dala = await onPage("dala");
		relayFetcher = dala.relay({
			...(ownRelay() ? dala.validateRelayConfig(ownRelay()) : dala.defaultRelayConfig),
			consented: true,
			appName: "epub-tools",
			addHint: "Open the page and tap the bookmarklet.",
			onSource: ({ url, timestamp }: { url: string; timestamp?: string }) => {
				if (timestamp) archivedAt.set(url, timestamp);
			},
			onError: (error: Error) => toast(error.message),
		});
	}
	return relayFetcher;
}
const extensionBusy = new Set<Promise<void>>();
/** Whether the extension here can fetch a link for this page (older versions can't). */
const extensionFetches = () => Boolean(extensionInfo()?.capabilities.includes("capture-url"));
/**
 * A page this site can't read itself, fetched by the extension with the
 * reader's own logins. Undefined when there's none, or it couldn't and the
 * relay may still; a page that needs a login throws, as the relay has none.
 */
async function viaExtension(url: string): Promise<Capture | undefined> {
	await detectExtension();
	if (!extensionFetches()) {
		return undefined;
	}
	// it takes three at a time, and refuses more
	while (extensionBusy.size >= 3) {
		await Promise.race(extensionBusy);
	}
	const work = onPage("dala").then((dala) => dala.extensionCapture(url) as Promise<Capture>);
	const settled: Promise<void> = work.then(
		() => {},
		() => {},
	).then(() => {
		extensionBusy.delete(settled);
	});
	extensionBusy.add(settled);
	try {
		return await work;
	} catch (error) {
		if (codeOf(error) === "login") {
			throw error;
		}
		return undefined;
	}
}
/** A blocked link, fetched on this page through the relay. */
async function relayRow(row: Row) {
	row.status = "busy";
	row.message = "via the relay…";
	render();
	try {
		const dala = await onPage("dala");
		row.capture = (await dala.capture(row.url, { fetcher: await getRelay() })) as Capture;
		Object.assign(row, captureSummary(row.capture));
		row.status = "ok";
		row.relayed = true;
		row.archived = archivedAt.get(row.url);
		row.message = undefined;
		void fetchArticle(row);
	} catch (error) {
		// what's left is opening the page: renderQueue says how
		row.status = "blocked";
		row.message = `The relay couldn't get it: ${message(error)}`;
	}
	render();
}

/** The other pages in the list, to see whether a thread's article is among them. */
const listed = () => state.rows.flatMap((r) => (r.capture ? [r.capture] : []));

/**
 * The article a thread links to, fetched with it: directly, else through the
 * relay when that's allowed (`relay`: the person asked for it on this row).
 */
async function fetchArticle(row: Row, relay = false) {
	const dala = await onPage("dala");
	const linked = row.capture && dala.linkedStatus?.(row.capture, listed());
	if (!linked || linked.ready || (row.article && !relay)) {
		return;
	}
	const article: NonNullable<Row["article"]> = { url: linked.url, status: "busy" };
	row.article = article;
	const viaRelay = async () => {
		article.capture = (await dala.capture(article.url, { fetcher: await getRelay() })) as Capture;
		article.relayed = true;
		article.archived = archivedAt.get(article.url);
	};
	const work = async () => {
		try {
			if (inExtension) {
				article.capture = await captureHere(article.url, (url, at) => archivedAt.set(url, at));
				article.archived = archivedAt.get(article.url);
			} else if (relay) {
				await viaRelay();
			} else {
				try {
					article.capture = await call<Capture>("dala", "capture", [article.url, {}], { long: 1 });
				} catch (error) {
					if (codeOf(error) !== "cors") {
						throw error;
					}
					article.capture = await viaExtension(article.url);
					article.extension = Boolean(article.capture);
					if (!article.capture) {
						if (relayUse() !== "always") {
							throw error;
						}
						relayNotice();
						await viaRelay();
					}
				}
			}
			article.status = "ok";
		} catch (error) {
			article.status = ["cors", "login"].includes(codeOf(error) ?? "") ? "blocked" : "failed";
			article.message = message(error);
		}
		render();
	};
	article.done = work();
	render();
	return article.done;
}

async function fetchRow(row: Row) {
	row.status = "busy";
	row.message = undefined;
	render();
	if (inExtension) {
		try {
			row.capture = await captureHere(row.url, (url, at) => archivedAt.set(url, at));
			Object.assign(row, captureSummary(row.capture));
			row.status = "ok";
			row.archived = archivedAt.get(row.url);
			void fetchArticle(row);
		} catch (error) {
			row.status = codeOf(error) === "cors" ? "blocked" : "failed";
			row.message = row.status === "blocked" ? "The extension couldn't read it" : message(error);
		}
		render();
		return;
	}
	try {
		row.capture = await call<Capture>("dala", "capture", [row.url, {}], { long: 1 });
		Object.assign(row, captureSummary(row.capture));
		row.status = "ok";
		void fetchArticle(row);
	} catch (error) {
		row.status = codeOf(error) === "cors" ? "blocked" : "failed";
		// a blocked row says what to do in renderQueue
		row.message = row.status === "blocked" ? undefined : message(error);
		if (row.status === "blocked") {
			row.status = "busy";
			try {
				row.capture = await viaExtension(row.url);
			} catch (denied) {
				row.message = message(denied);
			}
			if (row.capture) {
				Object.assign(row, captureSummary(row.capture));
				row.status = "ok";
				row.extension = true;
				void fetchArticle(row);
			} else {
				row.status = "blocked";
				if (!row.message && relayUse() === "always") {
					relayNotice();
					return relayRow(row);
				}
			}
		}
	}
	render();
}

/** A page captured by the bookmarklet or the extension. */
async function received(capture: Capture) {
	const check = isCheckPage(capture.url);
	if (check || (await viaOf(capture)) === "bookmarklet") {
		noteBookmarklet();
	}
	if (check) {
		// only checking the bookmarklet: not a page to read
		checkPassed();
		render();
		toast("✓ Bookmarklet works");
		return;
	}
	startLinks();
	const existing = state.rows.find((row) => row.url === capture.url);
	const about = captureSummary(capture);
	if (existing) {
		Object.assign(existing, about);
		existing.capture = capture;
		existing.status = "ok";
		existing.message = undefined;
		void fetchArticle(existing);
	} else {
		const row: Row = { url: capture.url, status: "ok", capture, ...about };
		state.rows.push(row);
		void fetchArticle(row);
	}
	render();
	toast(`Added “${about.title || siteOf(capture.url)}”`);
}

/** dala's linkedStatus, once dala is loaded on the page (it is by the time pages arrive). */
let linkedStatus: ((thread: Capture, all: Capture[]) => { url: string; ready: boolean; label: string; hint?: string } | undefined) | undefined;

const archivedText = (at: string) => `archived copy (${at.slice(0, 4)}-${at.slice(4, 6)}-${at.slice(6, 8)})`;

function renderQueue() {
	const list = $("queue");
	list.replaceChildren();
	list.hidden = state.input?.kind !== "links" || !state.rows.length;
	for (const row of state.rows) {
		const status = { busy: "…", ok: "✓", blocked: "⚠", failed: "✗" }[
			row.status
		];
		const cls = {
			busy: "busy",
			ok: "ok",
			blocked: "warn",
			failed: "bad",
		}[row.status];
		const title = row.title || siteOf(row.url);
		const remove = el("button", {
			type: "button",
			className: "x",
			title: "Remove",
			ariaLabel: `Remove ${title}`,
			textContent: "×",
		});
		remove.addEventListener("click", () => {
			state.rows = state.rows.filter((r) => r !== row);
			if (!state.rows.length) {
				state.input = undefined;
			}
			render();
		});
		const detail = el("small", {
			textContent:
				row.status === "blocked"
					? `${row.message ? row.message.replace(/\.?$/, ".") : "This site needs the bookmarklet or extension."} `
					: row.message ??
				[
					siteOf(row.url),
					row.comments ? `${row.comments} comments` : undefined,
					row.status === "busy" ? "loading…" : undefined,
				]
					.filter(Boolean)
					.join(" · "),
		});
		// an HN or Reddit thread whose article is on another site: "Open article" until it's added
		const linked = row.capture && linkedStatus ? linkedStatus(row.capture, listed()) : undefined;
		const article = linked && !linked.ready ? row.article : undefined;
		if (article?.status === "ok") {
			detail.append(" · ", el("span", { className: "linked ok", textContent: "Article ✓" }));
			if (article.extension) detail.append(" via the extension");
			if (article.relayed) detail.append(" ", article.archived ? archivedText(article.archived) : "via relay");
		} else if (article?.status === "busy") {
			detail.append(" · fetching the article…");
		} else if (linked) {
			const note = linked.ready
				? el("span", { className: "linked ok", textContent: linked.label })
				: el("a", { className: "linked", href: linked.url, target: "_blank", rel: "noopener noreferrer", textContent: linked.label });
			detail.append(" · ", note);
			if (article?.status === "blocked" && relayUse() !== "never") {
				const viaRelay = el("button", { type: "button", className: "link", textContent: "Fetch the article through the relay" });
				viaRelay.addEventListener("click", () => void fetchArticle(row, true));
				detail.append(" · ", viaRelay);
			}
			if (article?.status === "failed" && article.message) detail.append(" · ", article.message);
			else if (linked.hint) detail.append(" · ", linked.hint);
		}
		if (row.extension) {
			detail.append(" · via the extension");
		}
		if (row.relayed || row.archived) {
			detail.append(" · ", row.archived ? archivedText(row.archived) : "via relay");
		}
		if (row.status === "blocked" && relayUse() !== "never") {
			const viaRelay = el("button", { type: "button", className: "link", textContent: row.message ? "Try the relay again" : "Fetch it through the relay" });
			viaRelay.addEventListener("click", () => void relayRow(row));
			detail.append(viaRelay, " · or ");
		}
		if (row.status === "blocked") {
			const open = el("a", { href: row.url, target: "_blank", rel: "noopener", textContent: "Open it" });
			detail.append(open, inExtension ? ", then choose Add page in the extension." : extensionInfo() ? " and use the extension." : " and tap the bookmarklet.");
		}
		const text = el("div", { className: "t" }, el("b", { textContent: title }), detail);
		if (row.status === "failed") {
			const retry = el("button", {
				type: "button",
				className: "link",
				textContent: "Try again",
			});
			retry.addEventListener("click", () => fetchRow(row));
			text.append(retry);
		}
		const handle = el("button", {
			type: "button",
			className: "grip",
			title: "Drag to reorder (or Alt+↑/↓)",
			ariaLabel: `Move ${title}`,
			textContent: "⋮⋮",
		});
		handle.addEventListener("pointerdown", (event) => startDrag(event, row));
		handle.addEventListener("keydown", (event) => {
			if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) {
				return;
			}
			event.preventDefault();
			moveRow(row, state.rows.indexOf(row) + (event.key === "ArrowUp" ? -1 : 1));
			(document.querySelector(`#queue li[data-url="${CSS.escape(row.url)}"] .grip`) as HTMLElement | null)?.focus();
		});
		const li = el(
			"li",
			{ className: cls, title: row.url },
			handle,
			el("span", { className: "st", textContent: status, ariaLabel: row.status }),
			text,
			remove,
		);
		li.dataset.url = row.url;
		list.append(li);
	}
	list.classList.toggle("sortable", state.rows.length > 1);
}

/** The queue's order is the book's order: a row moved to `to`. */
function moveRow(row: Row, to: number) {
	const from = state.rows.indexOf(row);
	const at = Math.max(0, Math.min(state.rows.length - 1, to));
	if (from < 0 || from === at) {
		return;
	}
	state.rows.splice(from, 1);
	state.rows.splice(at, 0, row);
	renderQueue();
}

/** Dragging a row by its grip, with a mouse or a finger. */
function startDrag(event: PointerEvent, row: Row) {
	if (event.button) {
		return;
	}
	event.preventDefault();
	const list = $("queue");
	const handle = event.currentTarget as HTMLElement;
	handle.setPointerCapture?.(event.pointerId);
	list.classList.add("dragging");
	const move = (e: PointerEvent) => {
		const items = [...list.querySelectorAll<HTMLElement>("li")];
		const over = items.findIndex((item) => {
			const box = item.getBoundingClientRect();
			return e.clientY >= box.top && e.clientY < box.bottom;
		});
		const from = state.rows.indexOf(row);
		if (over >= 0 && over !== from) {
			// move the row itself (not a redraw), so the grip keeps the pointer
			state.rows.splice(from, 1);
			state.rows.splice(over, 0, row);
			const item = items[from] as HTMLElement;
			const target = items[over] as HTMLElement;
			list.insertBefore(item, over > from ? target.nextSibling : target);
		}
	};
	const item = handle.closest("li");
	item?.classList.add("moving");
	const end = () => {
		list.classList.remove("dragging");
		item?.classList.remove("moving");
		removeEventListener("pointermove", move);
		removeEventListener("pointerup", end);
		removeEventListener("pointercancel", end);
		renderQueue();
	};
	addEventListener("pointermove", move);
	addEventListener("pointerup", end);
	addEventListener("pointercancel", end);
}

/** The way in for sites that block other websites, for this browser. */
const way: Way = recommendedWay(navigator.userAgent, navigator.maxTouchPoints ?? 0);

/**
 * Under the links: whether pages from sites that block other websites can
 * come in, and how to set that up. Only for links, never for a file.
 */
function renderAccess() {
	const line = $("access");
	const checkedHere = checkState() === "ok" && !state.input;
	const blocked = state.rows.some((row) => row.status === "blocked" || row.article?.status === "blocked");
	// with the relay on, links just work: the extension and bookmarklet only come up for a page it couldn't read
	const relayed = relayUse() === "always";
	line.hidden = !((state.input?.kind === "links" && state.rows.length && (blocked || !relayed)) || checkedHere);
	if (line.hidden) {
		return;
	}
	const used = bookmarkletUsed();
	const setup = $("access-setup");
	let mark = "✓";
	let text: string;
	let kind = "ok";
	if (extensionInfo()) {
		text = "Extension connected — any site works, including ones you're logged into.";
	} else if (used !== undefined) {
		text = relayed && !checkedHere
			? "To add a page that couldn't be fetched, open it and tap your bookmarklet."
			: `Bookmarklet set up (used ${usedAgo(used)}) — open an article and tap it to add it here.`;
	} else {
		mark = relayed ? "" : "⚠";
		kind = blocked && !relayed ? "warn" : "tip";
		text = `${
			relayUse() === "always"
				? "To add a page that couldn't be fetched, or one you're logged into, set up"
				: "Most news sites and blogs block other websites from reading them. To add those, set up"
		} ${way === "extension" ? "the extension or the bookmarklet" : "the bookmarklet"} (30 seconds).`;
	}
	line.className = `access ${kind}`;
	$("access-mark").textContent = mark;
	$("access-text").textContent = text;
	setup.hidden = kind === "ok";
	$("access-mark").hidden = !mark;
	setup.dataset.way = way;
}
$("access-setup").addEventListener("click", () => openSettings(way));

// the ⓘ notes on the kinds of file: a popover next to its button
for (const pop of document.querySelectorAll<HTMLElement>(".info-pop")) {
	const button = document.querySelector<HTMLElement>(`.info[popovertarget="${pop.id}"]`);
	if (!button) {
		continue;
	}
	if (typeof pop.togglePopover !== "function") {
		// a browser without popovers: the note as a toast
		button.addEventListener("click", () => toast([...pop.querySelectorAll("p")].map((p) => p.textContent).join(" ")));
		continue;
	}
	pop.addEventListener("toggle", (event) => {
		if ((event as ToggleEvent).newState !== "open") {
			button.setAttribute("aria-expanded", "false");
			return;
		}
		const at = button.getBoundingClientRect();
		const width = pop.offsetWidth;
		const height = pop.offsetHeight;
		const left = Math.min(Math.max(12, at.left + at.width / 2 - width / 2), innerWidth - width - 12);
		const below = at.bottom + 8;
		const top = below + height > innerHeight - 12 && at.top - height - 8 > 12 ? at.top - height - 8 : below;
		pop.style.left = `${Math.round(left)}px`;
		pop.style.top = `${Math.round(Math.max(12, top))}px`;
		// set last, so "expanded" also means "placed"
		button.setAttribute("aria-expanded", "true");
	});
	button.setAttribute("aria-expanded", "false");
}
// the popover's place is where its button was: a scroll closes it
addEventListener("scroll", () => {
	for (const pop of document.querySelectorAll<HTMLElement>(".info-pop:popover-open")) {
		pop.hidePopover();
	}
}, { passive: true });

// ------------------------------------------------------------------ step 2: what to do with it

type Choice = "read" | "translate" | "pair" | "apart" | "deliver" | "book" | "book-translate";
const choiceInputs = [
	...document.querySelectorAll<HTMLInputElement>('input[name="do"]'),
];
const choice = () => choiceInputs.find((input) => input.checked)?.value as Choice | undefined;
function setChoice(wanted: Choice | undefined) {
	for (const input of choiceInputs) {
		input.checked = input.value === wanted;
	}
}
/** The choices that make a new book (and so have a Make it step). */
const makesBook = (c: Choice | undefined) => c === "translate" || c === "pair" || c === "apart" || c === "book" || c === "book-translate";
/** Machine translation in place of the original, rather than next to it. */
const translationOnly = () => document.querySelector<HTMLInputElement>('input[name="keep"]:checked')?.value === "translation";
for (const input of document.querySelectorAll('input[name="keep"]')) {
	input.addEventListener("change", () => render());
}
const translating = () => choice() === "translate" || choice() === "book-translate";
for (const input of choiceInputs) {
	input.addEventListener("change", () => {
		clearResult();
		if (state.input?.kind === "file" && input.value !== "read") {
			// its choices stay at hand in My books
			void keepOpened();
		}
		render();
		if (input.value === "deliver") {
			renderDeliver();
		}
	});
	// "Read it" opens the reader, also when it was already the choice
	input.addEventListener("click", () => {
		if (input.value === "read") {
			void readOpened();
		}
	});
}

/** The opened file as a book (the one saved in My books, once it is). */
function openedItem(): Item | undefined {
	const input = state.input;
	if (input?.kind !== "file") {
		return undefined;
	}
	const meta: BookMeta = { ...metaOf(input.info), source: input.name };
	const title = input.info.title || input.name;
	return {
		id: input.into,
		title,
		meta,
		hasOriginal: false,
		info: input.info,
		load: async () => ({ id: input.into, title, master: input.bytes, meta }),
	};
}

async function readOpened() {
	if (state.input?.kind !== "file") {
		return;
	}
	await keepOpened();
	const item = openedItem();
	if (item) {
		await openReader(state.input.bytes, item.title, item.id, item);
	}
}

/** "Download as… / Send": the formats, and the share sheet, for the opened book. */
function renderDeliver() {
	const item = openedItem();
	const box = $("deliver-actions");
	if (!item) {
		box.replaceChildren();
		return;
	}
	const share = shareButton("Send / Share…", async () => prepare(await item.load(), defaultFormat(item.meta)), (error) => toast(message(error)));
	share.classList.replace("secondary", "primary");
	box.replaceChildren(downloadMenu(item, true), share);
}

/** The book and language already warned about: it's in that language already. */
let sameLanguageAsked = "";
/** The language to translate into, chosen from a searchable list. */
const target = { value: "en" };
{
	const button = $("target");
	const dialog = $<HTMLDialogElement>("languages");
	const search = $<HTMLInputElement>("language-search");
	const list = $("language-list");
	const mine = browserLanguage(navigator.languages ?? [navigator.language]);
	// codes the old menu used
	const renamed: Record<string, string> = { zh: "zh-CN", nb: "no", nn: "no" };
	const known = (code: string | null | undefined) => {
		const now = renamed[code ?? ""] ?? code ?? "";
		return TARGETS.includes(now) ? now : undefined;
	};
	const recent = (): string[] => {
		try {
			return (JSON.parse(localStorage.getItem("epub-tools:recent-targets") ?? "[]") as string[]).filter((code) => TARGETS.includes(code));
		} catch {
			return [];
		}
	};
	const show = () => {
		$("target-name").textContent = targetNames(target.value).name;
	};
	const pick = (code: string) => {
		target.value = code;
		localStorage.setItem("epub-tools:target", code);
		localStorage.setItem("epub-tools:recent-targets", JSON.stringify([code, ...recent().filter((c) => c !== code)].slice(0, 4)));
		show();
		dialog.close();
		render();
	};
	const row = (code: string) => {
		const { name, own } = targetNames(code);
		const item = el("button", { type: "button", className: "language" }, el("span", { textContent: name }), el("span", { className: "own", lang: code, dir: "auto", textContent: own }));
		item.dataset.code = code;
		item.setAttribute("aria-pressed", String(code === target.value));
		item.addEventListener("click", () => pick(code));
		return item;
	};
	const all = [...TARGETS].sort((a, b) => targetNames(a).name.localeCompare(targetNames(b).name));
	const fill = () => {
		const found = searchTargets(all, search.value);
		const first = search.value.trim() ? [] : [...new Set([target.value, ...recent(), known(mine) ?? "en"])];
		list.replaceChildren(
			...(first.length ? [el("h3", { textContent: "Recent" }), ...first.map(row), el("h3", { textContent: "All languages" })] : []),
			...found.map(row),
		);
		list.scrollTop = 0;
		$("language-none").hidden = found.length > 0;
	};
	button.addEventListener("click", () => {
		search.value = "";
		fill();
		dialog.showModal();
		// a phone's keyboard would cover the list: there, search is a tap away
		if (matchMedia("(pointer: fine)").matches) {
			search.focus();
		} else {
			$("languages-title").focus();
		}
	});
	search.addEventListener("input", fill);
	dialog.addEventListener("click", (event) => {
		if (event.target === dialog) {
			dialog.close();
		}
	});
	dialog.addEventListener("keydown", (event) => {
		const rows = [...list.querySelectorAll<HTMLElement>(".language")];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		if (event.key === "Enter" && document.activeElement === search) {
			event.preventDefault();
			if (search.value.trim() && rows[0]?.dataset.code) {
				pick(rows[0].dataset.code);
			}
		} else if (event.key === "ArrowDown") {
			event.preventDefault();
			rows[Math.min(at + 1, rows.length - 1)]?.focus();
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			(at > 0 ? rows[at - 1] : search)?.focus();
		}
	});
	target.value = known(localStorage.getItem("epub-tools:target")) ?? known(mine) ?? "en";
	show();
}

const provider = $<HTMLSelectElement>("provider");
const model = $<HTMLInputElement>("model");
const baseUrl = $<HTMLInputElement>("base-url");
provider.value = localStorage.getItem("epub-tools:provider") ?? "google";
model.value = localStorage.getItem(`epub-tools:model:${provider.value}`) ?? "";
provider.addEventListener("change", () => {
	localStorage.setItem("epub-tools:provider", provider.value);
	model.value =
		localStorage.getItem(`epub-tools:model:${provider.value}`) ?? "";
	render();
});
model.addEventListener("change", () =>
	localStorage.setItem(`epub-tools:model:${provider.value}`, model.value.trim()),
);
model.addEventListener("input", () => scheduleEstimate());
baseUrl.addEventListener("change", () => render());

const keyInput = $<HTMLInputElement>("key");
const remember = $<HTMLInputElement>("remember");
const rememberSettings = $<HTMLInputElement>("remember-settings");
remember.addEventListener("change", () => {
	rememberSettings.checked = remember.checked;
});
rememberSettings.addEventListener("change", () => {
	remember.checked = rememberSettings.checked;
});
keyInput.addEventListener("change", () => {
	const key = keyInput.value.trim();
	keyInput.value = "";
	if (key && (provider.value === "openrouter" || provider.value === "openai")) {
		setKey(provider.value, key, remember.checked);
	}
});
$("key-forget").addEventListener("click", () => {
	if (provider.value === "openrouter" || provider.value === "openai") {
		setKey(provider.value, undefined, false);
	}
});
$("connect").addEventListener("click", async () => {
	// the page goes to OpenRouter and back: keep what's chosen meanwhile
	try {
		await putPending({
			input:
				state.input?.kind === "file"
					? { name: state.input.name, bytes: state.input.bytes, into: state.input.into }
					: undefined,
			links: state.rows.map((row) => row.url),
			translation: state.translation,
			choice: choice(),
		});
	} catch {}
	await connectOpenRouter(remember.checked);
});
onKeysChange(() => {
	render();
	renderKeysSettings();
});

/** The model settings for a tool call; the key only goes to its provider. */
function translator() {
	const p = provider.value;
	return {
		provider: p,
		key: p === "openrouter" || p === "openai" ? getKey(p) : undefined,
		model: model.value.trim() || undefined,
		baseUrl: p === "compatible" ? baseUrl.value.trim() : undefined,
	};
}
const needsKey = () =>
	(provider.value === "openrouter" || provider.value === "openai") &&
	!getKey(provider.value);

// chapters, for long books
const chaptersBox = $<HTMLDetailsElement>("chapters-box");
const chapterList = $("chapters");
function renderChapters() {
	const info = state.input?.kind === "file" ? state.input.info : undefined;
	const chapters = info?.chapters ?? [];
	chaptersBox.hidden = chapters.length < 2;
	if (chapterList.dataset.for !== (info?.title ?? "") + chapters.length) {
		chapterList.dataset.for = (info?.title ?? "") + chapters.length;
		chapterList.replaceChildren(
			...chapters.map((chapter, index) =>
				el(
					"li",
					{},
					el(
						"label",
						{},
						el("input", { type: "checkbox", checked: true, value: String(chapter.number ?? index + 1) }),
						el("span", { textContent: chapter.title || `Chapter ${index + 1}` }),
						el("small", { textContent: `${chapter.paragraphs} ¶` }),
					),
				),
			),
		);
	}
	const picked = chosenChapters();
	$("chapters-summary").textContent =
		picked === undefined
			? `All ${chapters.length}`
			: `${picked.length} of ${chapters.length}`;
}
function chosenChapters(): number[] | undefined {
	const boxes = [...chapterList.querySelectorAll<HTMLInputElement>("input")];
	const picked = boxes.filter((box) => box.checked).map((box) => Number(box.value));
	return picked.length === boxes.length ? undefined : picked;
}
chapterList.addEventListener("change", () => render());
$("chapters-all").addEventListener("click", () => {
	for (const box of chapterList.querySelectorAll("input")) box.checked = true;
	render();
});
$("chapters-none").addEventListener("click", () => {
	for (const box of chapterList.querySelectorAll("input")) box.checked = false;
	render();
});

/** The chapters to translate when the comments stay as they are; undefined for all. */
function withoutComments(chapters: BookInfo["chapters"]): number[] | undefined {
	if ($<HTMLInputElement>("translate-comments").checked) {
		return undefined;
	}
	// dala gives a page's comments (Hacker News, Reddit, Substack, blogs) their own chapter
	const kept = chapters.filter((chapter) => !/^(?:\S+ )?Comments$/.test(chapter.title.trim())).map((chapter) => chapter.number);
	return kept.length && kept.length < chapters.length ? kept : undefined;
}
function translateOptions(extra: Record<string, unknown> = {}) {
	const glossary = $<HTMLTextAreaElement>("opt-glossary").value.trim();
	return {
		...translator(),
		targetLanguage: target.value,
		chapters: chosenChapters(),
		glossary: glossary || undefined,
		// with saving off, finished batches aren't kept either
		cache: state.save ? undefined : false,
		appName: "epub-tools",
		appUrl: location.origin + location.pathname,
		...extra,
	};
}

// the estimate: what it costs and how long it takes
let estimateTimer: ReturnType<typeof setTimeout> | undefined;
let estimateFor = "";
function scheduleEstimate() {
	clearTimeout(estimateTimer);
	estimateTimer = setTimeout(updateEstimate, 250);
}
async function updateEstimate() {
	const line = $("estimate");
	if (choice() !== "translate" || state.input?.kind !== "file") {
		line.textContent = "";
		return;
	}
	const options = translateOptions();
	const key = JSON.stringify({ ...options, key: undefined, n: state.input.bytes.length });
	if (key === estimateFor) {
		return;
	}
	estimateFor = key;
	try {
		const prices = await pricesFor(options.provider, options.model);
		const estimate = await call<Estimate>("bitextual", "estimate", [
			state.input.bytes.slice(),
			{ provider: options.provider, chapters: options.chapters, prices },
		]);
		if (estimateFor === key) {
			line.textContent = describeEstimate(estimate);
		}
	} catch {
		line.textContent = "";
	}
}

/** OpenRouter's prices per token for a model, for the cost estimate (no key needed). */
let openRouterModels: Promise<Map<string, { input: number; output: number }>> | undefined;
async function pricesFor(p: string, wanted: string | undefined) {
	if (p !== "openrouter") {
		return undefined;
	}
	openRouterModels ??= fetch("https://openrouter.ai/api/v1/models")
		.then((response) => response.json())
		.then((data: { data?: { id: string; pricing?: { prompt?: string; completion?: string } }[] }) => {
			const map = new Map<string, { input: number; output: number }>();
			for (const m of data.data ?? []) {
				const input = Number(m.pricing?.prompt);
				const output = Number(m.pricing?.completion);
				if (Number.isFinite(input) && Number.isFinite(output)) {
					map.set(m.id, { input, output });
				}
			}
			const list = $("models");
			list.replaceChildren(...[...map.keys()].sort().map((id) => el("option", { value: id })));
			return map;
		})
		.catch(() => new Map());
	return (await openRouterModels).get(wanted || "openai/gpt-6-luna");
}

$("try").addEventListener("click", async () => {
	if (state.input?.kind !== "file") {
		toast("Choose a book first.");
		return;
	}
	if (needsKey()) {
		toast("Add a key or connect first.");
		return;
	}
	const button = $<HTMLButtonElement>("try");
	button.disabled = true;
	button.textContent = "Translating a few paragraphs…";
	try {
		const sample = await call<Uint8Array>(
			"bitextual",
			"translate",
			[state.input.bytes.slice(), translateOptions({ limit: 8 })],
			{ long: 1 },
		);
		await openReader(sample, `${state.input.info.title} (sample)`);
	} catch (error) {
		toast(message(error));
	} finally {
		button.disabled = false;
		button.textContent = "Try a few paragraphs";
	}
});

// published translation
const translationFile = $<HTMLInputElement>("translation");
translationFile.addEventListener("change", async () => {
	const file = translationFile.files?.[0];
	translationFile.value = "";
	if (file) {
		await chooseTranslation(file.name, new Uint8Array(await file.arrayBuffer()));
	}
});
async function chooseTranslation(name: string, bytes: Uint8Array) {
	state.translation = { name, bytes };
	try {
		const info = await call<BookInfo>("bitextual", "describeEpub", [bytes.slice()]);
		$("translation-label").textContent = `${info.title || name}${info.language ? ` · ${languageName(info.language)}` : ""}`;
	} catch (error) {
		state.translation = undefined;
		toast(codeOf(error) === "drm" ? "That translation is locked (DRM)." : message(error));
		$("translation-label").textContent = "Choose the translation";
	}
	render();
}
{
	const zone = $("drop-translation");
	zone.addEventListener("dragover", (event) => {
		event.preventDefault();
		zone.classList.add("over");
	});
	zone.addEventListener("dragleave", () => zone.classList.remove("over"));
	zone.addEventListener("drop", async (event) => {
		event.preventDefault();
		event.stopPropagation();
		zone.classList.remove("over");
		const file = event.dataTransfer?.files?.[0];
		if (file) {
			await chooseTranslation(file.name, new Uint8Array(await file.arrayBuffer()));
		}
	});
}
$("fill").addEventListener("change", () => render());
$("keep-unmatched").addEventListener("change", () => render());

// ------------------------------------------------------------------ step 3: options and making

function dalaOptions() {
	const from = $<HTMLInputElement>("opt-from").value;
	const to = $<HTMLInputElement>("opt-to").value;
	const summary = $<HTMLInputElement>("opt-summary").checked;
	const forum = $<HTMLInputElement>("opt-forum-on").checked;
	const t = translator();
	return {
		comments: $<HTMLSelectElement>("opt-comments").value,
		hnLookup: $<HTMLInputElement>("opt-hn").checked,
		archive: $<HTMLInputElement>("opt-archive").checked,
		// dala's names for the same services
		summary: summary
			? {
					provider: t.provider === "compatible" ? "local" : t.provider,
					key: t.key ?? "",
					model: t.model ?? "",
					endpoint: t.baseUrl ?? "",
					language: target.value,
				}
			: undefined,
		images: $<HTMLSelectElement>("opt-images").value,
		grayscale: $<HTMLInputElement>("opt-gray").checked,
		dates: from || to ? { start: from || undefined, end: to || undefined } : undefined,
		forum: forum ? { maxPages: Number($<HTMLInputElement>("opt-forum").value) || 10 } : undefined,
	};
}

const display = () => $<HTMLSelectElement>("opt-display").value as "footnote" | "inline";
const breaks = () => $<HTMLSelectElement>("opt-breaks").value;
const pageSize = () => $<HTMLSelectElement>("opt-page").value;

/** What a book is made of: with the same again, the button says "Make it again". */
const madeFrom = () =>
	JSON.stringify([
		state.input?.kind === "file" ? state.input.name : state.rows.filter((row) => row.status === "ok").map((row) => row.url),
		choice(),
	]);

/** Pages that are in the book leave the list; one that's missing something stays, to be completed. */
function takeUsed(used: Row[], omitted: Omitted[]) {
	const lacking = new Set(omitted.map((item) => item.url));
	const done = used.filter((row) => !lacking.has(row.url) && !(row.article && (row.article.status !== "ok" || lacking.has(row.article.url))));
	const what = choice();
	state.rows = state.rows.filter((row) => !done.includes(row));
	if (!state.rows.length) {
		state.input = undefined;
	}
	const line = $("result-used");
	line.hidden = !done.length;
	const back = el("button", { type: "button", className: "link", textContent: done.length === 1 ? "Put the link back" : `Put the ${done.length} links back` });
	back.addEventListener("click", () => {
		startLinks(true);
		state.rows = [...done, ...state.rows.filter((row) => !done.some((d) => d.url === row.url))];
		line.hidden = true;
		if (!choice()) {
			setChoice(what);
		}
		render();
	});
	line.replaceChildren(back);
}

function readyToMake(): string | undefined {
	const input = state.input;
	if (!input) {
		return "Choose a file or paste links first.";
	}
	if (input.kind === "links") {
		if (state.rows.some((row) => row.status === "busy")) {
			return "Loading the pages…";
		}
		if (!state.rows.some((row) => row.status === "ok")) {
			return "None of the pages could be read yet.";
		}
	}
	const c = choice();
	if (!makesBook(c)) {
		return "Choose what to do in step 2.";
	}
	if (translating() && needsKey()) {
		return "Add a key or connect in step 2.";
	}
	if (c === "pair" && !state.translation) {
		return "Choose the published translation in step 2.";
	}
	if (c === "pair" && $<HTMLInputElement>("fill").checked && needsKey()) {
		return "Filling gaps needs a key: add one under “Translate it”.";
	}
	if ((c === "translate" || c === "pair" || c === "apart") && chosenChapters()?.length === 0) {
		return "Choose at least one chapter.";
	}
	return undefined;
}

$("make").addEventListener("click", () => void make());
$("cancel").addEventListener("click", () => state.running?.abort());

/** What the last pairing or translating did, in the tool's words. */
const lastReport: string[] = [];
const onReport = (lines: string[]) => {
	lastReport.splice(0, lastReport.length, ...lines);
};

function progress(phase: string) {
	return (done: number, total: number, text?: string) => {
		$("bar").style.width = `${total ? Math.round((done / total) * 100) : 0}%`;
		$("progress-text").textContent = `${text || phase}${total > 1 ? ` · ${done} of ${total}` : ""}`;
	};
}

async function make() {
	const input = state.input;
	if (!input || readyToMake()) {
		return;
	}
	const controller = new AbortController();
	state.running = controller;
	const { signal } = controller;
	clearResult();
	showError("make-error", undefined);
	$("progress").hidden = false;
	$<HTMLButtonElement>("make").disabled = true;
	progress("Starting")(0, 1);
	const from = madeFrom();
	const used: Row[] = [];
	try {
		const sources: { title: string; epub: Uint8Array; omitted: Omitted[] }[] = [];
		if (input.kind === "links") {
			const ready = state.rows.filter((row) => row.status === "ok" && row.capture);
			progress("Fetching linked articles")(0, 1);
			await Promise.all(ready.map((row) => row.article?.done));
			used.push(...ready);
			signal.throwIfAborted();
			const captures = ready.map((row) => row.capture as Capture);
			// a thread's article goes in with its thread, unless it's in the list itself
			const { linkedStatus: statusOf } = await onPage("dala");
			const articleOf = new Map<Capture, Capture>();
			for (const row of ready) {
				if (row.article?.capture && !statusOf?.(row.capture, captures)?.ready) {
					articleOf.set(row.capture as Capture, row.article.capture);
				}
			}
			const each = $<HTMLSelectElement>("opt-split").value === "each";
			const groups = each ? captures.map((c) => [c]) : [captures];
			// pages that came through the relay get their pictures through it too, on this page
			const relayed = new Set(ready.flatMap((row) => [row.relayed && row.capture, row.article?.relayed && row.article.capture]));
			for (const pages of groups) {
				const articles = new Set(pages.flatMap((c) => articleOf.get(c) ?? []));
				const group = [...pages, ...articles];
				const made = group.some((c) => relayed.has(c))
					? ((await (await onPage("dala")).makeEpub(group, { ...dalaOptions(), fetcher: await getRelay(), signal })) as { epub: Uint8Array; omitted?: Omitted[] })
					: await call<{ epub: Uint8Array; omitted?: Omitted[] }>(
							"dala",
							"makeEpub",
							[group, dalaOptions()],
							{ long: 1, signal, onProgress: progress("Making the book") },
						);
				sources.push({
					title: group[0]?.title ?? "Articles",
					epub: made.epub,
					omitted: made.omitted ?? [],
				});
			}
		} else if (choice() === "apart") {
			showResult(await takeApart(input, signal));
			state.madeFrom = from;
			void renderBooks();
			return;
		} else {
			// the opened book is in My books: its translation goes into the same book
			await keepOpened();
			sources.push({ title: input.info.title, epub: input.bytes, omitted: [] });
		}
		const made: Book[] = [];
		for (const source of sources) {
			const original = source.epub;
			let master = original;
			const c = choice();
			if (translating() && !isBilingual(input)) {
				const { language, chapters } = await call<BookInfo>("bitextual", "describeEpub", [original.slice()]);
				const same = `${source.title}\n${target.value}`;
				if (language && language.split("-")[0]?.toLowerCase() === target.value.split("-")[0] && sameLanguageAsked !== same) {
					// a page can state its language wrongly, so a second press goes ahead
					sameLanguageAsked = same;
					throw new Error(`This looks like it's already in ${targetNames(target.value).name}. Choose another language under “Into”, or press Make it again to translate it anyway.`);
				}
				master = await call<Uint8Array>(
					"bitextual",
					"translate",
					[original.slice(), translateOptions(input.kind === "links" ? { chapters: withoutComments(chapters) } : {})],
					{ long: 1, signal, onProgress: progress("Translating"), onReport },
				);
				if (translationOnly()) {
					progress("Putting the translation in place")(0, 0);
					// what wasn't translated (comments, chapters left out) stays as it was
					master = await call<Uint8Array>("bitextual", "convert", [master, { to: "translation", keepUntranslated: true, paragraphBreaks: breaks() }]);
				}
			} else if (c === "pair" && state.translation && !isBilingual(input)) {
				const fill = $<HTMLInputElement>("fill").checked;
				master = await call<Uint8Array>(
					"bitextual",
					"pair",
					[
						original.slice(),
						state.translation.bytes.slice(),
						{
							keepUnmatched: $<HTMLInputElement>("keep-unmatched").checked,
							fillGaps: fill ? "all" : "none",
							translator: fill ? translateOptions() : undefined,
						},
					],
					{ long: 2, signal, onProgress: progress("Pairing the translation"), onReport },
				);
				const wanted = chosenChapters();
				if (wanted && input.kind === "file") {
					progress("Keeping the chapters you chose")(0, 0);
					const paired = await call<BookInfo>("bitextual", "describeEpub", [master.slice()]);
					const chapters = sameChapters(input.info, paired, wanted);
					if (chapters.length) {
						master = await call<Uint8Array>("bitextual", "convert", [master.slice(), { to: "footnote", chapters }]);
					}
				}
			}
			progress("Saving")(1, 1);
			const info = await call<BookInfo>("bitextual", "describeEpub", [master.slice()]);
			const report = lastReport.splice(0);
			const book: Book = {
				id: input.kind === "file" ? input.into : undefined,
				title: info.title || source.title,
				master,
				original: master === original ? undefined : original,
				meta: {
					...metaOf(info),
					source: input.kind === "links" ? "web" : input.name,
					omitted: source.omitted,
					report,
				},
			};
			book.id = await call<string>("books", "put", [
				state.save,
				{
					id: book.id,
					title: book.title,
					master: book.master,
					original: book.original,
					meta: book.meta,
				},
			]);
			made.push(book);
		}
		state.madeFrom = from;
		showResult(made);
		if (used.length) {
			takeUsed(used, made.flatMap((book) => (book.meta.omitted as Omitted[]) ?? []));
		}
		void renderBooks();
	} catch (error) {
		if (codeOf(error) !== "cancelled") {
			showError("make-error", friendly(error));
		}
	} finally {
		state.running = undefined;
		$("progress").hidden = true;
		render();
	}
}

/** The chosen chapters of the original, as the paired book numbers them (by place, else by title). */
function sameChapters(original: BookInfo, paired: BookInfo, wanted: number[]): number[] {
	if (original.chapters.length === paired.chapters.length) {
		return wanted;
	}
	const titles = new Set(original.chapters.filter((c) => wanted.includes(c.number)).map((c) => c.title.trim()));
	return paired.chapters.filter((c) => titles.has(c.title.trim())).map((c) => c.number);
}

/** "Take it apart": the original alone, the translation alone, or both, as new books. */
async function takeApart(input: FileInput, signal: AbortSignal): Promise<Book[]> {
	await keepOpened();
	const which = document.querySelector<HTMLInputElement>('input[name="apart"]:checked')?.value ?? "original";
	progress("Taking the book apart")(0, 0);
	const parts = await call<{ original: Uint8Array; translation: Uint8Array }>(
		"bitextual",
		"takeApart",
		[input.bytes.slice(), { chapters: chosenChapters(), paragraphBreaks: breaks() }],
	);
	if (signal.aborted) {
		throw new ToolFailure({ message: "Stopped.", code: "cancelled" });
	}
	const made: Book[] = [];
	const sides = which === "both" ? (["original", "translation"] as const) : ([which] as ("original" | "translation")[]);
	for (const side of sides) {
		const master = parts[side];
		const info = await call<BookInfo>("bitextual", "describeEpub", [master.slice()]);
		const book: Book = {
			title: info.title || input.info.title,
			master,
			meta: { ...metaOf(info), source: input.name, part: side },
		};
		progress("Saving")(1, 1);
		book.id = await call<string>("books", "put", [state.save, { title: book.title, master: book.master, meta: book.meta }]);
		made.push(book);
	}
	return made;
}

const isBilingual = (input: FileInput | LinksInput) =>
	input.kind === "file" &&
	(input.info.kind === "footnote" || input.info.kind === "inline" || Boolean(input.info.translationLanguage));

function friendly(error: unknown): string {
	switch (codeOf(error)) {
		case "key":
			return `${message(error)} Check the key in step 2.`;
		case "credit":
			return `${message(error)} Add credit with the provider, or choose the free option.`;
		case "rate-limit":
			return `${message(error)} Wait a minute and try again, or choose fewer chapters.`;
		default:
			return message(error);
	}
}

function clearResult() {
	state.result = undefined;
	$("result").hidden = true;
	$("result-books").replaceChildren();
	$("result-used").hidden = true;
	showError("make-error", undefined);
}

/** "Gustave Flaubert · French + English · 33 chapters". */
function bookMetaLine(meta: BookMeta | undefined): string {
	const parts: string[] = [];
	if (meta?.author) {
		parts.push(String(meta.author));
	}
	const lang = languageName(meta?.language);
	const other = languageName(meta?.translationLanguage);
	if (lang && other) {
		parts.push(`${lang} + ${other}`);
	} else if (lang) {
		parts.push(lang);
	}
	if (meta?.chapters && Number(meta.chapters) > 1) {
		parts.push(`${meta.chapters} chapters`);
	}
	return parts.join(" · ");
}

const omittedWhat = (what: string) =>
	({ article: "The linked article", page: "A page", images: "Pictures" })[what] ?? what.charAt(0).toUpperCase() + what.slice(1);

/** The result card: each new book with Read it, Download ▾ and Send / Share…; all are in My books. */
function showResult(books: Book[]) {
	const box = $("result");
	box.hidden = false;
	const omitted = books.flatMap((book) => (book.meta.omitted as Omitted[]) ?? []);
	$("omitted").hidden = !omitted.length;
	if (omitted.length) {
		$("omitted-title").textContent =
			omitted.length === 1 ? "One part couldn't be included:" : `${omitted.length} parts couldn't be included:`;
		$("omitted-list").replaceChildren(
			...omitted.map((item) =>
				item.what === "article"
					? el("li", {}, `${item.why} `, el("a", { href: item.url, target: "_blank", rel: "noopener noreferrer", textContent: `Open article (${siteOf(item.url)})` }))
					: el("li", {}, `${omittedWhat(item.what)} (${siteOf(item.url)}): ${item.why}`),
			),
		);
	}
	state.result = books[0];
	const saved = state.save ? "Saved to My books" : "In My books until you close this tab";
	$("result-books").replaceChildren(
		...books.map((book) => {
			const report = (book.meta.report as string[] | undefined) ?? [];
			const meta = [bookMetaLine(book.meta), formatSize(byteSize(book.master))].filter(Boolean).join(" · ");
			const li = el(
				"li",
				{ className: "result-book" },
				el(
					"div",
					{ className: "result-head" },
					el("span", { className: "done", textContent: "✓", ariaHidden: "true" }),
					el("div", {}, el("strong", { className: "result-title", textContent: book.title }), el("small", { className: "result-meta", textContent: meta }), el("small", { className: "result-saved", textContent: saved })),
				),
			);
			if (report.length) {
				li.append(el("ul", { className: "report" }, ...report.map((line) => el("li", { textContent: line }))));
			}
			li.append(el("div", { className: "actions" }, ...bookActions(itemOf(book), books.length === 1)));
			return li;
		}),
	);
	box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

const byteSize = (bytes: Uint8Array | string) => (typeof bytes === "string" ? new TextEncoder().encode(bytes).length : bytes.length);

// ------------------------------------------------------------------ reading, downloading, sharing

/** A made, opened or saved book, its bytes loaded only when needed. */
type Item = {
	id?: string;
	title: string;
	meta: BookMeta;
	hasOriginal: boolean;
	/** its chapters, once known */
	info?: BookInfo;
	load: () => Promise<Book>;
};
const itemOf = (book: Book): Item => ({
	id: book.id,
	title: book.title,
	meta: book.meta,
	hasOriginal: Boolean(book.original),
	load: async () => book,
});

type PdfFormat = "pdf" | "pdf-side" | "pdf-translation";
type Format = "footnote" | "inline" | "plain" | "translation" | "reader-html" | PdfFormat | "original";
const FORMATS: Format[] = ["footnote", "inline", "plain", "translation", "reader-html", "pdf", "pdf-side", "pdf-translation", "original"];
const isPdf = (format: Format): format is PdfFormat => format.startsWith("pdf");
type Making = { chapters?: number[]; breaks?: string; from?: string };

const bilingual = (meta: BookMeta) =>
	Boolean(meta.translationLanguage) || meta.kind === "footnote" || meta.kind === "inline";

function defaultFormat(meta: BookMeta): Format {
	return bilingual(meta) ? display() : "plain";
}

/** Download as…: every style the book can have. */
function formats(item: Item): { format: Format; label: string; note: string }[] {
	const list: { format: Format; label: string; note: string }[] = [];
	if (bilingual(item.meta)) {
		const footnote = { format: "footnote" as Format, label: "EPUB, translation in popups", note: "Kobo, KOReader, Apple Books" };
		const inline = { format: "inline" as Format, label: "EPUB, translation underneath", note: "Any e-reader, Kindle" };
		list.push(...(display() === "inline" ? [inline, footnote] : [footnote, inline]));
		list.push({ format: "plain", label: "EPUB, original only", note: languageName(item.meta.language) || "Without the translation" });
		list.push({ format: "translation", label: "EPUB, translation only", note: languageName(item.meta.translationLanguage) || "Without the original" });
	} else {
		list.push({ format: "plain", label: "EPUB", note: "For any e-reader" });
	}
	if (bilingual(item.meta)) {
		list.push({ format: "pdf", label: "PDF, translation underneath", note: "Through the print dialog" });
		list.push({ format: "pdf-side", label: "PDF, side by side", note: "Original left, translation right" });
		list.push({ format: "pdf-translation", label: "PDF, translation only", note: languageName(item.meta.translationLanguage) || "Without the original" });
	} else {
		list.push({ format: "pdf", label: "PDF", note: "Through the print dialog" });
	}
	list.push({ format: "reader-html", label: "Web page (.html)", note: "Opens in any browser, offline" });
	if (item.hasOriginal) {
		list.push({ format: "original", label: "Original file", note: "As opened or first made" });
	}
	return list;
}

/** "ch. 2–4", "ch. 1, 3, 7", "12 chapters": for a file name. */
function chapterNote(chapters: number[]): string {
	const sorted = [...chapters].sort((a, b) => a - b);
	const first = sorted[0] ?? 0;
	const last = sorted.at(-1) ?? 0;
	if (sorted.length === last - first + 1) {
		return first === last ? `ch. ${first}` : `ch. ${first}–${last}`;
	}
	return sorted.length <= 4 ? `ch. ${sorted.join(", ")}` : `${sorted.length} chapters`;
}

async function prepare(book: Book, format: Format, making: Making = {}): Promise<Prepared> {
	const { chapters } = making;
	const paragraphBreaks = making.breaks ?? breaks();
	const source: Uint8Array | string = chapters && making.from ? making.from : book.master;
	const copy = () => (typeof source === "string" ? source : source.slice());
	const two = bilingual(book.meta);
	const some = chapters ? ` (${chapterNote(chapters)})` : "";
	const base = fileBase(book.title);
	switch (format) {
		case "footnote":
		case "inline":
		case "plain":
		case "translation": {
			const asIs = format === "plain" && !two && !chapters && book.meta.kind !== "reader-html" && typeof source !== "string";
			const bytes = asIs ? (source as Uint8Array) : await call<Uint8Array>("bitextual", "convert", [copy(), { to: format, paragraphBreaks, chapters }]);
			const suffix = two
				? { footnote: "", inline: " (inline)", plain: " (original)", translation: ` (${languageName(book.meta.translationLanguage) || "translation"})` }[format]
				: "";
			return { blob: new Blob([bytes as BlobPart], { type: MEDIA_EPUB }), name: `${base}${suffix}${some}.epub`, title: book.title };
		}
		case "reader-html": {
			const html = await call<string>("bitextual", "convert", [copy(), { to: "reader-html", chapters }]);
			return { blob: new Blob([html], { type: "text/html" }), name: `${base}${some}.html`, title: book.title };
		}
		case "original": {
			const bytes = book.original ?? book.master;
			return { blob: new Blob([bytes as BlobPart], { type: MEDIA_EPUB }), name: `${base} (original file).epub`, title: book.title };
		}
		default:
			throw new Error("Choose PDF from the Download menu.");
	}
}

/** A file for the user to keep: a download, or in an iPhone Home Screen app the share sheet (Save to Files). */
async function save(blob: Blob, name: string) {
	if (homeScreenApp() && (await shareSheet(blob, name)) === "retry") {
		// making it took too long for the first tap to count
		toast(`${name} is ready`, { label: "Save", run: () => void shareSheet(blob, name), ms: 60_000 });
	} else if (!homeScreenApp()) {
		saveFile(blob, name);
	}
}

/** One download, from a menu here or the reader's own Download ▾. */
async function downloadAs(item: Item, format: Format, making: Making = {}) {
	try {
		const book = await item.load();
		if (isPdf(format)) {
			await printPdf(book, format, making);
			return;
		}
		if (format !== "original" && (making.chapters || format !== "plain" || bilingual(book.meta))) {
			toast("Making the file…");
		}
		const prepared = await prepare(book, format, making);
		await save(prepared.blob, prepared.name);
	} catch (error) {
		toast(message(error));
	}
}

/** The print pages leave out the book's own styles, so translations are set apart here. */
const PRINT_TRANSLATION_CSS = `
	.bitextual-inline-translation { margin: -.2em 0 .85em .85em; padding: 0 0 0 .65em; border-left: 2px solid #d0d0d0; text-indent: 0; font-size: .9em; line-height: 1.34; font-style: italic; color: #555; break-before: avoid; }
	span.bitextual-inline-translation { display: block; }
	.bitextual-inline-in { margin-left: 0; }
	table.pair { width: 100%; table-layout: fixed; border-collapse: collapse; margin: 0 0 .7em; }
	table.pair > tbody > tr > td { width: 50%; vertical-align: top; padding: 0 0 0 .9em; border: 0; }
	table.pair > tbody > tr > td:first-child { padding: 0 .9em 0 0; }
	table.pair > tbody > tr > td + td { border-left: 1px solid #d0d0d0; }
	table.pair td > :first-child { margin-top: 0; }
	table.pair td > :last-child { margin-bottom: 0; }
	table.pair p.bitextual-inline-translation { margin: 0; border-left: 0; padding: 0; break-before: auto; }
	li > table.pair > tbody > tr > td { vertical-align: baseline; }
	/* a heading's translation is a heading too */
	table.pair.pair-heading { break-inside: avoid; break-after: avoid; }
	table.pair.pair-heading :is(h1, h2, h3, h4, h5, h6) { font-size: 1em; line-height: 1.25; }
	table.pair.pair-heading p.bitextual-inline-translation { font-size: 1em; line-height: 1.25; font-weight: bold; }
	table.pair.pair-h1 { font-size: 1.3em; }
	table.pair.pair-h2 { font-size: 1.15em; margin-top: 1em; }
	/* captions */
	figure table.pair { width: 92%; margin: .3em auto .5em; }
	figure table.pair :is(figcaption, .image-caption, p, p.bitextual-inline-translation) { margin: 0; max-width: none; font-size: .82em; line-height: 1.25; font-style: italic; text-align: left; color: #555; }
`;

/** Print pages with each paragraph and its translation in two columns (a table row, so long ones run over pages). */
function sideBySide(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const cell = (...nodes: Node[]) => {
		const td = doc.createElement("td");
		td.append(...nodes);
		return td;
	};
	const table = (left: Node[], right: Node[]) => {
		const pair = doc.createElement("table");
		pair.className = "pair";
		pair.insertRow().append(cell(...left), cell(...right));
		return pair;
	};
	for (const translation of doc.querySelectorAll<HTMLElement>(".bitextual-inline-translation:not(.bitextual-inline-in)")) {
		const original = translation.previousElementSibling;
		// inside running text or a table there's no room for columns: it stays underneath
		if (!original || translation.tagName === "SPAN" || original.classList.contains("bitextual-inline-translation")) {
			continue;
		}
		if (translation.tagName === "P") {
			const place = doc.createComment("");
			original.before(place);
			const pair = table([original], [translation]);
			if (/^H[1-6]$/.test(original.tagName)) {
				pair.classList.add("pair-heading", `pair-${original.tagName.toLowerCase()}`);
			}
			place.replaceWith(pair);
		} else {
			// list items: the columns go inside the item, which keeps its number or bullet
			const content = [...original.childNodes];
			original.append(table(content, [...translation.childNodes]));
			translation.remove();
			original.querySelector(":scope > table.pair td:last-child")?.classList.add("bitextual-inline-translation");
		}
	}
	return `<!doctype html>${doc.documentElement.outerHTML}`;
}

/** PDF: dala's print pages, shown in print.html, then the browser's print dialog. */
async function printPdf(book: Book, format: PdfFormat, making: Making = {}) {
	const { chapters } = making;
	const source = chapters && making.from ? making.from : book.master;
	const copy = () => (typeof source === "string" ? source : source.slice());
	const epub =
		bilingual(book.meta)
			? await call<Uint8Array>("bitextual", "convert", [copy(), { to: format === "pdf-translation" ? "translation" : "inline", paragraphBreaks: making.breaks ?? breaks(), chapters }])
			: chapters || typeof source === "string" || book.meta.kind === "reader-html"
				? await call<Uint8Array>("bitextual", "convert", [copy(), { to: "plain", chapters }])
				: (source as Uint8Array);
	toast("Preparing the pages to print…");
	const pages = await call<string>("dala", "printHtml", [epub.slice(), pageSize(), {}], { long: 2 });
	const styled = pages.replace("</style>", () => `${PRINT_TRANSLATION_CSS}</style>`);
	const html = format === "pdf-side" ? sideBySide(styled) : styled;
	document.querySelector("iframe.print-frame")?.remove();
	const frame = el("iframe", { className: "print-frame", title: "Print", src: "print.html" });
	frame.setAttribute("aria-hidden", "true");
	document.body.append(frame);
	await new Promise((ok) => frame.addEventListener("load", ok, { once: true }));
	frame.contentWindow?.postMessage({ print: html }, location.origin);
}

/** The actions for a made or saved book: Read it, Download ▾, Send / Share…. */
function bookActions(item: Item, primary: boolean): HTMLElement[] {
	const read = el("button", {
		type: "button",
		className: primary ? "primary" : "secondary",
		textContent: primary ? "Read it" : "Read",
	});
	read.addEventListener("click", async () => {
		try {
			const book = await item.load();
			await openReader(book.master, book.title, book.id, item);
		} catch (error) {
			toast(message(error));
		}
	});
	const share = shareButton(
		primary ? "Send / Share…" : "Share",
		async () => prepare(await item.load(), defaultFormat(item.meta)),
		(error) => toast(message(error)),
	);
	if (!primary) {
		return [read, downloadMenu(item), share];
	}
	const how = el("button", { type: "button", className: "link", textContent: "How to send to Kindle or Kobo" });
	how.addEventListener("click", () => sendHelp());
	return [read, downloadMenu(item), share, how];
}

/** A book's chapters (described once, from its bytes). */
async function chaptersOf(item: Item): Promise<BookInfo["chapters"]> {
	if (!item.info) {
		const book = await item.load();
		item.info = await call<BookInfo>("bitextual", "describeEpub", [typeof book.master === "string" ? book.master : book.master.slice()]);
	}
	return item.info.chapters ?? [];
}

let menuCount = 0;
/** Download ▾: every format, and Chapters (all, or the ones ticked) for them. */
function downloadMenu(item: Item, primary = false): HTMLElement {
	const template = $<HTMLTemplateElement>("download-menu");
	const menu = (template.content.firstElementChild as HTMLDetailsElement).cloneNode(true) as HTMLDetailsElement;
	const summary = menu.querySelector("summary") as HTMLElement;
	if (primary) {
		summary.classList.replace("secondary", "primary");
		summary.firstChild!.textContent = "Download as… ";
	}
	const list = menu.querySelector(".menu-list") as HTMLElement;
	list.id = `menu-${++menuCount}`;
	// the chapters: all, until some are ticked
	let picked: number[] | undefined;
	const pickedLabel = el("b", { textContent: "All" });
	const chapterToggle = el("button", { type: "button", className: "menu-chapters" }, "Chapters: ", pickedLabel, el("span", { ariaHidden: "true", textContent: " ▾" }));
	chapterToggle.setAttribute("aria-expanded", "false");
	const chapterList = el("div", { className: "menu-chapter-list" });
	chapterList.hidden = true;
	const relabel = (boxes: HTMLInputElement[]) => {
		const ticked = boxes.filter((box) => box.checked).map((box) => Number(box.value));
		picked = ticked.length === boxes.length ? undefined : ticked;
		pickedLabel.textContent = picked === undefined ? `All ${boxes.length}` : `${picked.length} of ${boxes.length}`;
		for (const option of list.querySelectorAll<HTMLButtonElement>("[data-format]")) {
			option.disabled = picked?.length === 0 && option.dataset.format !== "original";
		}
	};
	chapterToggle.addEventListener("click", async () => {
		if (!chapterList.childElementCount) {
			try {
				const chapters = await chaptersOf(item);
				const boxes = chapters.map((chapter, index) => el("input", { type: "checkbox", checked: true, value: String(chapter.number ?? index + 1) }));
				const all = el("button", { type: "button", className: "link", textContent: "All" });
				const none = el("button", { type: "button", className: "link", textContent: "None" });
				all.addEventListener("click", () => {
					for (const box of boxes) box.checked = true;
					relabel(boxes);
				});
				none.addEventListener("click", () => {
					for (const box of boxes) box.checked = false;
					relabel(boxes);
				});
				chapterList.append(
					el("div", { className: "chapter-tools" }, all, " · ", none),
					el(
						"ul",
						{},
						...chapters.map((chapter, index) =>
							el("li", {}, el("label", {}, boxes[index] as HTMLInputElement, el("span", { textContent: chapter.title || `Chapter ${index + 1}` }), el("small", { textContent: `${chapter.paragraphs} ¶` }))),
						),
					),
				);
				chapterList.addEventListener("change", () => relabel(boxes));
				relabel(boxes);
			} catch (error) {
				toast(message(error));
				return;
			}
		}
		chapterList.hidden = !chapterList.hidden;
		chapterToggle.setAttribute("aria-expanded", String(!chapterList.hidden));
	});
	menu.addEventListener("toggle", () => {
		if (!menu.open) {
			return;
		}
		const options = formats(item).map(({ format, label, note }) => {
			// "PDF, side by side" under a "PDF" heading; its full name stays for screen readers
			const [, type, style] = /^(EPUB|PDF), (.+)$/.exec(label) ?? [];
			const name = type && style ? [el("span", { className: "menu-type", textContent: `${type}, ` }), el("span", { className: "menu-style", textContent: style })] : [label];
			const option = el("button", { type: "button", role: "menuitem" }, el("span", {}, ...name), el("small", { textContent: note }));
			option.dataset.group = type ?? "Other";
			option.dataset.format = format;
			option.disabled = picked?.length === 0 && format !== "original";
			option.addEventListener("click", async () => {
				menu.open = false;
				await downloadAs(item, format, { chapters: format === "original" ? undefined : picked });
			});
			return option;
		});
		const many = Number(item.meta.chapters ?? item.info?.chapters.length ?? 0) > 1;
		const grouped = bilingual(item.meta)
			? options.flatMap((option, index) =>
					option.dataset.group === options[index - 1]?.dataset.group ? [option] : [el("div", { className: "menu-group", role: "presentation", textContent: option.dataset.group ?? "" }), option],
				)
			: options;
		list.replaceChildren(...grouped, ...(many ? [chapterToggle, chapterList] : []));
		// open upwards when there's no room below
		const box = menu.getBoundingClientRect();
		menu.classList.toggle("up", window.innerHeight - box.bottom < list.offsetHeight + 12 && box.top > list.offsetHeight + 12);
		menu.classList.toggle("right", window.innerWidth - box.left < 260);
	});
	return menu;
}
// one menu open at a time; a tap elsewhere closes it
document.addEventListener("click", (event) => {
	for (const menu of document.querySelectorAll<HTMLDetailsElement>("details.menu[open]")) {
		if (!menu.contains(event.target as Node)) {
			menu.open = false;
		}
	}
});
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape") {
		for (const menu of document.querySelectorAll<HTMLDetailsElement>("details.menu[open]")) {
			menu.open = false;
		}
	}
});

/** A small menu of a few actions (Words ▾, Highlights ▾). */
function smallMenu(label: string, items: { label: string; run: () => void }[]): HTMLElement {
	const template = $<HTMLTemplateElement>("download-menu");
	const menu = (template.content.firstElementChild as HTMLDetailsElement).cloneNode(true) as HTMLDetailsElement;
	(menu.querySelector("summary") as HTMLElement).firstChild!.textContent = `${label} `;
	const list = menu.querySelector(".menu-list") as HTMLElement;
	list.classList.add("narrow");
	list.append(
		...items.map((item) => {
			const button = el("button", { type: "button", role: "menuitem", textContent: item.label });
			button.addEventListener("click", () => {
				menu.open = false;
				item.run();
			});
			return button;
		}),
	);
	menu.addEventListener("toggle", () => {
		if (menu.open) {
			const box = menu.getBoundingClientRect();
			menu.classList.toggle("up", window.innerHeight - box.bottom < 160 && box.top > 160);
			menu.classList.toggle("right", window.innerWidth - box.left < 200);
		}
	});
	return menu;
}

// ---- words and highlights the reader kept for a book

/** How many words and highlights the reader kept for a book (read from where it keeps them). */
function notesCount(id: string): { words: number; highlights: number } {
	const count = (key: string) => {
		try {
			const list = JSON.parse(localStorage.getItem(`bt:lib:${id}:${key}`) ?? "[]");
			return Array.isArray(list) ? list.length : 0;
		} catch {
			return 0;
		}
	};
	return { words: count("words"), highlights: count("hl") };
}

async function exportWordsFile(id: string, title: string, format: "csv" | "apkg") {
	try {
		const bt = await onPage("bitextual");
		const words = bt.readerNotes(id).words ?? [];
		if (!words.length) {
			toast("No looked-up words for this book yet.");
			return;
		}
		const made = await bt.exportWords(words, { format, deck: `${title} · words` });
		const type = format === "csv" ? "text/csv" : "application/octet-stream";
		await save(new Blob([made as BlobPart], { type }), `${fileBase(title)} words.${format}`);
	} catch (error) {
		toast(message(error));
	}
}

async function exportHighlightsFile(id: string, title: string, format: "markdown" | "csv") {
	try {
		const bt = await onPage("bitextual");
		const highlights = bt.readerNotes(id).highlights ?? [];
		if (!highlights.length) {
			toast("No highlights for this book yet.");
			return;
		}
		const made = String(await bt.exportHighlights(highlights, { format, title }));
		const type = format === "csv" ? "text/csv" : "text/markdown";
		await save(new Blob([made], { type }), `${fileBase(title)} highlights.${format === "csv" ? "csv" : "md"}`);
	} catch (error) {
		toast(message(error));
	}
}

// the reader, over the page: its own bar (Back, Download ▾, full screen) does the rest
let readerUrl: string | undefined;
let readerItem: Item | undefined;
let readerHtmlText: string | undefined;
let readerBookId: string | undefined;
async function openReader(epub: Uint8Array | string, title: string, id?: string, item?: Item) {
	try {
		// the reader keeps its place, words and highlights under the saved book's id
		const bookId = id && state.save ? id.replace(/[^\w-]/g, "") : undefined;
		const options: Record<string, unknown> = { back: true, bookId };
		if (item) {
			// its Download ▾ asks; the files are made here
			options.download = { formats: formats(item).map((f) => f.format), chapters: true, anki: Boolean(bookId) };
		}
		const html = await call<string>("bitextual", "readerHtml", [typeof epub === "string" ? epub : epub.slice(), options]);
		readerItem = item;
		readerHtmlText = html;
		readerBookId = bookId;
		if (id && state.save) {
			void call("books", "touch", [state.save, id]).catch(() => {});
		}
		if (readerUrl) {
			URL.revokeObjectURL(readerUrl);
		}
		const frame = $<HTMLIFrameElement>("reader-frame");
		// its "Auto" theme is the one chosen here; only as shown, not in the file
		const theme = siteTheme.choice();
		const shown = theme === "system" ? html : html.replace("<html ", `<html data-site-theme="${theme}" `);
		if (inExtension) {
			// a blob: page isn't "self" to an extension's policy; this is
			frame.srcdoc = packagedReader(shown);
		} else {
			readerUrl = URL.createObjectURL(new Blob([shown], { type: "text/html" }));
			frame.src = readerUrl;
		}
		frame.title = `Reader: ${title}`;
		$("reader").hidden = false;
		document.body.style.overflow = "hidden";
		history.pushState({ reader: true }, "");
		frame.focus();
	} catch (error) {
		toast(message(error));
	}
}
function closeReader(fromHistory = false) {
	if ($("reader").hidden) {
		return;
	}
	$("reader").hidden = true;
	document.body.style.overflow = "";
	$<HTMLIFrameElement>("reader-frame").removeAttribute("srcdoc");
	$<HTMLIFrameElement>("reader-frame").src = "about:blank";
	readerItem = undefined;
	readerHtmlText = undefined;
	readerBookId = undefined;
	if (readerUrl) {
		URL.revokeObjectURL(readerUrl);
		readerUrl = undefined;
	}
	if (document.fullscreenElement) {
		void document.exitFullscreen?.().catch(() => {});
	}
	if (!fromHistory && history.state?.reader) {
		history.back();
	}
	void renderBooks();
}
window.addEventListener("popstate", () => closeReader(true));
window.addEventListener("message", (event) => {
	// only the reader's own messages: Back, Download ▾, the Anki deck
	if (event.source !== $<HTMLIFrameElement>("reader-frame").contentWindow) {
		return;
	}
	const data = event.data as { type?: string; format?: string; paragraphBreaks?: string; chapters?: unknown } | string;
	if (data === "close" || (typeof data === "object" && data?.type === "close")) {
		closeReader();
		return;
	}
	if (typeof data !== "object" || !data) {
		return;
	}
	if (data.type === "download" && readerItem) {
		const format = data.format as Format;
		if (!FORMATS.includes(format) || !formats(readerItem).some((f) => f.format === format)) {
			return;
		}
		const breaksWanted = ["lines", "slash", "none"].includes(String(data.paragraphBreaks)) ? String(data.paragraphBreaks) : undefined;
		const chapters = Array.isArray(data.chapters) ? data.chapters.map(Number).filter((n) => Number.isInteger(n) && n > 0) : undefined;
		// some chapters: the reader numbers them, so the file is made from the reader's page
		void downloadAs(readerItem, format, {
			breaks: breaksWanted,
			chapters: chapters?.length && format !== "original" ? chapters : undefined,
			from: readerHtmlText,
		});
	} else if (data.type === "export-words" && readerBookId && readerItem) {
		void exportWordsFile(readerBookId, readerItem.title, data.format === "csv" ? "csv" : "apkg");
	}
});
document.addEventListener("keydown", (event) => {
	if (event.key === "Escape" && !$("reader").hidden) {
		closeReader();
	}
});

// ------------------------------------------------------------------ My books

async function getBook(id: string): Promise<Book | undefined> {
	const stored = await call<StoredBook | undefined>("books", "get", [state.save, id]);
	if (!stored) {
		return undefined;
	}
	return { id, title: stored.title, master: stored.master, original: stored.original, meta: stored.meta ?? {} };
}

function coverOf(entry: BookEntry): HTMLElement {
	const cover = entry.cover;
	if (cover) {
		let src: string | undefined;
		if (typeof cover === "string") {
			src = cover;
		} else if (cover instanceof Blob) {
			src = URL.createObjectURL(cover);
		} else if (cover instanceof Uint8Array) {
			src = URL.createObjectURL(new Blob([cover as BlobPart]));
		}
		if (src && (src.startsWith("data:") || src.startsWith("blob:"))) {
			return el("img", { className: "cover", src, alt: "" });
		}
	}
	return el("div", { className: "cover", textContent: (entry.title || "?").trim().charAt(0).toUpperCase(), ariaHidden: "true" });
}

/** Where the reader left off (it keeps that in this browser, under the book's id). */
function readingPosition(entry: BookEntry): { percent: number; text: string } | undefined {
	if (typeof entry.position === "number") {
		const percent = Math.round(entry.position * 100);
		return percent > 0 ? { percent, text: `${percent}% read` } : undefined;
	}
	try {
		const where = JSON.parse(localStorage.getItem(`bt:lib:${entry.id}:where`) ?? "null") as { chapter?: string; percent?: number } | null;
		if (where && typeof where.percent === "number" && where.percent > 0) {
			const percent = Math.min(100, Math.round(where.percent));
			return { percent, text: [`${percent}% read`, where.chapter].filter(Boolean).join(" · ") };
		}
	} catch {}
	return undefined;
}

/** What the reader keeps for a book in this browser (its place), to put back after an Undo. */
function keptPositions(id: string): [string, string][] {
	try {
		return Object.keys(localStorage)
			.filter((key) => key.startsWith(`bt:lib:${id}:`))
			.map((key) => [key, localStorage.getItem(key) ?? ""]);
	} catch {
		return [];
	}
}

/** Forgets what the reader kept for a book (or, with no id, for every book). */
function forgetPositions(id?: string) {
	try {
		for (const key of Object.keys(localStorage)) {
			if (id ? key.startsWith(`bt:lib:${id}:`) : key.startsWith("bt:")) {
				localStorage.removeItem(key);
			}
		}
	} catch {}
}

async function renderBooks() {
	const list = $("book-list");
	let entries: BookEntry[] = [];
	let sizes: Record<string, number> = {};
	try {
		entries = await call<BookEntry[]>("books", "list", [state.save]);
		sizes = await call<Record<string, number>>("books", "sizes", [state.save]);
	} catch (error) {
		$("books-message").textContent = message(error);
	}
	list.replaceChildren(
		...entries.map((entry) => {
			const meta = entry.meta ?? {};
			const item: Item = {
				id: entry.id,
				title: entry.title,
				meta,
				hasOriginal: Boolean(entry.hasOriginal),
				load: async () => {
					const full = await getBook(entry.id);
					if (!full) {
						throw new Error("This book is no longer here.");
					}
					return full;
				},
			};
			const actions = el("div", { className: "actions" }, ...bookActions(item, false));
			// Translate… (a book without a translation) or Take apart (one with): in steps 1 and 2
			const two = bilingual(meta);
			const more = el("button", { type: "button", className: "secondary", textContent: two ? "Take apart" : "Translate…" });
			more.addEventListener("click", async () => {
				const full = await item.load().catch((error) => toast(message(error)));
				if (!full) {
					return;
				}
				await chooseFile(meta.source && meta.source !== "web" ? String(meta.source) : full.title, two ? full.master : (full.original ?? full.master), full.id, two ? "apart" : "translate");
				$("step-do").scrollIntoView({ behavior: "smooth", block: "start" });
			});
			actions.append(more);
			// what the reader kept: looked-up words and highlights
			const notes = notesCount(entry.id);
			if (notes.words) {
				actions.append(
					smallMenu(`Words (${notes.words})`, [
						{ label: "CSV (spreadsheet)", run: () => void exportWordsFile(entry.id, entry.title, "csv") },
						{ label: "Anki deck (.apkg)", run: () => void exportWordsFile(entry.id, entry.title, "apkg") },
					]),
				);
			}
			if (notes.highlights) {
				actions.append(
					smallMenu(`Highlights (${notes.highlights})`, [
						{ label: "Markdown", run: () => void exportHighlightsFile(entry.id, entry.title, "markdown") },
						{ label: "CSV (spreadsheet)", run: () => void exportHighlightsFile(entry.id, entry.title, "csv") },
					]),
				);
			}
			const remove = el("button", { type: "button", className: "danger", textContent: "Delete" });
			remove.addEventListener("click", async () => {
				// kept until the Undo is gone: the book, its original and where the reader was
				const book = await getBook(entry.id).catch(() => undefined);
				const positions = keptPositions(entry.id);
				await call("books", "remove", [state.save, entry.id]);
				forgetPositions(entry.id);
				void renderBooks();
				if (!book) {
					return;
				}
				toast(`Deleted ‘${entry.title}’`, {
					label: "Undo",
					ms: 8000,
					run: async () => {
						try {
							await call("books", "put", [state.save, { id: book.id, title: book.title, master: book.master, original: book.original, meta: book.meta }]);
							for (const [key, value] of positions) {
								localStorage.setItem(key, value);
							}
						} catch (error) {
							toast(message(error));
						}
						void renderBooks();
					},
				});
			});
			actions.append(remove);
			const size = sizes[entry.id];
			const line = [bookMetaLine(meta), size ? formatSize(size) : ""].filter(Boolean).join(" · ");
			const info = el("div", { className: "book-info" }, el("strong", { textContent: entry.title }), el("small", { className: "book-meta", textContent: line }));
			const where = readingPosition(entry);
			if (where) {
				const bar = el("div", { className: "position", title: where.text }, el("div"));
				(bar.firstElementChild as HTMLElement).style.width = `${where.percent}%`;
				info.append(el("small", { className: "where", textContent: where.text }), bar);
			}
			info.append(actions);
			const card = el("li", { className: "book" }, coverOf(entry), info);
			card.dataset.id = entry.id;
			return card;
		}),
	);
	$("books-empty").hidden = entries.length > 0;
	$("books-empty").textContent = state.save
		? "Books you open or make appear here, saved in this browser."
		: "Books you open or make appear here until you close this tab.";
	$("books-saved").textContent = state.save ? "Saved in this browser" : "Not saved: closing the tab clears them";
	$("export").hidden = entries.length === 0;
	void renderStorage(entries.length, Object.values(sizes).reduce((a, b) => a + b, 0));
}

/** "2 books · 48 MB in this browser (of about 2 GB available)", and whether the browser may clear them. */
async function renderStorage(count: number, bytes: number) {
	const line = $("books-storage");
	const risk = $("books-risk");
	line.hidden = count === 0;
	if (!count) {
		risk.hidden = true;
		return;
	}
	const books = `${count} book${count === 1 ? "" : "s"} · ${formatSize(bytes)}`;
	if (!state.save) {
		line.textContent = `${books}, in this tab only`;
		risk.hidden = true;
		return;
	}
	let available = "";
	let persisted = false;
	try {
		const estimate = await navigator.storage?.estimate?.();
		if (estimate?.quota) {
			available = ` (of about ${formatSize(Math.max(0, estimate.quota - (estimate.usage ?? 0)))} available)`;
		}
	} catch {}
	try {
		persisted = Boolean(await navigator.storage?.persisted?.());
	} catch {}
	line.textContent = `${books} in this browser${available}`;
	risk.hidden = persisted;
}
$("risk-export").addEventListener("click", () => $("export").click());

$("export").addEventListener("click", async () => {
	try {
		const zip = await call<Uint8Array>("books", "exportAll", [state.save]);
		await save(new Blob([zip as BlobPart], { type: "application/zip" }), `My books ${new Date().toISOString().slice(0, 10)}.zip`);
	} catch (error) {
		toast(message(error));
	}
});
const importInput = $<HTMLInputElement>("import");
importInput.addEventListener("change", async () => {
	const file = importInput.files?.[0];
	importInput.value = "";
	if (file) {
		await importBackup(new Uint8Array(await file.arrayBuffer()));
	}
});
async function importBackup(zip: Uint8Array) {
	try {
		const count = await call<number | unknown[]>("books", "importAll", [state.save, zip]);
		const n = Array.isArray(count) ? count.length : count;
		$("books-message").textContent = typeof n === "number" ? `Restored ${n} book${n === 1 ? "" : "s"} from the file.` : "Restored the books from the file.";
		await renderBooks();
		$("books").scrollIntoView({ behavior: "smooth", block: "start" });
	} catch (error) {
		$("books-message").textContent = message(error);
	}
}

// ------------------------------------------------------------------ settings

const settings = $<HTMLDialogElement>("settings");
/** Opens Settings, at one way in for blocked sites if asked. */
function openSettings(at?: Way) {
	renderKeysSettings();
	void renderSpeechStorage();
	void renderAbout();
	void renderBookmarklet();
	renderWays();
	settings.showModal();
	if (at) {
		const section = $(`way-${at}`);
		section.scrollIntoView({ block: "start" });
		section.classList.remove("flash");
		void section.offsetWidth;
		section.classList.add("flash");
	}
}
$("open-settings").addEventListener("click", () => openSettings());
// on a phone the list of what the site does is folded
$("about-toggle").addEventListener("click", () => {
	const toggle = $("about-toggle");
	toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
});
settings.addEventListener("click", (event) => {
	if (event.target === settings) {
		const box = settings.getBoundingClientRect();
		if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) {
			settings.close();
		}
	}
});

const saveSwitch = $<HTMLInputElement>("save-books");
saveSwitch.checked = state.save;
function renderSaveNote() {
	$("save-note").textContent = state.save
		? "On: your books stay here, on this device only, until you delete them."
		: "Off: nothing is saved; closing the tab clears it.";
}
renderSaveNote();
saveSwitch.addEventListener("change", async () => {
	const save = saveSwitch.checked;
	if (!save) {
		const count = (await call<BookEntry[]>("books", "list", [true]).catch(() => [])).length;
		if (count && !confirm(`Turn off saving? The ${count} saved book${count === 1 ? "" : "s"} will be removed from this browser when you close this tab. Use “Save all books to a file” first if you want to keep them.`)) {
			saveSwitch.checked = true;
			return;
		}
	}
	try {
		await call("books", "move", [save]);
	} catch (error) {
		toast(message(error));
	}
	state.save = save;
	localStorage.setItem("epub-tools:save", save ? "on" : "off");
	setSaving(save);
	keepDownloads(save);
	if (!save) {
		forgetPositions();
	}
	renderSaveNote();
	void renderBooks();
});

/** What the reader downloaded or made for reading aloud. */
async function renderSpeechStorage() {
	const size = await readAloudSize().catch(() => 0);
	$("speech-size").textContent = `Read-aloud voices and audio: ${size ? formatSize(size) : "none"}`;
	$("speech-delete").hidden = !size;
}
$("speech-delete").addEventListener("click", async () => {
	if (confirm("Delete the downloaded voices and the audio made or bought for reading aloud?")) {
		await deleteReadAloud().catch((error) => toast(message(error)));
		await renderSpeechStorage();
	}
});

function renderKeysSettings() {
	const list = $("keys");
	list.replaceChildren(
		...(Object.keys(PROVIDER_NAMES) as KeyProvider[]).map((p) => {
			const status = keyStatus(p);
			const item = el("li", {}, el("span", { textContent: status || `${PROVIDER_NAMES[p]}: no key${VOICES_ONLY.has(p) ? " (voices)" : ""}` }));
			if (status) {
				const forget = el("button", { type: "button", className: "link", textContent: "Forget" });
				forget.addEventListener("click", () => setKey(p, undefined, false));
				item.append(forget);
			} else {
				const add = el("input", { type: "password", placeholder: "paste a key", autocomplete: "off", ariaLabel: `${PROVIDER_NAMES[p]} key` });
				add.style.maxWidth = "200px";
				add.addEventListener("change", () => {
					const key = add.value.trim();
					add.value = "";
					if (key) {
						setKey(p, key, rememberSettings.checked);
					}
				});
				item.append(add);
			}
			return item;
		}),
	);
}

let bookmarkletCode = "";
async function renderBookmarklet() {
	try {
		const dala = await onPage("dala");
		bookmarkletCode = String(await dala.bookmarklet(location.origin + location.pathname));
		const link = $<HTMLAnchorElement>("bookmarklet");
		link.setAttribute("href", bookmarkletCode);
		$<HTMLTextAreaElement>("bookmarklet-code").value = bookmarkletCode;
		// "After adding a page": the choice is stored by dala under this site's address
		if (typeof dala.afterForward === "function") {
			const select = $<HTMLSelectElement>("after-forward");
			select.value = String(dala.afterForward()) === "keep" ? "keep" : "close";
			select.onchange = () => dala.afterForward(select.value);
			$("after-forward-row").hidden = false;
		}
	} catch {
		$("drag-hint").textContent = "not available in this version";
	}
}
/** The two ways in, the one for this browser first, with what's known about each. */
function renderWays() {
	const ways = $("ways");
	const first = $(`way-${way}`);
	if (ways.firstElementChild !== first) {
		ways.prepend(first);
	}
	const info = extensionInfo();
	const used = bookmarkletUsed();
	$("extension-tag").textContent = !info && way === "extension" ? "Best for this browser" : "";
	$("bookmarklet-tag").textContent = !info && way === "bookmarklet" ? "Best for this browser" : "";
	const extensionStatus = $("extension-status");
	extensionStatus.hidden = !info;
	extensionStatus.textContent = info ? `✓ Connected in this browser${info.version ? ` (version ${info.version})` : ""}` : "";
	$("extension-link").textContent = info ? "About the extension" : "Get the extension";
	const bookmarkletStatus = $("bookmarklet-status");
	bookmarkletStatus.hidden = used === undefined;
	bookmarkletStatus.textContent = used === undefined ? "" : `✓ Set up · used ${usedAgo(used)}`;
	const check = checkState();
	$("check-status").textContent =
		check === "ok"
			? "✓ Bookmarklet works"
			: check === "waiting"
				? "On the page that opened, tap the bookmarklet."
				: "";
	$("check-status").classList.toggle("ok", check === "ok");
	$<HTMLButtonElement>("check-bookmarklet").textContent = check === "waiting" ? "Open the test page again" : "Check it works";
	// on a phone, its own steps start open
	if (!ways.dataset.opened) {
		ways.dataset.opened = "1";
		const ua = navigator.userAgent;
		$<HTMLDetailsElement>("howto-ios").open = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
		$<HTMLDetailsElement>("howto-android").open = /Android/.test(ua);
		$<HTMLDetailsElement>("share-ios").open = $<HTMLDetailsElement>("howto-ios").open;
		$<HTMLDetailsElement>("share-android").open = $<HTMLDetailsElement>("howto-android").open;
	}
}
$("check-bookmarklet").addEventListener("click", () => {
	startCheck();
	window.open(CHECK_PAGE, "_blank", "noopener");
});
onAccessChange(() => {
	render();
	if (settings.open) {
		renderWays();
	}
});

$("bookmarklet").addEventListener("click", (event) => {
	event.preventDefault();
	toast("Drag it to your bookmarks bar, or use the steps below.");
});
for (const button of document.querySelectorAll("[data-copy-bookmarklet]")) {
	button.addEventListener("click", async () => {
		const box = $<HTMLTextAreaElement>("bookmarklet-code");
		try {
			await navigator.clipboard.writeText(bookmarkletCode);
			toast("Copied");
		} catch {
			box.hidden = false;
			box.select();
		}
	});
}

async function renderAbout() {
	const list = $("about");
	if (list.childElementCount) {
		return;
	}
	let versions: Record<string, { commit?: string; repo?: string }> = {};
	try {
		versions = (await (await fetch("vendor/versions.json")).json()).tools ?? {};
	} catch {}
	for (const tool of ["dala", "bitextual"] as const) {
		let version = "";
		try {
			const about = await call<{ version?: string }>(tool, "about", []);
			version = String(about.version ?? "");
		} catch {
			version = "not loaded";
		}
		const pinned = versions[tool];
		list.append(
			el("li", {}, el("b", { textContent: tool }), " ", el("code", { textContent: version || pinned?.commit?.slice(0, 12) || "?" }), pinned?.repo ? el("span", { className: "hint small", textContent: ` · ${pinned.repo}` }) : ""),
		);
	}
	list.append(el("li", {}, el("b", { textContent: "epub-tools" }), " ", el("code", { textContent: __VERSION__ })));
}
declare const __VERSION__: string;

// ------------------------------------------------------------------ rendering

function render() {
	const input = state.input;
	const file = input?.kind === "file" ? input : undefined;
	const two = Boolean(input && isBilingual(input));
	// step 1: the drop zone, or the book's card, or the queue
	$("drop").hidden = Boolean(file);
	$("book-card").hidden = !file;
	if (file) {
		const info = file.info;
		const title = info.title || file.name;
		$("card-title").textContent = title;
		$("card-cover").textContent = title.trim().charAt(0).toUpperCase();
		$("card-meta").textContent = [bookMetaLine(metaOf(info)), formatSize(file.bytes.length)].filter(Boolean).join(" · ");
		// its line is there from the start: appearing later, it would move the buttons below under a finger
		$("card-saved").hidden = false;
		$("card-saved").textContent = !file.into ? "\u00a0" : file.saved ? (state.save ? "✓ Saved to My books" : "✓ In My books (this tab)") : "In My books";
	}
	renderQueue();
	renderAccess();
	if (input?.kind === "links") {
		$("summary").textContent = describeQueue(state.rows);
	} else if (!input) {
		$("summary").textContent = "";
	}
	$("step-input").classList.toggle("ready", Boolean(file) || (input?.kind === "links" && state.rows.some((row) => row.status === "ok")));

	// step 2: what to do, for this kind of thing
	$("step-do").hidden = !input;
	for (const input_ of choiceInputs) {
		const label = input_.closest(".choice") as HTMLElement;
		const kind = label.dataset.for;
		const shown =
			kind === "links" ? input?.kind === "links" : kind === "file" ? Boolean(file) : kind === "plain" ? Boolean(file) && !two : kind === "bilingual" ? two : false;
		label.hidden = !shown;
		if (!shown && input_.checked) {
			input_.checked = false;
		}
	}
	$("already").hidden = !two;
	if (two && file) {
		$("already").textContent = `${describeBook(file.info)}.`;
	}
	const c = choice();
	$("step-do").classList.toggle("ready", Boolean(c));
	$("machine").hidden = !translating();
	$("translate-comments-row").hidden = c !== "book-translate" || $<HTMLSelectElement>("opt-comments").value !== "all";
	$("published").hidden = c !== "pair";
	$("apart").hidden = c !== "apart";
	$("deliver").hidden = c !== "deliver";
	if (c === "apart" && file) {
		$("apart-original").textContent = `Original only${file.info.language ? ` (${languageName(file.info.language)})` : ""}`;
		$("apart-translation").textContent = `Translation only${file.info.translationLanguage ? ` (${languageName(file.info.translationLanguage)})` : ""}`;
	}
	const p = provider.value;
	$("model-box").hidden = !translating() || p === "google";
	$("google-note").hidden = !translating() || p !== "google";
	$("fill-note").hidden = !(c === "pair" && $<HTMLInputElement>("fill").checked);
	const keyed = p === "openrouter" || p === "openai";
	$("key-box").hidden = !keyed;
	$("base-url-row").hidden = p !== "compatible";
	model.placeholder = p === "openrouter" ? "openai/gpt-6-luna (default)" : p === "openai" ? "gpt-6-luna (default)" : "e.g. qwen3:8b";
	if (keyed) {
		const status = keyStatus(p);
		$("key-ready").hidden = !status;
		$("key-entry").hidden = Boolean(status);
		$("key-status").textContent = status;
		// the sign-in can only return to a website
		$("connect").hidden = p !== "openrouter" || inExtension || homeScreenApp();
		$("key-or").hidden = p !== "openrouter" || homeScreenApp();
		remember.closest("label")!.hidden = Boolean(status);
	}
	$("try-row").hidden = c !== "translate";
	renderChapters();
	if (!(c === "translate" || c === "pair" || c === "apart")) {
		chaptersBox.hidden = true;
	}
	scheduleEstimate();

	// options: only what applies
	$("opt-links").hidden = input?.kind !== "links";
	$("opt-translation").hidden = !(translating() || c === "pair");
	$("opt-display").closest("label")!.hidden = translating() && translationOnly();
	$("opt-glossary-row").hidden = !translating();
	$("opt-inline").hidden = !(two || translating() || c === "pair");

	// step 3: only for a new book
	const made = !$("result").hidden;
	$("step-make").hidden = !(makesBook(c) || made || state.running);
	const why = readyToMake();
	const busy = Boolean(state.running);
	$<HTMLButtonElement>("make").disabled = Boolean(why) || busy;
	// once made, making the same again is the lesser choice
	const again = made && state.madeFrom === madeFrom();
	$("make").classList.toggle("primary", !again);
	$("make").classList.toggle("secondary", again);
	$("make").textContent = again ? "Make it again" : "Make it";
	$("make").hidden = !makesBook(c);
	$("make-hint").textContent = busy ? "" : (why ?? "");
	$("make-hint").hidden = !why || busy || !makesBook(c);
}

// ------------------------------------------------------------------ start

/** Inside the extension: the popup's pages and queue, its kept books, unfinished downloads. */
async function startInExtension() {
	for (const part of document.querySelectorAll<HTMLElement>(".site-only")) {
		part.hidden = true;
	}
	for (const part of document.querySelectorAll<HTMLElement>(".extension-only")) {
		part.hidden = false;
	}
	await onSentPages((capture) => (capture.html || capture.responses ? received(capture) : addLinks(capture.url)));
	const { queue, drafts } = await extensionState();
	const bring = $<HTMLButtonElement>("popup-queue");
	bring.hidden = !queue.length;
	bring.textContent = `Add the ${queue.length === 1 ? "link" : `${queue.length} links`} from the popup's queue`;
	bring.addEventListener("click", () => {
		bring.hidden = true;
		addLinks(queue.join("\n"));
	});
	const unfinished = $("unfinished");
	unfinished.hidden = !drafts;
	$("unfinished-count").textContent = drafts === 1 ? "A download didn't finish." : `${drafts} downloads didn't finish.`;
	const moved = !state.save ? 0 : await moveKeptBooks(async (title, epub) => {
		const info = await call<BookInfo>("bitextual", "describeEpub", [epub.slice()]);
		await call("books", "put", [state.save, { title: info.title || title, master: epub, meta: { ...metaOf(info), source: "web" } }]);
	});
	if (moved) {
		void renderBooks();
	}
}

async function start() {
	if (!state.save) {
		forgetPositions();
	}
	setSaving(state.save);
	keepDownloads(state.save);
	render();
	void renderBooks();
	void detectExtension();
	// the bookmarklet's and the extension's hand-offs
	try {
		const dala = await onPage("dala");
		if (typeof dala.linkedStatus === "function") {
			linkedStatus = dala.linkedStatus;
			render();
		}
		if (inExtension) {
			await startInExtension();
		} else {
			dala.receive?.((capture: Capture) => received(capture));
		}
	} catch {}
	if (!inExtension) {
		initSharedLinks({
			add: (links) => {
				if (state.running && state.input?.kind !== "links") {
					toast("A book is being made. Share the link again when it's done.");
					return;
				}
				closeReader();
				addLinks(links.join("\n"));
			},
			collecting: () => state.input?.kind === "links" && state.rows.length > 0 && $("reader").hidden,
			say: (text, action) => toast(text, action ? { ...action, ms: 15_000 } : { label: "OK", run: () => {}, ms: 8_000 }),
		});
	}
	// back from OpenRouter's sign-in
	const connected = await finishOpenRouter();
	if (connected !== "none") {
		const pending = await takePending<{
			input?: { name: string; bytes: Uint8Array; into?: string };
			links: string[];
			translation?: { name: string; bytes: Uint8Array };
			choice: string;
		}>();
		if (pending) {
			if (pending.input) {
				await chooseFile(pending.input.name, pending.input.bytes, pending.input.into, pending.choice as Choice);
			} else if (pending.links.length) {
				addLinks(pending.links.join("\n"));
				setChoice(pending.choice as Choice);
			}
			if (pending.translation) {
				await chooseTranslation(pending.translation.name, pending.translation.bytes);
			}
		}
		provider.value = "openrouter";
		render();
		toast(connected === "connected" ? "OpenRouter connected" : "OpenRouter didn't finish connecting. Try again, or paste a key.");
	}
}
{
	const theme = $<HTMLSelectElement>("theme");
	theme.value = siteTheme.choice();
	theme.addEventListener("change", () => siteTheme.choose(theme.value));
	const address = `${location.origin}${location.pathname}#add=`;
	$("share-address").textContent = address;
	$("copy-share-address").addEventListener("click", async () => {
		try {
			await navigator.clipboard.writeText(address);
			toast("Copied");
		} catch {
			getSelection()?.selectAllChildren($("share-address"));
			toast("Select and copy the address");
		}
	});
}
initInstall();
keepOffline((reload) =>
	toast("A new version is ready", {
		label: "Reload",
		run: () => {
			if (!state.running || window.confirm("A book is being made. Reload anyway?")) {
				reload();
			}
		},
		ms: 30_000,
	}),
);
void start();

// Settings → Blocked links: whether to use dala's relay
{
	const relaySelect = $<HTMLSelectElement>("relay-use");
	relaySelect.value = relayUse();
	$("relay-note-ok").addEventListener("click", relayNoted);
	const url = $<HTMLInputElement>("relay-url");
	const key = $<HTMLInputElement>("relay-key");
	const status = (text: string) => {
		$("relay-status").textContent = text;
	};
	const show = () => {
		const own = ownRelay();
		url.value = own?.url ?? "";
		key.value = own?.turnstileSiteKey ?? "";
		$("relay-reset").hidden = !own;
		status(own ? "Your own relay is used." : "");
	};
	show();
	$("relay-save").addEventListener("click", async () => {
		try {
			const config = (await onPage("dala")).validateRelayConfig({ url: url.value, turnstileSiteKey: key.value });
			localStorage.setItem("epub-tools:own-relay", JSON.stringify(config));
			relayFetcher = undefined;
			show();
		} catch (error) {
			status(message(error));
		}
	});
	$("relay-reset").addEventListener("click", () => {
		localStorage.removeItem("epub-tools:own-relay");
		relayFetcher = undefined;
		show();
		status("The shared relay is used.");
	});
	$("relay-note-change").addEventListener("click", () => {
		relayNoted();
		$("open-settings").click();
		relaySelect.scrollIntoView({ block: "center" });
		relaySelect.focus({ preventScroll: true });
	});
	relaySelect.addEventListener("change", () => {
		localStorage.setItem("epub-tools:relay", relaySelect.value);
		relayNoted();
		render();
	});
}
