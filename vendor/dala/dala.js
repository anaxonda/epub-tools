// A stand-in for dala.js that follows docs/contract.md (see the bitextual stub).
export const version = "stub";
const err = (message, code) => Object.assign(new Error(message), { code });
export function describe() {
	return { name: "dala (stub)", version, functions: ["bookmarklet", "receive", "extensionPresent", "capture", "makeEpub", "printHtml"] };
}
export function bookmarklet(siteUrl) {
	return `javascript:(()=>{window.open(${JSON.stringify(siteUrl)}+"#capture")})()`;
}
export function receive(onPage) {
	const listener = (e) => e.data?.dalaCapture && onPage(e.data.dalaCapture);
	globalThis.addEventListener?.("message", listener);
	return () => globalThis.removeEventListener?.("message", listener);
}
export function extensionPresent() {
	return false;
}
export async function capture(url) {
	const u = new URL(url);
	if (u.hostname.includes("blocked")) throw err("This site blocks web pages from reading it. Use the bookmarklet on it, or the extension.", "cors");
	if (u.hostname.includes("broken")) throw new Error("That page couldn't be found.");
	return { url, title: `Article on ${u.hostname}`, site: u.hostname, comments: u.hostname.includes("ycombinator") ? 42 : 0 };
}
export async function makeEpub(captures, o = {}) {
	const book = { title: o.title ?? captures[0]?.title ?? "Articles", language: "en", kind: "plain", chapters: captures.map((c) => ({ title: c.title, paragraphs: 12 })) };
	return { epub: new TextEncoder().encode(JSON.stringify(book)), omitted: captures.filter((c) => c.site?.includes("ycombinator")).map((c) => ({ url: c.url, what: "The linked article", why: "The site blocks web pages from reading it." })) };
}
export async function printHtml(epub, pageSize) {
	return `<!doctype html><title>print</title><p>${pageSize}</p>`;
}
