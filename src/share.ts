// "Send / Share…": the book handed to the device's own share menu (Mail, the
// Kindle app, Files, a reader app) where the browser can share files;
// otherwise downloaded, with a short how-to for Kindle, Kobo and others.
// Nothing goes through a server.

export type Prepared = { blob: Blob; name: string; title: string };

/** Amazon's limit for a document sent by email. */
const EMAIL_LIMIT = 50 * 1024 * 1024;

export function saveFile(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.rel = "noopener";
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The share sheet for one file; a plain download where it can't take the file. */
export async function shareSheet(blob: Blob, name: string): Promise<"done" | "retry"> {
	const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
	let can = false;
	try {
		can = navigator.canShare?.({ files: [file] }) === true;
	} catch {}
	if (can) {
		try {
			await navigator.share({ files: [file] });
			return "done";
		} catch (error) {
			const why = (error as Error | undefined)?.name;
			if (why === "AbortError") return "done";
			if (why === "NotAllowedError") return "retry";
		}
	}
	saveFile(blob, name);
	return "done";
}

/** Shares the file, or downloads it and shows the how-to. */
export async function shareFile(
	prepared: Prepared,
): Promise<"shared" | "cancelled" | "downloaded" | "retry"> {
	const file = new File([prepared.blob], prepared.name, {
		type: prepared.blob.type || "application/epub+zip",
	});
	const big = file.size > EMAIL_LIMIT;
	let canShare = false;
	try {
		canShare = navigator.canShare?.({ files: [file] }) === true;
	} catch {}
	if (canShare) {
		try {
			await navigator.share({ files: [file], title: prepared.title });
			if (big) {
				sendHelp({ big });
			}
			return "shared";
		} catch (error) {
			const name = (error as Error | undefined)?.name;
			if (name === "AbortError") {
				return "cancelled";
			}
			if (name === "NotAllowedError") {
				// the browser wants a fresh tap: making the file took too long
				return "retry";
			}
		}
	}
	saveFile(prepared.blob, prepared.name);
	sendHelp({ downloaded: prepared.name, big });
	return "downloaded";
}

export function sendHelp(options: { downloaded?: string; big?: boolean } = {}) {
	const dialog = document.getElementById("send-help") as HTMLDialogElement;
	(document.getElementById("send-downloaded") as HTMLElement).hidden =
		!options.downloaded;
	(document.getElementById("send-file") as HTMLElement).textContent =
		options.downloaded ?? "";
	(document.getElementById("send-big") as HTMLElement).hidden = !options.big;
	if (!dialog.open) {
		dialog.showModal();
	}
	dialog.scrollTop = 0;
}

/** A share button: prepares the file, shares it; asks for one more tap if needed. */
export function shareButton(
	label: string,
	make: () => Promise<Prepared>,
	onError: (error: unknown) => void,
): HTMLButtonElement {
	const button = document.createElement("button");
	button.type = "button";
	button.className = "secondary";
	button.textContent = label;
	let ready: Prepared | undefined;
	button.addEventListener("click", async () => {
		let prepared = ready;
		ready = undefined;
		button.textContent = label;
		if (!prepared) {
			button.disabled = true;
			button.textContent = "Preparing…";
			try {
				prepared = await make();
			} catch (error) {
				onError(error);
				return;
			} finally {
				button.disabled = false;
				button.textContent = label;
			}
		}
		if ((await shareFile(prepared)) === "retry") {
			ready = prepared;
			button.textContent = "Ready: tap to share";
		}
	});
	return button;
}
