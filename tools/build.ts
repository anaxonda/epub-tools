// Builds the site into dist/: the page and its worker as small bundles, the
// vendored tool bundles copied as they are (checked against
// vendor/versions.json first), and index.html with a Content-Security-Policy
// naming exactly what the page may load and connect to.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { check } from "./update-tools.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

const problems = await check();
if (problems.length) {
	console.error(problems.join("\n"));
	throw new Error("vendor/ doesn't match vendor/versions.json");
}

const sha256 = (text: string) =>
	`'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;

/**
 * The web reader runs in a frame from a blob: address, so it lives under
 * this page's policy: its inline script and style are allowed by their
 * hashes, which the bitextual bundle publishes.
 */
async function readerHashes(): Promise<{ scripts: string[]; styles: string[] }> {
	const url = pathToFileURL(join(root, "vendor/bitextual/bitextual.js")).href;
	// biome-ignore lint/suspicious/noExplicitAny: an untyped bundle
	let module: Record<string, any>;
	try {
		module = await import(url);
	} catch (error) {
		console.warn(`couldn't load bitextual.js in Node to read the reader's hashes: ${error}`);
		return { scripts: [], styles: [] };
	}
	const csp = module.readerCsp ?? module.readerAssets;
	const value = typeof csp === "function" ? await csp() : csp;
	const asList = (v: unknown) =>
		(Array.isArray(v) ? v : v ? [v] : []).map((item: string) =>
			item.startsWith("'sha256-") ? item : sha256(item),
		);
	if (value) {
		return {
			scripts: asList(value.scripts ?? value.script ?? value.scriptHashes),
			styles: asList(value.styles ?? value.style ?? value.css ?? value.styleHashes),
		};
	}
	if (module.READER_SCRIPT) {
		return { scripts: asList(module.READER_SCRIPT), styles: asList(module.READER_CSS) };
	}
	// Until the bundle publishes them (docs/requests.md): make the reader for
	// a tiny book here and hash its inline script and style, which are the
	// same for every book.
	const tiny = new Uint8Array(await readFile(join(root, "test/fixtures/tiny.epub")));
	const html = String(await module.readerHtml(tiny, { resizeImage: false }));
	const inline = (tag: string) =>
		[...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))]
			.map((m) => m[1] ?? "")
			.filter((text) => text.trim());
	return { scripts: [...new Set(inline("script").map(sha256))], styles: [...new Set(inline("style").map(sha256))] };
}

const reader = await readerHashes();
const CSP = [
	"default-src 'none'",
	// Cloudflare Turnstile, for dala's relay (blocked links, only if allowed)
	`script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com https://anaxonda.github.io/bitextual-epub/lib/speech/ ${reader.scripts.join(" ")}`.trim(),
	`style-src 'self' ${reader.styles.join(" ")}`.trim(),
	"img-src 'self' data: blob:",
	"font-src 'self' data: blob:",
	"media-src 'self' data: blob:",
	// translation providers, Wiktionary, Google's free translation, a model on
	// this computer, and any https page (dala reads the pages you paste)
	"connect-src 'self' blob: https://openrouter.ai https://api.openai.com https://en.wiktionary.org https://translate.googleapis.com https: http://localhost:* http://127.0.0.1:*",
	// the reader's free voices: their engine comes from bitextual's site
	"worker-src 'self' blob: https://anaxonda.github.io/bitextual-epub/lib/speech/",
	"manifest-src 'self'",
	"frame-src 'self' blob: https://challenges.cloudflare.com",
	// dala gives the pages it parses here their own <base>, so relative links and
	// pictures resolve to the article's site; the policy covers those documents too
	"base-uri https: http:",
	"form-action 'none'",
	"object-src 'none'",
].join("; ");

let version = "dev";
try {
	version = execFileSync("git", ["-C", root, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
} catch {}

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
const common = {
	bundle: true,
	minify: true,
	sourcemap: true,
	format: "esm" as const,
	target: "es2022",
	platform: "browser" as const,
	logLevel: "warning" as const,
	define: { __VERSION__: JSON.stringify(version) },
};
await Promise.all([
	build({ ...common, entryPoints: [join(root, "src/main.ts")], outfile: join(dist, "main.js") }),
	build({ ...common, entryPoints: [join(root, "src/worker.ts")], outfile: join(dist, "worker.js") }),
]);
const html = await readFile(join(root, "src/index.html"), "utf8");
await writeFile(join(dist, "index.html"), html.replace("__CSP__", CSP));
await cp(join(root, "src/style.css"), join(dist, "style.css"));
/** Pages of their own, not part of the app: not kept offline. */
const extras = ["voice-test.html", "voice-test.js", "voice-test.css", "voice-test-long.mp3", "voice-test-a.mp3", "voice-test-b.mp3"];
const statics = ["favicon.svg", "theme.js", "print.html", "print.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable.png", "apple-touch-icon.png"];
for (const file of [...statics, ...extras]) {
	await cp(join(root, "src", file), join(dist, file));
}
// Android's drop-down lists, in the page's own style: the reader's
const picker = await import(pathToFileURL(join(root, "vendor/bitextual/bitextual.js")).href);
await writeFile(join(dist, "picker.js"), picker.PICKER_SCRIPT);
await writeFile(join(dist, "picker.css"), picker.PICKER_CSS);
await cp(join(root, "vendor"), join(dist, "vendor"), { recursive: true });
// The service worker: everything but the word lists (large; kept once used),
// as one version named by the files' contents.
const precache = [
	"index.html",
	"main.js",
	"worker.js",
	"style.css",
	...statics,
	"picker.js",
	"picker.css",
	"vendor/versions.json",
	"vendor/bitextual/bitextual.js",
	"vendor/bitextual/hunalign.wasm",
	"vendor/dala/dala.js",
	"vendor/dala/capture.js",
	"vendor/dala/pdf.min.mjs",
	"vendor/dala/pdf.worker.min.mjs",
];
const contents = createHash("sha256");
for (const file of precache) {
	contents.update(await readFile(join(dist, file)));
}
await writeFile(
	join(dist, "sw.js"),
	(await readFile(join(root, "src/sw.js"), "utf8"))
		.replace("__VERSION__", contents.digest("hex").slice(0, 16))
		.replace("__FILES__", JSON.stringify(["./", ...precache])),
);
// GitHub Pages: serve files as they are
await writeFile(join(dist, ".nojekyll"), "");
console.log(`built ${dist} (${version}); reader hashes: ${reader.scripts.length} script, ${reader.styles.length} style`);
