// The heavy work, off the page: a module Worker that loads the two vendored
// tool bundles and runs their calls. It holds no EPUB code of its own; it
// passes bytes and options through, adds progress and cancelling, and keeps
// books in memory when saving in this browser is off.

/// <reference lib="webworker" />
import type { BookEntry, StoredBook } from "./types.ts";

type Request = {
	id: number;
	tool: "bitextual" | "dala" | "books";
	fn: string;
	args: unknown[];
	/** where the options object goes, to add onProgress and signal */
	long?: number;
};

// biome-ignore lint/suspicious/noExplicitAny: the bundles are untyped modules
type Module = Record<string, any>;
const modules = new Map<string, Promise<Module>>();
function load(tool: "bitextual" | "dala"): Promise<Module> {
	let module = modules.get(tool);
	if (!module) {
		module = import(
			/* @vite-ignore */ new URL(`./vendor/${tool}/${tool}.js`, import.meta.url)
				.href
		) as Promise<Module>;
		modules.set(tool, module);
	}
	return module;
}

// ---- books: the saved-books store, or memory only when saving is off

const memory = new Map<string, StoredBook>();
/** Each saved book's bytes (master + original), read once. */
const sizes = new Map<string, number>();
const bytesOf = (book: { master?: { byteLength?: number; length?: number } | string; original?: { byteLength?: number; length?: number } | string }) => {
	const n = (part: unknown) =>
		typeof part === "string" ? new TextEncoder().encode(part).byteLength : Number((part as { byteLength?: number } | undefined)?.byteLength ?? 0);
	return n(book.master) + n(book.original);
};
const entry = ({ master, original, ...rest }: StoredBook): BookEntry => ({
	...rest,
	hasOriginal: Boolean(original),
});

async function library() {
	return (await load("bitextual")).library;
}

const books: Record<string, (save: boolean, ...args: never[]) => unknown> = {
	async list(save: boolean) {
		if (save) {
			return (await library()).list();
		}
		return [...memory.values()].map(entry).reverse();
	},
	async get(save: boolean, id: string) {
		return save ? (await library()).get(id) : memory.get(id);
	},
	async put(save: boolean, book: StoredBook) {
		if (save) {
			const id = (await (await library()).put(book)) as string;
			sizes.set(id, bytesOf(book));
			return id;
		}
		const id = book.id ?? crypto.randomUUID();
		memory.set(id, { added: Date.now(), ...book, id });
		return id;
	},
	async remove(save: boolean, id: string) {
		sizes.delete(id);
		if (save) {
			return (await library()).remove(id);
		}
		memory.delete(id);
	},
	async exportAll(save: boolean) {
		const lib = await library();
		return save ? lib.exportAll() : lib.exportAll([...memory.values()]);
	},
	async importAll(save: boolean, zip: Uint8Array) {
		const lib = await library();
		if (save) {
			return lib.importAll(zip);
		}
		// read the backup without storing it, then keep its books here
		const found = (await lib.importAll(zip, { store: false })) as
			| StoredBook[]
			| number;
		if (!Array.isArray(found)) {
			throw Object.assign(
				new Error(
					"Restoring books from a file needs “Save my books in this browser” on.",
				),
				{ code: "storage" },
			);
		}
		for (const book of found) {
			await books.put?.(false, book as never);
		}
		return found.length;
	},
	/** { id: bytes } for every book, master and original together. */
	async sizes(save: boolean) {
		const result: Record<string, number> = {};
		if (!save) {
			for (const [id, book] of memory) {
				result[id] = bytesOf(book);
			}
			return result;
		}
		const lib = await library();
		for (const item of (await lib.list()) as (BookEntry & { size?: number })[]) {
			let size = sizes.get(item.id);
			if (size === undefined) {
				if (!item.hasOriginal && typeof item.size === "number") {
					size = item.size;
				} else {
					const book = (await lib.get(item.id)) as StoredBook | undefined;
					size = book ? bytesOf(book) : 0;
				}
				sizes.set(item.id, size);
			}
			result[item.id] = size;
		}
		return result;
	},
	async touch(save: boolean, id: string) {
		if (save) {
			await (await library()).touch?.(id);
		}
	},
	/** moves every book to the other place: on → this browser, off → memory */
	async move(save: boolean) {
		const lib = await library();
		if (save) {
			for (const book of memory.values()) {
				await lib.put(book);
			}
			memory.clear();
			return;
		}
		for (const item of (await lib.list()) as BookEntry[]) {
			const book = (await lib.get(item.id)) as StoredBook | undefined;
			if (book) {
				memory.set(item.id, { ...book, id: item.id });
			}
			await lib.remove(item.id);
		}
	},
};

// ---- the message loop

const running = new Map<number, AbortController>();

function resolvePath(module: Module, path: string) {
	let owner: Module = module;
	const parts = path.split(".");
	for (const part of parts.slice(0, -1)) {
		owner = owner?.[part];
	}
	const fn = owner?.[parts.at(-1) ?? ""];
	if (typeof fn !== "function") {
		throw Object.assign(
			new Error(
				`This version of the tool can't do that (${path} is missing).`,
			),
			{ code: "missing" },
		);
	}
	return fn.bind(owner) as (...args: unknown[]) => unknown;
}

function transferables(value: unknown): Transferable[] {
	if (value instanceof Uint8Array && value.byteOffset === 0) {
		return [value.buffer as ArrayBuffer];
	}
	if (value && typeof value === "object" && "epub" in value) {
		return transferables((value as { epub: unknown }).epub);
	}
	return [];
}

self.addEventListener("message", async (event: MessageEvent) => {
	const data = event.data as Request | { cancel: number };
	if ("cancel" in data) {
		running.get(data.cancel)?.abort();
		return;
	}
	const { id, tool, fn, args, long } = data;
	const controller = new AbortController();
	running.set(id, controller);
	try {
		if (long !== undefined) {
			const options = (args[long] ?? {}) as Record<string, unknown>;
			args[long] = {
				...options,
				signal: controller.signal,
				onProgress: (done: number, total: number, message?: string) =>
					self.postMessage({ id, progress: [done, total, message] }),
				onReport: (lines: string[]) =>
					self.postMessage({ id, report: [...lines].map(String) }),
			};
		}
		let result: unknown;
		if (tool === "books") {
			const op = books[fn];
			if (!op) {
				throw new Error(`Unknown books call ${fn}`);
			}
			result = await op(...(args as [boolean]));
		} else if (fn === "about") {
			const module = await load(tool);
			let described: unknown;
			try {
				described = await module.describe?.();
			} catch {}
			result = { version: module.version, describe: described };
		} else {
			result = await resolvePath(await load(tool), fn)(...args);
		}
		try {
			self.postMessage({ id, result }, transferables(result));
		} catch {
			self.postMessage({ id, result });
		}
	} catch (error) {
		const e = error as { message?: string; code?: string; name?: string };
		self.postMessage({
			id,
			error: {
				message: String(e?.message ?? error),
				code:
					e?.code ?? (e?.name === "AbortError" ? "cancelled" : undefined),
			},
		});
	} finally {
		running.delete(id);
	}
});
