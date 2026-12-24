// What the reader keeps for reading aloud, in this browser: downloaded voices
// (the Cache API) and made or bought audio (IndexedDB). The reader's own
// settings show and delete the same.

const CACHES = /phonon|bitextual-voices/i;
const DATABASE = "bitextual-speech";
const MARKS = /^bitextual-reader:speech:(have|own):/;

/** The database's stores, or undefined when nothing was ever kept. */
async function open(): Promise<IDBDatabase | undefined> {
	return new Promise((resolve) => {
		let fresh = false;
		const request = indexedDB.open(DATABASE);
		request.onupgradeneeded = () => {
			// not there yet: not made here either, that's the reader's job
			fresh = true;
			request.transaction?.abort();
		};
		request.onsuccess = () => resolve(fresh ? undefined : request.result);
		request.onerror = () => resolve(undefined);
	});
}

function done(transaction: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = transaction.onabort = () => reject(transaction.error);
	});
}

function bytes(value: unknown): number {
	if (value instanceof Blob) {
		return value.size;
	}
	if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
		return value.byteLength;
	}
	return value && typeof value === "object" ? Object.values(value).reduce((n: number, x) => n + bytes(x), 0) : 0;
}

async function cacheNames(): Promise<string[]> {
	return ((await globalThis.caches?.keys()) ?? []).filter((name) => CACHES.test(name));
}

/** Bytes kept for reading aloud. */
export async function readAloudSize(): Promise<number> {
	let total = 0;
	for (const name of await cacheNames()) {
		const cache = await caches.open(name);
		for (const request of await cache.keys()) {
			const kept = await cache.match(request);
			total += Number(kept?.headers.get("content-length")) || (await kept?.blob())?.size || 0;
		}
	}
	const db = await open();
	for (const name of db?.objectStoreNames ?? []) {
		// one at a time: a book's audio can be large
		await new Promise<void>((resolve) => {
			const request = (db as IDBDatabase).transaction(name).objectStore(name).openCursor();
			request.onsuccess = () => {
				const cursor = request.result;
				if (cursor) {
					total += bytes(cursor.value);
					cursor.continue();
				} else {
					resolve();
				}
			};
			request.onerror = () => resolve();
		});
	}
	db?.close();
	return total;
}

export async function deleteReadAloud(): Promise<void> {
	for (const name of await cacheNames()) {
		await caches.delete(name);
	}
	const db = await open();
	if (db?.objectStoreNames.length) {
		const transaction = db.transaction([...db.objectStoreNames], "readwrite");
		for (const name of db.objectStoreNames) {
			transaction.objectStore(name).clear();
		}
		await done(transaction);
	}
	db?.close();
	for (const key of Object.keys(localStorage)) {
		if (MARKS.test(key)) {
			localStorage.removeItem(key);
		}
	}
}
