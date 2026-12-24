// API keys: kept in memory for this visit; in this browser's storage only if
// the person ticks "Remember". A key is only ever sent to its own provider,
// by the tool that calls it. "Connect OpenRouter" is OpenRouter's sign-in
// (OAuth with PKCE): this page sends a hashed secret, OpenRouter returns a
// one-time code here, and the page trades code and secret for a key.

export type KeyProvider = "openrouter" | "openai" | "elevenlabs" | "xai" | "google";
export const PROVIDER_NAMES: Record<KeyProvider, string> = {
	openrouter: "OpenRouter",
	openai: "OpenAI",
	elevenlabs: "ElevenLabs",
	xai: "xAI",
	google: "Google",
};
/** Only the reader uses these, to read aloud. */
export const VOICES_ONLY: ReadonlySet<KeyProvider> = new Set(["elevenlabs", "xai", "google"]);

const keys = new Map<KeyProvider, string>();
const listeners = new Set<() => void>();
/** The reader's own names, so a key remembered here or there is in both. */
const PREFIX = "bitextual-epub:key:";
const storageKey = (provider: KeyProvider) => `${PREFIX}${provider}`;
const oldKey = (provider: KeyProvider) => `epub-tools:key:${provider}`;

for (const provider of Object.keys(PROVIDER_NAMES) as KeyProvider[]) {
	try {
		const old = localStorage.getItem(oldKey(provider));
		if (old) {
			if (!localStorage.getItem(storageKey(provider))) {
				localStorage.setItem(storageKey(provider), old);
			}
			localStorage.removeItem(oldKey(provider));
		}
		const saved = localStorage.getItem(storageKey(provider));
		if (saved) {
			keys.set(provider, saved);
		}
	} catch {}
}

// a key added or removed in the reader, or in another tab
globalThis.addEventListener?.("storage", (event: StorageEvent) => {
	const provider = event.key?.startsWith(PREFIX) ? (event.key.slice(PREFIX.length) as KeyProvider) : undefined;
	if (!provider || !(provider in PROVIDER_NAMES)) {
		return;
	}
	if (event.newValue) {
		keys.set(provider, event.newValue);
	} else if (keys.get(provider) === event.oldValue) {
		keys.delete(provider);
	}
	for (const listener of listeners) {
		listener();
	}
});

export function getKey(provider: string): string | undefined {
	return keys.get(provider as KeyProvider);
}

export function isRemembered(provider: KeyProvider): boolean {
	try {
		const key = keys.get(provider);
		return Boolean(key) && localStorage.getItem(storageKey(provider)) === key;
	} catch {
		return false;
	}
}

export function setKey(
	provider: KeyProvider,
	key: string | undefined,
	remember: boolean,
) {
	if (key) {
		keys.set(provider, key);
	} else {
		keys.delete(provider);
	}
	try {
		if (key && remember) {
			localStorage.setItem(storageKey(provider), key);
		} else {
			localStorage.removeItem(storageKey(provider));
		}
	} catch {
		// storage blocked: the key stays in memory only
	}
	for (const listener of listeners) {
		listener();
	}
}

export function onKeysChange(listener: () => void) {
	listeners.add(listener);
}

/** "OpenRouter key ready (…a1b2), for this visit only" — never more of the key. */
export function keyStatus(provider: KeyProvider): string {
	const key = keys.get(provider);
	if (!key) {
		return "";
	}
	return `${PROVIDER_NAMES[provider]} key ready (…${key.slice(-4)}), ${isRemembered(provider) ? "remembered on this device" : "for this visit only"}`;
}

function base64url(bytes: Uint8Array): string {
	let text = "";
	for (const byte of bytes) {
		text += String.fromCharCode(byte);
	}
	return btoa(text)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

const VERIFIER = "epub-tools:verifier";
const REMEMBER = "epub-tools:remember";

/** Goes to OpenRouter's sign-in; it comes back to this page with ?code=. */
export async function connectOpenRouter(remember: boolean, limit = 5) {
	const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = base64url(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
		),
	);
	sessionStorage.setItem(VERIFIER, verifier);
	sessionStorage.setItem(REMEMBER, remember ? "1" : "");
	location.href = `https://openrouter.ai/auth?${new URLSearchParams({
		callback_url: location.origin + location.pathname,
		code_challenge: challenge,
		code_challenge_method: "S256",
		limit: String(limit),
		expiration: "30-days",
	})}`;
}

/** On return from OpenRouter: trades the code for a key. */
export async function finishOpenRouter(): Promise<
	"none" | "connected" | "failed"
> {
	const params = new URLSearchParams(location.search);
	const code = params.get("code");
	if (!code) {
		return "none";
	}
	history.replaceState(null, "", location.pathname + location.hash);
	const verifier = sessionStorage.getItem(VERIFIER);
	const remember = sessionStorage.getItem(REMEMBER) === "1";
	sessionStorage.removeItem(VERIFIER);
	sessionStorage.removeItem(REMEMBER);
	if (!verifier) {
		return "failed";
	}
	try {
		const response = await fetch("https://openrouter.ai/api/v1/auth/keys", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				code,
				code_verifier: verifier,
				code_challenge_method: "S256",
			}),
		});
		const data = (await response.json()) as { key?: string };
		if (!response.ok || !data.key) {
			return "failed";
		}
		setKey("openrouter", data.key, remember);
		return "connected";
	} catch {
		return "failed";
	}
}
