// A stand-in for bitextual.js that follows docs/contract.md, for working on
// the shell before the real bundle exists. It makes no real EPUBs: "EPUB"
// bytes here are JSON documents describing a book.

export const version = "stub";
const enc = new TextEncoder();
const dec = new TextDecoder();
const err = (message, code) => Object.assign(new Error(message), { code });
const read = (bytes) => {
	try {
		return JSON.parse(dec.decode(bytes));
	} catch {
		return {
			title: "A stub book",
			language: "fr",
			kind: "plain",
			chapters: Array.from({ length: 12 }, (_, i) => ({ title: `Chapter ${i + 1}`, paragraphs: 40 })),
		};
	}
};
const write = (book) => enc.encode(JSON.stringify(book));
const wait = (ms, signal) =>
	new Promise((resolve, reject) => {
		const t = setTimeout(resolve, ms);
		signal?.addEventListener("abort", () => {
			clearTimeout(t);
			reject(err("Stopped.", "cancelled"));
		});
	});

export function describe() {
	return { name: "bitextual (stub)", version, functions: ["describeEpub", "pair", "translate", "estimate", "convert", "readerHtml", "library"] };
}
export async function describeEpub(bytes) {
	const b = read(bytes);
	return { title: b.title, author: b.author ?? "", language: b.language, chapters: b.chapters, kind: b.kind, translationLanguage: b.translationLanguage, machine: b.machine };
}
export async function pair(original, translation, o = {}) {
	const a = read(original), t = read(translation);
	for (let i = 1; i <= 4; i++) {
		await wait(30, o.signal);
		o.onProgress?.(i, 4, "Pairing");
	}
	return write({ ...a, kind: "footnote", translationLanguage: t.language, machine: false, pairs: 1200 });
}
export async function translate(original, o = {}) {
	const a = read(original);
	if (o.provider !== "google" && !o.key && o.provider !== "compatible") throw err("Add an API key first.", "key");
	const total = o.limit ?? 6;
	for (let i = 1; i <= total; i++) {
		await wait(20, o.signal);
		o.onProgress?.(i, total, "Translating");
	}
	return write({ ...a, kind: "footnote", translationLanguage: o.targetLanguage, machine: true });
}
export async function estimate(original, o = {}) {
	const a = read(original);
	const paragraphs = a.chapters.reduce((n, c) => n + c.paragraphs, 0);
	return { paragraphs, requests: Math.ceil(paragraphs / 20), minutes: Math.ceil(paragraphs / 400), dollars: o.provider === "google" ? undefined : paragraphs * 0.0004 };
}
export async function convert(bytes, o = {}) {
	const b = read(bytes);
	if (o.to === "reader-html") return readerHtml(bytes);
	return write({ ...b, kind: o.to === "plain" ? "plain" : o.to });
}
export async function readerHtml(bytes, o = {}) {
	const b = read(bytes);
	return `<!doctype html><meta charset="utf-8"><title>${b.title}</title><body><h1>${b.title}</h1><p class="pair">${b.pairs ?? 0} pairs</p></body>`;
}
const mem = new Map();
export const library = {
	async list() {
		return [...mem.values()].map(({ master, original, ...rest }) => rest);
	},
	async get(id) {
		return mem.get(id);
	},
	async put(book) {
		const id = book.id ?? crypto.randomUUID();
		mem.set(id, { ...book, id, added: Date.now() });
		return id;
	},
	async remove(id) {
		mem.delete(id);
	},
	async exportAll() {
		return write({ books: [...mem.values()].map((b) => ({ ...b, master: [...b.master] })) });
	},
	async importAll(zip) {
		const data = read(zip);
		for (const b of data.books ?? []) mem.set(b.id, { ...b, master: new Uint8Array(b.master) });
		return (data.books ?? []).length;
	},
};
