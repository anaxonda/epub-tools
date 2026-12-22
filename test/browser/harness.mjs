// Shared setup for the browser tests: the built site served locally, one
// browser (BROWSER=chromium|firefox|webkit), a page at a given size, and a
// record of page errors and Content-Security-Policy violations.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../../tools/serve.ts";

const require = createRequire(import.meta.url);
const { chromium, firefox, webkit } = require(process.env.PLAYWRIGHT_CORE ?? "playwright-core");

export const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const browserName = process.env.BROWSER ?? "chromium";
export const SIZES = {
	phone: { width: 390, height: 844, touch: true },
	desktop: { width: 1280, height: 860, touch: false },
};
export const sizes = (process.env.SIZES ?? "phone,desktop").split(",");

export async function startServer() {
	const base = Number(process.env.PORT ?? 8810);
	for (let port = base; port < base + 40; port++) {
		if (port === 8766) continue;
		try {
			const server = await new Promise((ok, fail) => {
				serve(join(root, "dist"), port).then(ok, fail);
				setTimeout(() => fail(new Error("timeout")), 3000);
			});
			return { server, url: `http://127.0.0.1:${port}/` };
		} catch {}
	}
	throw new Error("no free port");
}

export async function launch() {
	const type = { chromium, firefox, webkit }[browserName];
	const options = { headless: true };
	if (browserName === "chromium" && process.env.CHROMIUM_PATH !== "") {
		options.executablePath = process.env.CHROMIUM_PATH ?? "/usr/bin/chromium";
	}
	return type.launch(options);
}

/** A fresh context and page; `problems` collects errors and CSP reports. */
export async function open(browser, url, size, options = {}) {
	const { beforeGoto, init, initArg, ...extra } = options;
	const s = SIZES[size];
	const context = await browser.newContext({
		viewport: { width: s.width, height: s.height },
		hasTouch: s.touch,
		isMobile: s.touch && browserName !== "firefox",
		acceptDownloads: true,
		// its requests would pass by the tests' stand-ins for other sites (app.test.mjs allows it)
		serviceWorkers: "block",
		colorScheme: "dark",
		...extra,
	});
	const page = await context.newPage();
	const problems = [];
	page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
	page.on("console", (msg) => {
		const text = msg.text();
		// real problems: policy violations and script errors (the tools' own
		// chatter, such as the aligner's progress on stderr, is not)
		if (/Content.Security.Policy|CSP violation|Refused to|Uncaught|TypeError|ReferenceError|SyntaxError/i.test(text)) {
			problems.push(`console ${msg.type()}: ${text}`);
		}
	});
	await page.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (e) => {
			console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber} ${e.sample ?? ""}`);
		});
	});
	if (init) {
		await page.addInitScript(init, initArg);
	}
	await beforeGoto?.(context);
	await page.goto(url);
	return { context, page, problems };
}

export const out = join(root, "test-out");

/** Choose the language to translate into, as a reader would. */
/** Until nothing is being fetched and the page has stopped moving (a result can add a line above what's clicked next). */
export async function settled(page) {
	await page.waitForFunction(() => !/fetching the article/.test(document.querySelector("#queue")?.textContent ?? ""), null, { timeout: 30_000 });
	await page.evaluate(async () => {
		const height = () => document.documentElement.scrollHeight;
		const start = performance.now();
		for (let last = height(), since = start; performance.now() - since < 250 && performance.now() - start < 5000; ) {
			await new Promise((ok) => setTimeout(ok, 50));
			if (height() !== last) [last, since] = [height(), performance.now()];
		}
	});
}

export async function chooseLanguage(page, name) {
	await settled(page);
	await page.click("#target");
	await page.fill("#language-search", name);
	await page.press("#language-search", "Enter");
	await page.locator("#languages").waitFor({ state: "hidden" });
}
