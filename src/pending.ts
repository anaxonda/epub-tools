// What was on the page while the person signs in to OpenRouter: the chosen
// files, links and choices, put aside in this browser for the round trip and
// taken back (and deleted) as soon as the page returns.

const DB = "epub-tools-pending";
const STORE = "pending";

function open(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB, 1);
		request.onupgradeneeded = () => request.result.createObjectStore(STORE);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
}

export async function putPending(value: unknown) {
	const db = await open();
	await new Promise<void>((resolve, reject) => {
		const tx = db.transaction(STORE, "readwrite");
		tx.objectStore(STORE).put(value, "state");
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
	});
	db.close();
}

export async function takePending<T>(): Promise<T | undefined> {
	try {
		const db = await open();
		const value = await new Promise<T | undefined>((resolve, reject) => {
			const tx = db.transaction(STORE, "readwrite");
			const store = tx.objectStore(STORE);
			const request = store.get("state");
			request.onsuccess = () => resolve(request.result as T | undefined);
			store.delete("state");
			tx.onerror = () => reject(tx.error);
		});
		db.close();
		return value;
	} catch {
		return undefined;
	}
}
