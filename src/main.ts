// The page: three steps (what to read, translate?, make it), My books and
// Settings. It only wires things together: every EPUB is made, changed,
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
import {
	connectOpenRouter,
	finishOpenRouter,
	getKey,
	type KeyProvider,
	keyStatus,
	onKeysChange,
	PROVIDER_NAMES,
	setKey,
} from "./keys.ts";
import { putPending, takePending } from "./pending.ts";
import { type Prepared, saveFile, shareButton } from "./share.ts";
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
	/** adding a translation to this saved book */
	into?: string;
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
			"That isn't a file this page can open. Choose an EPUB, a reader page (.html) or a My books backup (.zip).",
		);
		return;
	}
	await chooseFile(file.name, bytes);
}

async function chooseFile(name: string, bytes: Uint8Array, into?: string) {
	$("summary").textContent = "Reading the book…";
	try {
		const info = await call<BookInfo>("bitextual", "describeEpub", [
			bytes.slice(),
		]);
		state.input = { kind: "file", name, bytes, info, into };
		state.rows = [];
		$("summary").textContent = describeBook(info);
		if (info.title) {
			$("chosen-name").textContent = info.title;
		}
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
	$("chosen-name").textContent = state.input?.info.title || name;
	clearResult();
	render();
}

$("chosen-clear").addEventListener("click", () => {
	state.input = undefined;
	state.rows = [];
	$("summary").textContent = "";
	clearResult();
	render();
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
	$("add-links").hidden = !parseLinks(linksBox.value).length;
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
	$("add-links").hidden = true;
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

function startLinks() {
	if (state.input?.kind !== "links") {
		state.input = { kind: "links" };
		clearResult();
	}
}

/** "ask" | "always" | "never": whether blocked links go through dala's relay */
function relayUse(): string {
	return localStorage.getItem("epub-tools:relay") ?? "ask";
}
const RELAY = { url: "https://dala-page-relay.edibilia.workers.dev", turnstileSiteKey: "0x4AAAAAAG6ASs5Z4FZo_YJb" };
let relayFetcher: unknown;
const archivedAt = new Map<string, string>();
/** One relay fetcher for the page (it keeps a short session after the Cloudflare check). */
async function getRelay() {
	if (!relayFetcher) {
		const dala = await onPage("dala");
		relayFetcher = dala.relay({
			...RELAY,
			onSource: ({ url, timestamp }: { url: string; timestamp?: string }) => {
				if (timestamp) archivedAt.set(url, timestamp);
			},
			onError: (error: Error) => toast(error.message),
		});
	}
	return relayFetcher;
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
	} catch (error) {
		row.status = "failed";
		row.message = `The relay couldn't get it: ${message(error)}`;
	}
	render();
}

async function fetchRow(row: Row) {
	row.status = "busy";
	row.message = undefined;
	render();
	try {
		row.capture = await call<Capture>("dala", "capture", [row.url, {}], { long: 1 });
		Object.assign(row, captureSummary(row.capture));
		row.status = "ok";
	} catch (error) {
		row.status = codeOf(error) === "cors" ? "blocked" : "failed";
		// a blocked row says what to do in renderQueue
		row.message = row.status === "blocked" ? undefined : message(error);
		if (row.status === "blocked" && relayUse() === "always") {
			return relayRow(row);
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
	} else {
		state.rows.push({ url: capture.url, status: "ok", capture, ...about });
	}
	render();
	toast(`Added “${about.title || siteOf(capture.url)}”`);
}

/** dala's linkedStatus, once dala is loaded on the page (it is by the time pages arrive). */
let linkedStatus: ((thread: Capture, all: Capture[]) => { url: string; ready: boolean; label: string; hint?: string } | undefined) | undefined;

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
					? "This site needs the bookmarklet or extension. "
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
		const linked = row.capture && linkedStatus ? linkedStatus(row.capture, state.rows.flatMap((r) => (r.capture ? [r.capture] : []))) : undefined;
		if (linked) {
			const note = linked.ready
				? el("span", { className: "linked ok", textContent: linked.label })
				: el("a", { className: "linked", href: linked.url, target: "_blank", rel: "noopener noreferrer", textContent: linked.label });
			detail.append(" · ", note);
			if (linked.hint) detail.append(" · ", linked.hint);
		}
		if (row.relayed) {
			detail.append(" · ", row.archived ? `archived copy (${row.archived.slice(0, 4)}-${row.archived.slice(4, 6)}-${row.archived.slice(6, 8)})` : "via relay");
		}
		if (row.status === "blocked" && relayUse() !== "never") {
			const viaRelay = el("button", { type: "button", className: "link", textContent: "Fetch it through the relay" });
			viaRelay.addEventListener("click", () => void relayRow(row));
			detail.append(viaRelay, " · or ");
		}
		if (row.status === "blocked") {
			const open = el("a", { href: row.url, target: "_blank", rel: "noopener", textContent: "Open it" });
			detail.append(open, extensionInfo() ? " and use the extension." : " and tap the bookmarklet.");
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
		list.append(
			el(
				"li",
				{ className: cls, title: row.url },
				el("span", { className: "st", textContent: status, ariaLabel: row.status }),
				text,
				remove,
			),
		);
	}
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
	line.hidden = !((state.input?.kind === "links" && state.rows.length) || checkedHere);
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
		text = `Bookmarklet set up (used ${usedAgo(used)}) — open an article and tap it to add it here.`;
	} else {
		mark = "⚠";
		kind = state.rows.some((row) => row.status === "blocked") ? "warn" : "tip";
		text = `Most news sites and blogs block other websites from reading them. To add those, set up ${way === "extension" ? "the extension or the bookmarklet" : "the bookmarklet"} (30 seconds).`;
	}
	line.className = `access ${kind}`;
	$("access-mark").textContent = mark;
	$("access-text").textContent = text;
	setup.hidden = mark === "✓";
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

// ------------------------------------------------------------------ step 2: translate?

const choiceInputs = [
	...document.querySelectorAll<HTMLInputElement>('input[name="translate"]'),
];
const choice = () =>
	(choiceInputs.find((input) => input.checked)?.value ?? "none") as
		| "none"
		| "machine"
		| "published";
for (const input of choiceInputs) {
	input.addEventListener("change", () => render());
}

const target = $<HTMLSelectElement>("target");
const TARGETS = [
	"en", "fr", "de", "es", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl",
	"cs", "hu", "ro", "el", "tr", "ru", "uk", "ar", "he", "hi", "bn", "zh",
	"ja", "ko", "vi", "th", "id",
];
{
	const mine = browserLanguage(navigator.languages ?? [navigator.language]);
	const codes = TARGETS.includes(mine) ? TARGETS : [mine, ...TARGETS];
	const options = codes
		.map((code) => ({ code, name: languageName(code) }))
		.sort((a, b) => a.name.localeCompare(b.name));
	for (const { code, name } of options) {
		target.append(el("option", { value: code, textContent: name }));
	}
	target.value = localStorage.getItem("epub-tools:target") ?? mine;
	target.addEventListener("change", () => {
		localStorage.setItem("epub-tools:target", target.value);
		render();
	});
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
			? `All ${chapters.length} chapters`
			: `${picked.length} of ${chapters.length} chapters`;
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
	if (choice() !== "machine" || state.input?.kind !== "file") {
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
	if (c === "machine" && needsKey()) {
		return "Add a key or connect in step 2.";
	}
	if (c === "published" && !state.translation) {
		return "Choose the translation in step 2.";
	}
	if (c === "published" && $<HTMLInputElement>("fill").checked && needsKey()) {
		return "Filling gaps needs a key: add one under “Translate it for me”.";
	}
	if (c === "machine" && chosenChapters()?.length === 0) {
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
	try {
		const sources: { title: string; epub: Uint8Array; omitted: Omitted[] }[] = [];
		if (input.kind === "links") {
			const captures = state.rows
				.filter((row) => row.status === "ok" && row.capture)
				.map((row) => row.capture as Capture);
			const each = $<HTMLSelectElement>("opt-split").value === "each";
			const groups = each ? captures.map((c) => [c]) : [captures];
			// pages that came through the relay get their pictures through it too, on this page
			const relayed = new Set(state.rows.filter((row) => row.relayed).map((row) => row.capture));
			for (const group of groups) {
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
		} else {
			sources.push({ title: input.info.title, epub: input.bytes, omitted: [] });
		}
		const made: Book[] = [];
		for (const source of sources) {
			const original = source.epub;
			let master = original;
			const c = choice();
			if (c === "machine" && !isBilingual(input)) {
				master = await call<Uint8Array>(
					"bitextual",
					"translate",
					[original.slice(), translateOptions()],
					{ long: 1, signal, onProgress: progress("Translating"), onReport },
				);
			} else if (c === "published" && state.translation && !isBilingual(input)) {
				const fill = $<HTMLInputElement>("fill").checked;
				master = await call<Uint8Array>(
					"bitextual",
					"pair",
					[
						original.slice(),
						state.translation.bytes.slice(),
						{
							fillGaps: fill ? "all" : "none",
							translator: fill ? translateOptions() : undefined,
						},
					],
					{ long: 2, signal, onProgress: progress("Pairing the translation"), onReport },
				);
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
					language: info.language,
					translationLanguage: info.translationLanguage,
					author: info.author,
					kind: info.kind,
					chapters: info.chapters?.length,
					machine: info.machine,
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
		showResult(made);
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
	showError("make-error", undefined);
}

function bookMetaLine(meta: BookMeta | undefined): string {
	const parts: string[] = [];
	const lang = languageName(meta?.language);
	const other = languageName(meta?.translationLanguage);
	if (lang && other) {
		parts.push(`${lang} · ${other}`);
	} else if (lang) {
		parts.push(lang);
	}
	if (meta?.author) {
		parts.push(String(meta.author));
	}
	if (meta?.chapters && Number(meta.chapters) > 1) {
		parts.push(`${meta.chapters} chapters`);
	}
	return parts.join(" · ");
}

const omittedWhat = (what: string) =>
	({ article: "The linked article", page: "A page", images: "Pictures" })[what] ?? what.charAt(0).toUpperCase() + what.slice(1);

function showResult(books: Book[]) {
	const box = $("result");
	box.hidden = false;
	const actions = $("result-actions");
	actions.replaceChildren();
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
	if (books.length > 1) {
		$("result-title").textContent = `${books.length} books made`;
		$("result-meta").textContent = state.save ? "They're in My books below." : "They're in My books below, until you close this tab.";
		return;
	}
	const book = books[0] as Book;
	state.result = book;
	$("result-title").textContent = book.title;
	$("result-meta").textContent = [bookMetaLine(book.meta), formatSize(book.master.length)].filter(Boolean).join(" · ");
	const report = (book.meta.report as string[] | undefined) ?? [];
	$("report").hidden = !report.length;
	$("report").replaceChildren(...report.map((line) => el("li", { textContent: line })));
	actions.append(...bookActions(itemOf(book), true));
	box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ------------------------------------------------------------------ reading, downloading, sharing

/** A made or saved book, its bytes loaded only when needed. */
type Item = {
	id?: string;
	title: string;
	meta: BookMeta;
	hasOriginal: boolean;
	load: () => Promise<Book>;
};
const itemOf = (book: Book): Item => ({
	id: book.id,
	title: book.title,
	meta: book.meta,
	hasOriginal: Boolean(book.original),
	load: async () => book,
});

/** One download, from a menu here or the reader's own Download ▾. */
async function downloadAs(item: Item, format: Format) {
	try {
		const book = await item.load();
		if (format === "pdf") {
			await printPdf(book);
			return;
		}
		const prepared = await prepare(book, format);
		saveFile(prepared.blob, prepared.name);
	} catch (error) {
		toast(message(error));
	}
}

/** The actions for a made or saved book: Read now, Download ▾, Send / Share…. */
function bookActions(item: Item, primary: boolean): HTMLElement[] {
	const read = el("button", {
		type: "button",
		className: primary ? "primary" : "secondary",
		textContent: primary ? "Read now" : "Read",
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
	return [read, downloadMenu(item), share];
}

type Format = "footnote" | "inline" | "plain" | "reader-html" | "pdf" | "original";

const bilingual = (meta: BookMeta) =>
	Boolean(meta.translationLanguage) || meta.kind === "footnote" || meta.kind === "inline";

function defaultFormat(meta: BookMeta): Format {
	return bilingual(meta) ? display() : "plain";
}

function formats(item: Item): { format: Format; label: string; note: string }[] {
	const list: { format: Format; label: string; note: string }[] = [];
	if (bilingual(item.meta)) {
		const footnote = { format: "footnote" as Format, label: "EPUB, translation in popups", note: "Kobo, KOReader, Apple Books" };
		const inline = { format: "inline" as Format, label: "EPUB, translation underneath", note: "Any e-reader, Kindle" };
		list.push(...(display() === "inline" ? [inline, footnote] : [footnote, inline]));
		list.push({ format: "plain", label: "EPUB, original only", note: "Without the translation" });
	} else {
		list.push({ format: "plain", label: "EPUB", note: "For any e-reader" });
	}
	list.push({ format: "reader-html", label: "Web page (.html)", note: "Opens in any browser, offline" });
	list.push({ format: "pdf", label: "PDF", note: "Through the print dialog" });
	if (item.hasOriginal) {
		list.push({ format: "original", label: "Original", note: "As uploaded or first made" });
	}
	return list;
}

async function prepare(book: Book, format: Format): Promise<Prepared> {
	const base = fileBase(book.title);
	switch (format) {
		case "footnote":
		case "inline":
		case "plain": {
			const bytes =
				format === "plain" && !bilingual(book.meta)
					? book.master
					: await call<Uint8Array>("bitextual", "convert", [
							book.master.slice(),
							{ to: format, paragraphBreaks: breaks() },
						]);
			const suffix = bilingual(book.meta) ? { footnote: "", inline: " (inline)", plain: " (original)" }[format] : "";
			return { blob: new Blob([bytes as BlobPart], { type: MEDIA_EPUB }), name: `${base}${suffix}.epub`, title: book.title };
		}
		case "reader-html": {
			const html = await call<string>("bitextual", "readerHtml", [book.master.slice(), {}]);
			return { blob: new Blob([html], { type: "text/html" }), name: `${base}.html`, title: book.title };
		}
		case "original": {
			const bytes = book.original ?? book.master;
			return { blob: new Blob([bytes as BlobPart], { type: MEDIA_EPUB }), name: `${base} (original).epub`, title: book.title };
		}
		default:
			throw new Error("Choose PDF from the Download menu.");
	}
}

/** PDF: dala's print pages, shown in print.html, then the browser's print dialog. */
async function printPdf(book: Book) {
	const epub = bilingual(book.meta)
		? await call<Uint8Array>("bitextual", "convert", [book.master.slice(), { to: "inline", paragraphBreaks: breaks() }])
		: book.master;
	toast("Preparing the pages to print…");
	const html = await call<string>("dala", "printHtml", [epub.slice(), pageSize(), {}], { long: 2 });
	document.querySelector("iframe.print-frame")?.remove();
	const frame = el("iframe", { className: "print-frame", title: "Print", src: "print.html" });
	frame.setAttribute("aria-hidden", "true");
	document.body.append(frame);
	await new Promise((ok) => frame.addEventListener("load", ok, { once: true }));
	frame.contentWindow?.postMessage({ print: html }, location.origin);
}

let menuCount = 0;
function downloadMenu(item: Item): HTMLElement {
	const template = $<HTMLTemplateElement>("download-menu");
	const menu = (template.content.firstElementChild as HTMLDetailsElement).cloneNode(true) as HTMLDetailsElement;
	const list = menu.querySelector(".menu-list") as HTMLElement;
	list.id = `menu-${++menuCount}`;
	menu.addEventListener("toggle", () => {
		if (!menu.open) {
			return;
		}
		list.replaceChildren(
			...formats(item).map(({ format, label, note }) => {
				const option = el("button", { type: "button", role: "menuitem" }, label, el("small", { textContent: note }));
				option.dataset.format = format;
				option.addEventListener("click", async () => {
					menu.open = false;
					await downloadAs(item, format);
				});
				return option;
			}),
		);
		// open upwards when there's no room below
		const box = menu.getBoundingClientRect();
		menu.classList.toggle("up", window.innerHeight - box.bottom < 340 && box.top > 340);
		menu.classList.toggle("right", window.innerWidth - box.left < 250);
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

// the reader, over the page
let readerUrl: string | undefined;
let readerItem: Item | undefined;
async function openReader(epub: Uint8Array, title: string, id?: string, item?: Item) {
	try {
		// with a book behind it, the reader gets its own Download ▾ (the files are made here)
		const options = item ? { download: { formats: formats(item).map((f) => f.format) } } : {};
		let html = await call<string>("bitextual", "readerHtml", [epub.slice(), options]);
		readerItem = item;
		if (id && state.save) {
			// the reader keeps its place under the saved book's id
			html = html.replace(/<html(\s|>)/u, `<html data-book-id="${id.replace(/[^\w-]/g, "")}"$1`);
			void call("books", "touch", [state.save, id]).catch(() => {});
		}
		if (readerUrl) {
			URL.revokeObjectURL(readerUrl);
		}
		readerUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
		$<HTMLIFrameElement>("reader-frame").src = readerUrl;
		$("reader-title").textContent = title;
		$("reader").hidden = false;
		document.body.style.overflow = "hidden";
		history.pushState({ reader: true }, "");
		$("reader-close").focus();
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
	$<HTMLIFrameElement>("reader-frame").src = "about:blank";
	readerItem = undefined;
	if (readerUrl) {
		URL.revokeObjectURL(readerUrl);
		readerUrl = undefined;
	}
	if (!fromHistory && history.state?.reader) {
		history.back();
	}
	void renderBooks();
}
$("reader-close").addEventListener("click", () => closeReader());
window.addEventListener("popstate", () => closeReader(true));
window.addEventListener("message", (event) => {
	// the reader's own back button
	if (event.source !== $<HTMLIFrameElement>("reader-frame").contentWindow) {
		return;
	}
	if (event.data === "close" || event.data?.type === "close") {
		closeReader();
	} else if (event.data?.type === "download" && readerItem) {
		const format = event.data.format as Format;
		if (formats(readerItem).some((f) => f.format === format)) {
			void downloadAs(readerItem, format);
		}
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
			if (!bilingual(meta)) {
				const add = el("button", { type: "button", className: "secondary", textContent: "Add translation" });
				add.addEventListener("click", async () => {
					const full = await item.load().catch((error) => toast(message(error)));
					if (!full) {
						return;
					}
					await chooseFile(full.title, full.original ?? full.master, full.id);
					const machine = choiceInputs.find((input) => input.value === "machine");
					if (machine) {
						machine.checked = true;
					}
					render();
					$("step-translate").scrollIntoView({ behavior: "smooth", block: "start" });
				});
				actions.append(add);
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
		? "Books you make appear here, saved in this browser."
		: "Books you make appear here until you close this tab.";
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
		saveFile(new Blob([zip as BlobPart], { type: "application/zip" }), `My books ${new Date().toISOString().slice(0, 10)}.zip`);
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
	if (!save) {
		forgetPositions();
	}
	renderSaveNote();
	void renderBooks();
});

function renderKeysSettings() {
	const list = $("keys");
	list.replaceChildren(
		...(Object.keys(PROVIDER_NAMES) as KeyProvider[]).map((p) => {
			const status = keyStatus(p);
			const item = el("li", {}, el("span", { textContent: status || `${PROVIDER_NAMES[p]}: no key` }));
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
	// step 1
	const file = input?.kind === "file";
	$("drop").hidden = file;
	$("chosen").hidden = !file;
	renderQueue();
	renderAccess();
	if (input?.kind === "links") {
		$("summary").textContent = describeQueue(state.rows);
	} else if (!input) {
		$("summary").textContent = "";
	}
	$("step-input").classList.toggle("ready", Boolean(input) && !readyToMake()?.startsWith("Loading") && !readyToMake()?.startsWith("None") && !readyToMake()?.startsWith("Choose a file"));

	// step 2
	const two = input && isBilingual(input);
	const published = choiceInputs.find((i) => i.value === "published") as HTMLInputElement;
	(published.closest(".choice") as HTMLElement).hidden = input?.kind === "links";
	if (input?.kind === "links" && published.checked) {
		(choiceInputs[0] as HTMLInputElement).checked = true;
	}
	for (const i of choiceInputs) {
		i.disabled = Boolean(two) && i.value !== "none";
	}
	if (two && choice() !== "none") {
		(choiceInputs[0] as HTMLInputElement).checked = true;
	}
	$("already").hidden = !two;
	if (two && input?.kind === "file") {
		$("already").textContent = `This book already has ${input.info.translationLanguage ? `its ${languageName(input.info.translationLanguage)} translation` : "a translation"}.`;
	}
	$("choices").hidden = Boolean(two);
	const c = choice();
	$("machine").hidden = c !== "machine";
	$("published").hidden = c !== "published";
	const p = provider.value;
	const usesModel = c === "machine" ? p !== "google" : c === "published" && $<HTMLInputElement>("fill").checked;
	if (c === "published" && $<HTMLInputElement>("fill").checked && p === "google") {
		// filling gaps needs a language model: show the choice there
	}
	$("model-box").hidden = c !== "machine" || p === "google";
	$("google-note").hidden = c !== "machine" || p !== "google";
	$("fill-note").hidden = !(c === "published" && $<HTMLInputElement>("fill").checked);
	const keyed = p === "openrouter" || p === "openai";
	$("key-box").hidden = !keyed;
	$("base-url-row").hidden = p !== "compatible";
	model.placeholder = p === "openrouter" ? "openai/gpt-6-luna (default)" : p === "openai" ? "gpt-6-luna (default)" : "e.g. qwen3:8b";
	if (keyed) {
		const status = keyStatus(p);
		$("key-ready").hidden = !status;
		$("key-entry").hidden = Boolean(status);
		$("key-status").textContent = status;
		$("connect").hidden = p !== "openrouter";
		$("key-or").hidden = p !== "openrouter";
		remember.closest("label")!.hidden = Boolean(status);
	}
	$("try").hidden = input?.kind !== "file";
	renderChapters();
	$("step-translate").classList.toggle("ready", c === "none" ? Boolean(input) : !readyToMake());
	void usesModel;
	scheduleEstimate();

	// step 3 options: only what applies
	$("opt-links").hidden = input?.kind !== "links";
	$("opt-translation").hidden = c === "none" && !two;
	$("opt-inline").hidden = c === "none" && !two;
	const why = readyToMake();
	const busy = Boolean(state.running);
	$<HTMLButtonElement>("make").disabled = Boolean(why) || busy;
	// once made, making it again is the lesser choice
	const made = !$("result").hidden;
	$("make").classList.toggle("primary", !made);
	$("make").classList.toggle("secondary", made);
	$("make").textContent = made ? "Make it again" : "Make it";
	$("make-hint").textContent = busy ? "" : (why ?? "");
	$("make-hint").hidden = !why || busy;
}

// ------------------------------------------------------------------ start

async function start() {
	if (!state.save) {
		forgetPositions();
	}
	setSaving(state.save);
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
		dala.receive?.((capture: Capture) => received(capture));
	} catch {}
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
			const wanted = choiceInputs.find((i) => i.value === pending.choice);
			if (wanted) {
				wanted.checked = true;
			}
			if (pending.input) {
				await chooseFile(pending.input.name, pending.input.bytes, pending.input.into);
			} else if (pending.links.length) {
				addLinks(pending.links.join("\n"));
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
void start();

// Settings → Blocked links: whether to use dala's relay
{
	const relaySelect = $<HTMLSelectElement>("relay-use");
	relaySelect.value = relayUse();
	relaySelect.addEventListener("change", () => {
		localStorage.setItem("epub-tools:relay", relaySelect.value);
		render();
	});
}
