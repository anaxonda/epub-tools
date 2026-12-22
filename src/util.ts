// Small pure helpers: links, names, the one-line summaries. No DOM, so the
// unit tests run them in Node.

import type { BookInfo, Capture } from "./types.ts";

/** The http(s) links in pasted text, in order, each once. */
export function parseLinks(text: string): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)) {
		let link = match[0].replace(/[),.;:!?\]]+$/, (tail) =>
			// keep a closing bracket that belongs to the link
			tail.startsWith(")") && match[0].includes("(") ? ")" : "",
		);
		try {
			link = new URL(link).href;
		} catch {
			continue;
		}
		if (!found.includes(link)) {
			found.push(link);
		}
	}
	return found;
}

/**
 * What another app shared, from the page's address: `#add=…` (an iPhone
 * Shortcut, or any link; never sent to the server) or `?url=…&text=…`
 * (Android's Share menu, see the manifest). Undefined when nothing was.
 */
export function sharedText(href: string): string | undefined {
	const { hash, searchParams } = new URL(href);
	if (hash.startsWith("#add=")) {
		const text = hash.slice(5);
		if (/^https?:\/\//i.test(text)) {
			return text; // not encoded: as it is, whatever is in it
		}
		try {
			return decodeURIComponent(text);
		} catch {
			return text;
		}
	}
	const shared = ["url", "text", "title"].map((name) => searchParams.get(name));
	return shared.some((part) => part !== null) ? shared.filter(Boolean).join("\n") : undefined;
}

/** "news.ycombinator.com" → "news.ycombinator.com", without "www.". */
export function siteOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return url;
	}
}

const names = new Map<string, Intl.DisplayNames | null>();
/** "fr" → "French" (in the page's language). */
export function languageName(code: string | undefined, locale = "en"): string {
	if (!code) {
		return "";
	}
	let display = names.get(locale);
	if (display === undefined) {
		try {
			display = new Intl.DisplayNames([locale], { type: "language" });
		} catch {
			display = null;
		}
		names.set(locale, display);
	}
	try {
		return display?.of(code) ?? code;
	} catch {
		return code;
	}
}

/** Languages to translate into (Google Translate's codes; language models take their names). */
export const TARGETS =
	"af sq am ar hy az eu be bn bs bg ca zh-CN zh-TW hr cs da nl en eo et fil fi fr gl ka de el gu ht ha he hi hu is ig id ga it ja kn kk km rw ko ku ky lo la lv lt lb mk mg ms ml mt mi mr mn my ne no fa pl pt pt-PT pa ro ru sm gd sr sn sd si sk sl so es su sw sv tg ta tt te th tr tk uk ur ug uz vi cy xh yi yo zu".split(" ");
const TARGET_NAMES: Record<string, [string, string]> = {
	"zh-CN": ["Chinese (Simplified)", "简体中文"],
	"zh-TW": ["Chinese (Traditional)", "繁體中文"],
	pt: ["Portuguese (Brazil)", "Português (Brasil)"],
	"pt-PT": ["Portuguese (Portugal)", "Português (Portugal)"],
	ku: ["Kurdish (Kurmanji)", "Kurdî"],
};
/** A target's name in English and in the language itself. */
export function targetNames(code: string): { name: string; own: string } {
	const [name, own] = TARGET_NAMES[code] ?? [languageName(code), languageName(code, code)];
	return { name, own: own === code || own === name ? "" : own };
}
const plainText = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Languages matching a search by either name or by code; names that start with it first. */
export function searchTargets(codes: readonly string[], query: string): string[] {
	const wanted = plainText(query.trim());
	if (!wanted) {
		return [...codes];
	}
	const rank = (code: string) => {
		const { name, own } = targetNames(code);
		const texts = [plainText(name), plainText(own)];
		return code.toLowerCase() === wanted ? 0 : texts.some((t) => t.startsWith(wanted)) ? 1 : texts.some((t) => t.includes(wanted)) ? 2 : 3;
	};
	return codes
		.map((code) => ({ code, rank: rank(code) }))
		.filter((item) => item.rank < 3)
		.sort((a, b) => a.rank - b.rank)
		.map((item) => item.code);
}

/** The browser's language as a base code: "en-GB" → "en". */
export function browserLanguage(languages: readonly string[]): string {
	for (const tag of languages) {
		const base = tag.split("-")[0]?.toLowerCase();
		if (base && /^[a-z]{2,3}$/.test(base)) {
			return base;
		}
	}
	return "en";
}

const article = (word: string) => (/^[aeiou]/i.test(word) ? "An" : "A");
const plural = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

/** "A French book, 32 chapters" / "A French book with its English translation, 32 chapters". */
export function describeBook(info: BookInfo): string {
	const language = languageName(info.language);
	const what = info.kind === "reader-html" ? "reader page" : "book";
	let text = language ? `${article(language)} ${language} ${what}` : `A ${what}`;
	if (info.translationLanguage) {
		const other = languageName(info.translationLanguage);
		text += ` with ${info.machine ? "a machine" : "its"} ${other} translation`;
	}
	const chapters = info.chapters?.length ?? 0;
	if (chapters > 1) {
		text += `, ${plural(chapters, "chapter")}`;
	}
	return text;
}

export type Row = {
	url: string;
	status: "busy" | "ok" | "blocked" | "failed";
	capture?: Capture;
	message?: string;
	/** fetched through dala's relay; `archived` is the Wayback timestamp if an archived copy was used */
	relayed?: boolean;
	archived?: string;
	/** fetched by the extension, with the reader's own logins */
	extension?: boolean;
	/** the article a Hacker News or Reddit thread links to, fetched along with the thread */
	article?: {
		url: string;
		status: "busy" | "ok" | "blocked" | "failed";
		capture?: Capture;
		relayed?: boolean;
		archived?: string;
		extension?: boolean;
		message?: string;
		done?: Promise<void>;
	};
	title?: string;
	comments?: number;
};

/** "3 articles, 2 with comments" (and what's still missing). */
export function describeQueue(rows: Row[]): string {
	const ready = rows.filter((row) => row.status === "ok");
	const parts: string[] = [];
	if (ready.length) {
		let text = plural(ready.length, "article");
		const withComments = ready.filter(
			(row) => (row.comments ?? row.capture?.comments ?? 0) > 0,
		).length;
		if (withComments) {
			text +=
				withComments === ready.length && ready.length > 1
					? ", all with comments"
					: withComments === 1 && ready.length === 1
						? " with comments"
						: `, ${withComments} with comments`;
		}
		parts.push(text);
	}
	const busy = rows.filter((row) => row.status === "busy").length;
	if (busy) {
		parts.push(`${busy} loading`);
	}
	const blocked = rows.filter((row) => row.status === "blocked").length;
	if (blocked) {
		parts.push(`${blocked} blocked`);
	}
	const failed = rows.filter((row) => row.status === "failed").length;
	if (failed) {
		parts.push(`${failed} not found`);
	}
	return parts.join(" · ");
}

/** A file name from a title: no characters file systems refuse. */
export function fileBase(title: string): string {
	const base = title
		.normalize("NFC")
		.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120)
		.replace(/[. ]+$/, "");
	return base || "book";
}

export type FileKind = "epub" | "pdf" | "backup" | "html" | "unknown";
/** What a dropped file is, from its first bytes and name. */
export function fileKind(name: string, head: Uint8Array): FileKind {
	if (new TextDecoder("latin1").decode(head.slice(0, 5)) === "%PDF-" || /\.pdf$/i.test(name)) {
		return "pdf";
	}
	const zip = head[0] === 0x50 && head[1] === 0x4b;
	if (zip) {
		const text = new TextDecoder("latin1").decode(head.slice(30, 100));
		if (text.startsWith("mimetype") && text.includes("application/epub+zip")) {
			return "epub";
		}
		if (/\.epub$/i.test(name)) {
			return "epub";
		}
		return "backup";
	}
	if (/\.x?html?$/i.test(name)) {
		return "html";
	}
	const start = new TextDecoder().decode(head.slice(0, 64)).trimStart();
	if (start.startsWith("<")) {
		return "html";
	}
	return "unknown";
}

export function formatSize(bytes: number): string {
	if (bytes >= 1024 ** 3) {
		const gb = bytes / 1024 ** 3;
		return `${gb < 10 ? gb.toFixed(1).replace(/\.0$/, "") : Math.round(gb)} GB`;
	}
	if (bytes < 1024 * 1024) {
		return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	}
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "about 3 minutes", "about $0.12" */
export function describeEstimate(e: {
	paragraphs: number;
	minutes: number;
	dollars?: number;
}): string {
	const parts = [`${e.paragraphs.toLocaleString("en")} paragraphs`];
	parts.push(
		e.minutes < 1 ? "under a minute" : `about ${plural(Math.round(e.minutes), "minute")}`,
	);
	if (e.dollars !== undefined) {
		parts.push(
			e.dollars < 0.01 ? "under 1¢" : `about $${e.dollars.toFixed(2)}`,
		);
	} else {
		parts.push("free");
	}
	return parts.join(" · ");
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const unescape = (text: string) =>
	text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) =>
		name[0] === "#"
			? String.fromCodePoint(name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)))
			: (entities[name.toLowerCase()] ?? all),
	);

/**
 * A title and comment count for a queue row, when the capture doesn't say:
 * the page's <title>, or for a Hacker News item its title and comments.
 */
export function captureSummary(capture: Capture): { title?: string; comments?: number } {
	if (capture.title) {
		return { title: capture.title, comments: capture.comments };
	}
	const responses = capture.responses as Record<string, string> | undefined;
	for (const body of Object.values(responses ?? {})) {
		try {
			const item = JSON.parse(body) as { title?: string; children?: unknown[] };
			const count = (node: { children?: unknown[] }): number =>
				(node.children ?? []).reduce<number>((n, child) => n + 1 + count(child as { children?: unknown[] }), 0);
			if (item.title) {
				return { title: item.title, comments: count(item) };
			}
		} catch {}
	}
	const html = typeof capture.html === "string" ? capture.html : "";
	const og = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)/i.exec(html)?.[1];
	const title = og ?? /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
	return { title: title ? unescape(title).replace(/\s+/g, " ").trim() || undefined : undefined };
}

/** Which way in suits this browser for sites that block other websites. */
export type Way = "extension" | "bookmarklet";
/**
 * The extension where it installs (desktop Chrome, Edge, Brave, Firefox, and
 * Firefox on Android); the bookmarklet on iPhone and iPad, in Safari and in
 * Chrome on Android.
 */
export function recommendedWay(userAgent: string, touchPoints = 0): Way {
	const ua = userAgent;
	// iPadOS reports itself as a Mac, with touch
	if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) {
		return "bookmarklet";
	}
	if (/Android/.test(ua)) {
		return /Firefox\//.test(ua) ? "extension" : "bookmarklet";
	}
	if (/Firefox\/|Edg\/|Chrome\/|Chromium\//.test(ua)) {
		return "extension";
	}
	return "bookmarklet";
}

/** "just now", "today", "yesterday", "3 days ago", "2 weeks ago", "5 months ago". */
export function usedAgo(then: number, now = Date.now()): string {
	if (now - then < 60_000) {
		return "just now";
	}
	const day = (t: number) => {
		const d = new Date(t);
		return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
	};
	const days = day(now) - day(then);
	if (days <= 0) {
		return "today";
	}
	if (days === 1) {
		return "yesterday";
	}
	if (days < 14) {
		return `${days} days ago`;
	}
	if (days < 60) {
		return `${Math.floor(days / 7)} weeks ago`;
	}
	if (days < 365) {
		return `${Math.floor(days / 30)} months ago`;
	}
	return "over a year ago";
}

/**
 * The page "Check it works" opens. dala's own test page, once published:
 * https://anaxonda.github.io/dala/lib/bookmarklet-test.html
 */
export const CHECK_PAGE = "https://anaxonda.github.io/dala/lib/bookmarklet-test.html";
const CHECK_PAGES = ["https://anaxonda.github.io/dala/lib/bookmarklet-test.html", CHECK_PAGE];
/** Is this a page only used to check the bookmarklet (so not one to read)? */
export function isCheckPage(url: string): boolean {
	try {
		const u = new URL(url);
		return CHECK_PAGES.includes(`${u.origin}${u.pathname}`);
	} catch {
		return false;
	}
}
