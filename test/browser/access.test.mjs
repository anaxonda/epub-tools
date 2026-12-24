import { textOf, unzip } from "./zip.mjs";
import { readFile } from "node:fs/promises";
// Sites that block other websites: the status line under the links (the
// extension found, the bookmarklet remembered, or how to set one up), the
// advice on a blocked link, and "Check it works". Same rules as flows: no
// live network, no page errors, no CSP violations.

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chooseLanguage, settled, browserName, launch, open, out, sizes, startServer } from "./harness.mjs";
import { ITEM, item } from "./hn.mjs";

const TINY = new URL("../fixtures/tiny.epub", import.meta.url).pathname;
const SHOTS = process.env.SHOTS !== "0";
const BLOCKED = "https://blocked.example.com/2026/a-long-essay";
const CHECK = "https://anaxonda.github.io/dala/lib/bookmarklet-test.html";
const HN = `https://news.ycombinator.com/item?id=${ITEM}`;
const UA = {
	iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
	chrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
};
const PAGE = (title) => `<!DOCTYPE html><html><head><title>${title}</title></head><body><article><h1>${title}</h1><p>${"Some words of the article. ".repeat(40)}</p></article></body></html>`;

let server;
let url;
let browser;
before(async () => {
	({ server, url } = await startServer());
	browser = await launch();
});
after(async () => {
	await browser?.close();
	server?.close();
});

/**
 * No live network: the HN API answers from the recording; the article pages
 * answer only when visited as a page (a fetch from the site is refused, as a
 * site that blocks other websites does); everything else is refused.
 */
async function offline(context, calls, problems) {
	await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
		const request = route.request();
		const target = request.url();
		calls.push(`${request.method()} ${target}`);
		if (target === `https://hn.algolia.com/api/v1/items/${ITEM}`) {
			return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(item) });
		}
		if (target.startsWith("https://anaxonda.github.io/dala/lib/capture.js")) {
			return route.fulfill({ status: 200, contentType: "text/javascript", headers: { "access-control-allow-origin": "*" }, body: await readFile(new URL("../../vendor/dala/capture.js", import.meta.url), "utf8") });
		}
		if (request.isNavigationRequest() && target.startsWith(CHECK)) {
			return route.fulfill({ status: 200, contentType: "text/html", body: PAGE("Bookmarklet test page") });
		}
		if (request.isNavigationRequest() && /^https:\/\/(blocked\.example\.com|example\.com)\//.test(target)) {
			return route.fulfill({ status: 200, contentType: "text/html", body: PAGE(target.includes("example.com/") && !target.includes("blocked") ? "Example Domain" : "A blocked essay") });
		}
		return route.abort("failed");
	});
	// every epub-tools tab (the bookmarklet opens new ones) is watched
	const seen = new WeakSet();
	context.on("page", (page) => {
		if (seen.has(page)) return;
		seen.add(page);
		page.on("pageerror", (error) => {
			if (page.url().startsWith(url)) problems.push(`pageerror: ${error.message}`);
		});
		page.on("console", (msg) => {
			if (page.url().startsWith(url) && /Content.Security.Policy|CSP violation|Refused to|Uncaught|TypeError|ReferenceError|SyntaxError/i.test(msg.text())) {
				problems.push(`console ${msg.type()}: ${msg.text()}`);
			}
		});
	});
	await context.addInitScript(() => {
		document.addEventListener("securitypolicyviolation", (e) => {
			console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`);
		});
	});
}

async function fresh(size, options = {}) {
	const calls = [];
	const extraProblems = [];
	const opened = await open(browser, url, size, { ...options, beforeGoto: async (context) => {
		await offline(context, calls, extraProblems);
		// most tests are about what happens without the relay; relayDefault leaves the site's own default
		if (!options.relayDefault) await context.addInitScript(() => { if (!localStorage.getItem("epub-tools:relay")) localStorage.setItem("epub-tools:relay", "ask"); });
	} });
	const problems = opened.problems;
	return { ...opened, calls, problems, all: () => [...problems, ...extraProblems] };
}

async function shot(page, name) {
	if (SHOTS) {
		await page.screenshot({ path: join(out, `${browserName}-${name}.png`), caret: "initial" });
	}
}

function clean(all, calls) {
	// WebKit's screenshots add an inline style of Playwright's own
	const problems = all().filter((p) => !/style-src-elem inline|Refused to apply a stylesheet because its hash/.test(p));
	assert.deepEqual(problems, [], "page errors or CSP violations");
	assert.equal(calls.filter((c) => /translate\.googleapis\.com/.test(c)).length, 0, "Google was called");
}

async function paste(page, links) {
	await page.fill("#links", links.join("\n"));
	await page.press("#links", "Enter");
	await page.waitForFunction(() => document.querySelectorAll("#queue li.busy").length === 0 && document.querySelectorAll("#queue li").length > 0, null, { timeout: 30_000 });
	await settled(page);
}

/** What dala's bookmarklet does on `opener`: opens epub-tools and hands it the page. */
async function bookmarklet(context, opener) {
	// the real bookmarklet, exactly as Settings generates it, run on the opener as a tap would
	const shell = context.pages().find((p) => p.url().startsWith(url)) ?? (await context.newPage());
	if (!shell.url().startsWith(url)) await shell.goto(url);
	const code = await shell.evaluate(async () => {
		const dala = await import(new URL("vendor/dala/dala.js", location.href).href);
		return String(await dala.bookmarklet(location.origin + location.pathname));
	});
	const source = decodeURIComponent(code.replace(/^javascript:/, ""));
	const [popup] = await Promise.all([context.waitForEvent("page"), opener.evaluate((js) => (0, eval)(js), source)]);
	await popup.waitForLoadState();
	return popup;
}

/** The epub-tools tab the page landed in: the new one, or the open list it was handed to. */
async function landed(context, selector = "#queue li.ok", timeout = 20_000) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		for (const p of context.pages()) {
			if (!p.isClosed() && p.url().startsWith(url) && (await p.locator(selector).count().catch(() => 0))) return p;
		}
		await new Promise((r) => setTimeout(r, 200));
	}
	throw new Error(`no epub-tools tab shows ${selector}`);
}

const accessText = (page) => page.locator("#access").textContent();

for (const size of sizes) {
	describe(`${browserName} ${size} · blocked sites`, () => {
		test("the extension, found by its page mark or by answering the ping → ✓ connected", async () => {
			const ways = {
				mark: () => {
					document.addEventListener("DOMContentLoaded", () => {
						document.documentElement.dataset.dalaExtension = "2.1.0";
					});
				},
				ping: () => {
					addEventListener("message", (event) => {
						if (event.source === window && event.data?.type === "dala:ping") {
							window.postMessage({ type: "dala:pong", version: "2.1.0", capabilities: ["capture"] }, location.origin);
						}
					});
				},
			};
			for (const [name, init] of Object.entries(ways)) {
				const { context, page, all, calls } = await fresh(size, { init });
				try {
					await paste(page, [HN, BLOCKED]);
					await page.waitForFunction(() => /Extension connected/.test(document.querySelector("#access")?.textContent ?? ""));
					assert.match(await accessText(page), /✓.*Extension connected — any site works, including ones you're logged into\./);
					assert.equal(await page.locator("#access-setup").isHidden(), true);
					const blocked = page.locator("#queue li.warn");
					assert.match(await blocked.textContent(), /This site needs the bookmarklet or extension\. Fetch it through the relay · or Open it and use the extension\./);
					await page.click("#open-settings");
					assert.match(await page.locator("#extension-status").textContent(), /Connected in this browser \(version 2\.1\.0\)/);
					if (name === "mark") await shot(page, `${size}-x-extension-settings`);
					await page.keyboard.press("Escape");
					clean(all, calls);
				} finally {
					await context.close();
				}
			}
		});

		test("neither: ⚠ how to set one up, for this device; a blocked link says open it and tap the bookmarklet", async () => {
			for (const device of ["chrome", "iphone"]) {
				const { context, page, all, calls } = await fresh(size, { userAgent: UA[device] });
				try {
					await page.waitForTimeout(1500); // the extension check has had its chance
					await paste(page, [HN, BLOCKED]);
					await page.waitForSelector("#queue li.ok");
					const line = await accessText(page);
					assert.match(line, /⚠\s*Most news sites and blogs block other websites from reading them\./);
					if (device === "chrome") {
						assert.match(line, /set up the extension or the bookmarklet \(30 seconds\)/);
					} else {
						assert.match(line, /set up the bookmarklet \(30 seconds\)/);
						assert.doesNotMatch(line, /extension/);
					}
					assert.equal(await page.locator("#access").getAttribute("class"), "access warn");
					const blocked = page.locator("#queue li.warn");
					assert.match(await blocked.textContent(), /This site needs the bookmarklet or extension\. Fetch it through the relay · or Open it and tap the bookmarklet\./);
					const link = blocked.locator("a", { hasText: "Open it" });
					assert.equal(await link.getAttribute("href"), BLOCKED);
					assert.equal(await link.getAttribute("target"), "_blank");
					await shot(page, `${size}-x-${device}-neither`);
					// "Set up" opens Settings at the way for this device
					await page.click("#access-setup");
					await page.waitForSelector("#settings[open]");
					const want = device === "chrome" ? "extension" : "bookmarklet";
					assert.equal(await page.locator("#ways > .way").first().getAttribute("id"), `way-${want}`);
					assert.match(await page.locator(`#way-${want} .tag`).textContent(), /Best for this browser/);
					await page.waitForTimeout(400);
					assert.equal(await page.locator(`#way-${want}`).isVisible(), true);
					if (device === "iphone") {
						assert.equal(await page.locator("#howto-ios").getAttribute("open"), "");
					}
					await shot(page, `${size}-x-${device}-setup`);
					clean(all, calls);
				} finally {
					await context.close();
				}
			}
		});

		test("the bookmarklet: a page it brings is added, and it's remembered as used (only with saving on)", async () => {
			for (const save of [true, false]) {
				const { context, page, all, calls } = await fresh(size, {
					init: (on) => {
						if (!on && !sessionStorage.getItem("set")) {
							localStorage.setItem("epub-tools:save", "off");
							sessionStorage.setItem("set", "1");
						}
					},
					initArg: save,
				});
				try {
					const article = await context.newPage();
					await article.goto(BLOCKED);
					await bookmarklet(context, article);
					const tab = await landed(context);
					assert.match(await tab.locator("#queue li.ok").textContent(), /A blocked essay/);
					await tab.waitForFunction(() => /Bookmarklet set up/.test(document.querySelector("#access")?.textContent ?? ""));
					assert.match(await accessText(tab), /✓.*Bookmarklet set up \(used just now\) — open an article and tap it to add it here\./);
					if (save) await shot(tab, `${size}-x-bookmarklet-used`);
					const stored = await tab.evaluate(() => localStorage.getItem("epub-tools:bookmarklet"));
					// the first tab heard about it too
					await paste(page, [HN]);
					await page.waitForFunction(() => /Bookmarklet set up/.test(document.querySelector("#access")?.textContent ?? ""));
					// a tab opened later knows only if it was saved
					const later = await context.newPage();
					await later.goto(url);
					await paste(later, [HN]);
					await later.waitForTimeout(300);
					if (save) {
						assert.ok(stored && typeof JSON.parse(stored).at === "number", "saved in this browser");
						assert.match(await accessText(later), /Bookmarklet set up \(used just now\)/);
					} else {
						assert.equal(stored, null, "nothing saved with saving off");
						assert.match(await accessText(later), /⚠/);
					}
					clean(all, calls);
				} finally {
					await context.close();
				}
			}
		});

		test("Blocked links: the relay is offered per link, can be set to always or never, and the choice is kept", async () => {
			const { context, page, all, calls } = await fresh(size);
			try {
				await paste(page, [BLOCKED]);
				await page.waitForSelector("#queue li.warn");
				const offer = page.locator("#queue li.warn button", { hasText: "Fetch it through the relay" });
				assert.equal(await offer.count(), 1, "offered for the blocked link");
				await page.click("#open-settings");
				const select = page.locator("#relay-use");
				await select.selectOption("never");
				await page.keyboard.press("Escape");
				assert.equal(await offer.count(), 0, "not offered with Never");
				await page.reload();
				await page.click("#open-settings");
				assert.equal(await page.locator("#relay-use").inputValue(), "never", "kept after reload");
				assert.ok(!calls.some((c) => c.includes("dala-page-relay")), "nothing sent to the relay without asking");
				clean(all, calls);
			} finally {
				await context.close();
			}
		});

		test("the relay is on by default: a notice once, and Open it when the relay fails too", async () => {
			const { context, page, all, calls } = await fresh(size, { relayDefault: true });
			const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization", "access-control-expose-headers": "X-Relay-Final, X-Relay-Source, X-Relay-Error" };
			let refuse = false;
			await context.route("https://challenges.cloudflare.com/**", (route) =>
				route.fulfill({ contentType: "text/javascript", body: "window.turnstile={render:(n,o)=>{setTimeout(()=>o.callback('proof'));return 'x'},remove(){}}" }));
			await context.route("https://dala-page-relay.edibilia.workers.dev/**", (route) =>
				new URL(route.request().url()).pathname === "/session"
					? route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ token: "t", expires: Date.now() + 600_000 }) })
					: route.fulfill(refuse
						? { status: 502, headers: { ...cors, "X-Relay-Error": "no snapshot" }, body: "" }
						: { headers: cors, contentType: "text/html", body: PAGE("A blocked essay") }));
			try {
				await paste(page, [BLOCKED]);
				await page.locator("#queue li.ok", { hasText: "via relay" }).waitFor({ timeout: 30_000 });
				const note = page.locator("#relay-note");
				assert.equal(await note.isVisible(), true, "says so the first time");
				assert.equal(await page.locator("#access").isVisible(), false, "no bookmarklet advice when links just work");
				await shot(page, `${size}-x-relay-default`);
				await page.click("#relay-note-change");
				assert.equal(await page.locator("#relay-use").inputValue(), "always");
				await page.keyboard.press("Escape");
				assert.equal(await note.isVisible(), false);

				refuse = true;
				await page.reload();
				await paste(page, [`${BLOCKED}?again`]);
				const blocked = page.locator("#queue li.warn");
				await blocked.waitFor({ timeout: 30_000 });
				assert.match(await accessText(page), /To add a page that couldn.t be fetched, or one you.re logged into, set up/);
				assert.doesNotMatch(await accessText(page), /⚠/);
				assert.match(await blocked.textContent(), /The relay couldn't get it: .*Try the relay again · or Open it and tap the bookmarklet\./);
				assert.equal(await note.isVisible(), false, "only once");
				await shot(page, `${size}-x-relay-failed`);
				clean(() => all().filter((p) => !/502/.test(p)), calls);
			} finally {
				await context.close();
			}
		});

		test("a discussion: its comments are translated, or left as they are", async () => {
			const { context, page, all } = await fresh(size);
			let sent = "";
			await context.route("https://translate.googleapis.com/**", (route) => {
				const q = new URLSearchParams(route.request().postData() ?? "").get("q") ?? "";
				sent += q;
				return route.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: JSON.stringify([[[q]]]) });
			});
			try {
				await paste(page, [`https://news.ycombinator.com/item?id=${ITEM}`]);
				assert.equal(await page.locator("#translate-comments-row").isVisible(), false);
				await page.check('input[value="book-translate"]', { force: true });
				await chooseLanguage(page, "French");
				assert.equal(await page.locator("#translate-comments").isChecked(), true);
				await page.click("#options > summary");
				// both at once: the page may still be settling
				const [from, to] = await page.evaluate(() => ["opt-from", "opt-to"].map((id) => document.getElementById(id).getBoundingClientRect().toJSON()));
				assert.ok(Math.abs(from.y - to.y) < 1 && Math.abs(from.width - to.width) < 1 && Math.abs(from.height - to.height) < 1, "the dates line up");
				await page.locator("#machine").evaluate((e) => e.scrollIntoView());
				await shot(page, `${size}-z-translate-options`);
				await page.uncheck("#translate-comments");
				await page.click("#make");
				await page.locator("#result", { hasText: "Saved to My books" }).waitFor({ timeout: 60_000 });
				const without = sent.length;
				// its article is missing: it stays on the list, to be completed
				assert.equal(await page.locator("#queue li").count(), 1);
				assert.equal(await page.locator("#make").textContent(), "Make it again");
				await page.check("#translate-comments");
				await page.click("#make");
				await page.waitForFunction(() => document.querySelector("#progress").hidden && document.querySelector("#result-books").children.length > 0, null, { timeout: 90_000 });
				assert.doesNotMatch(sent.slice(0, without), /Small tools that do one thing well/);
				const comments = sent.slice(without);
				assert.match(comments, /Small tools that do one thing well[\s\S]*And easier to replace[\s\S]*The pipe format/);
				assert.doesNotMatch(comments, /[↑→⏮⏭]/, "names' arrows aren't sent");
				assert.deepEqual(all().filter((x) => /pageerror|CSP/.test(x)), []);
			} finally {
				await context.close();
			}
		});

		test("the language list: search by either name, recent ones first, keyboard and remembered", async () => {
			const { context, page, all, calls } = await fresh(size);
			try {
				await context.route("https://english.example.org/**", (route) =>
					route.fulfill({ headers: { "access-control-allow-origin": "*" }, contentType: "text/html", body: PAGE("An essay") }));
				await paste(page, ["https://english.example.org/essay"]);
				await page.check('input[value="book-translate"]', { force: true });
				assert.equal(await page.locator("#target-name").textContent(), "English");
				await page.click("#target");
				await shot(page, `${size}-y-languages`);
				const names = () => page.locator(".language > span:first-child").allTextContents();
				assert.ok((await names()).length > 90);
				await page.fill("#language-search", "francais");
				assert.deepEqual(await names(), ["French"]);
				await page.fill("#language-search", "chin");
				assert.deepEqual(await names(), ["Chinese (Simplified)", "Chinese (Traditional)"]);
				await page.fill("#language-search", "zzz");
				assert.equal(await page.locator("#language-none").isVisible(), true);
				await page.fill("#language-search", "span");
				await page.keyboard.press("ArrowDown");
				await page.keyboard.press("Enter");
				assert.equal(await page.locator("#target-name").textContent(), "Spanish");
				await page.click("#target");
				assert.deepEqual((await names()).slice(0, 2), ["Spanish", "English"], "recent first");
				await page.keyboard.press("Escape");
				await page.reload();
				assert.equal(await page.locator("#target-name").textContent(), "Spanish");
				assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
				clean(all, calls);
			} finally {
				await context.close();
			}
		});

		test("translating into the page's own language: asked first; a second press goes ahead, and a lost connection is retried", async () => {
			const { context, page, all, calls } = await fresh(size);
			const cors = { "access-control-allow-origin": "*" };
			await context.route("https://english.example.org/**", (route) =>
				route.fulfill({ headers: cors, contentType: "text/html", body: PAGE("An essay").replace("<html>", '<html lang="en">') }));
			await page.addInitScript(() => { window.print = () => {}; });
			await page.reload();
			let asked = 0;
			await context.route("https://translate.googleapis.com/**", (route) => {
				if (asked++ === 0) return route.abort("connectionreset");
				const q = new URLSearchParams(route.request().postData() ?? "").get("q") ?? "";
				return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify([[[q.toUpperCase()]]]) });
			});
			try {
				await paste(page, ["https://english.example.org/essay"]);
				await page.check('input[value="book-translate"]', { force: true });
				await chooseLanguage(page, "English");
				await page.click("#make");
				await page.locator("#make-error", { hasText: "already in English" }).waitFor({ timeout: 30_000 });
				assert.equal(asked, 0, "nothing sent to Google yet");
				await page.click("#make");
				await page.locator("#result", { hasText: "Saved to My books" }).waitFor({ timeout: 60_000 });
				assert.ok(asked >= 2, "tried again after the lost connection");
				// the PDF's pages set the translation apart from the original
				await page.locator("#result details.menu > summary").first().click();
				await page.locator("#result .menu-list button", { hasText: "PDF, translation underneath" }).click();
				const printed = page.frameLocator("iframe.print-frame").locator(".bitextual-inline-translation").first();
				await printed.waitFor({ state: "attached", timeout: 60_000 });
				assert.deepEqual(await printed.evaluate((e) => [getComputedStyle(e).fontStyle, getComputedStyle(e).borderLeftWidth]), ["italic", "2px"]);
				await page.locator("#result details.menu > summary").first().click();
				await page.locator("#result .menu-list button", { hasText: "PDF, side by side" }).click();
				const pair = page.frameLocator("iframe.print-frame").locator("table.pair", { hasText: "Some words" }).first();
				await pair.waitFor({ state: "attached", timeout: 60_000 });
				const [left, right] = await pair.locator("td").allTextContents();
				assert.equal(right.trim(), left.trim().toUpperCase(), "each paragraph beside its translation");
				assert.deepEqual(all().filter((p) => !/ERR_CONNECTION_RESET|NetworkError|net::|Cross-Origin/i.test(p)), []);
			} finally {
				await context.close();
			}
		});

		test("machine translation in place of the original", async () => {
			const { context, page, all } = await fresh(size);
			const cors = { "access-control-allow-origin": "*" };
			await context.route("https://english.example.org/**", (route) => route.fulfill({ headers: cors, contentType: "text/html", body: PAGE("An essay") }));
			await context.route("https://translate.googleapis.com/**", (route) => {
				const q = new URLSearchParams(route.request().postData() ?? "").get("q") ?? "";
				return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify([[[q.toUpperCase()]]]) });
			});
			try {
				const made = async () => {
					const [file] = await Promise.all([
						page.waitForEvent("download"),
						(async () => {
							await page.locator("#result details.menu > summary").first().click();
							await page.locator('#result .menu-list [data-format="plain"]').click();
						})(),
					]);
					return textOf(unzip(await readFile(await file.path())));
				};
				await paste(page, ["https://english.example.org/essay"]);
				await page.check('input[value="book-translate"]', { force: true });
				await chooseLanguage(page, "French");
				await page.click("#options > summary");
				assert.equal(await page.locator("#opt-display").isVisible(), true);
				await page.check('input[name="keep"][value="translation"]', { force: true });
				assert.equal(await page.locator("#opt-display").isVisible(), false, "nothing to show the translation next to");
				await shot(page, `${size}-z-translation-only`);
				await page.click("#make");
				await page.locator("#result", { hasText: "Saved to My books" }).waitFor({ timeout: 60_000 });
				assert.doesNotMatch(await page.locator("#result-books").innerText(), /English \+ French/);
				const text = await made();
				assert.match(text, /SOME WORDS/);
				assert.doesNotMatch(text, /Some words/, "the original is replaced");
				// it's an ordinary book in the other language: one EPUB, one PDF, no bilingual styles
				await page.locator("#result details.menu > summary").first().click();
				const offered = await page.locator("#result .menu-list [data-format]").evaluateAll((l) => l.map((b) => b.dataset.format));
				assert.ok(offered.includes("plain") && offered.includes("pdf") && !offered.includes("inline"), offered.join());
				assert.ok(offered.includes("original"), "the original can still be downloaded");
				assert.deepEqual(all().filter((x) => /pageerror|CSP/.test(x)), []);
			} finally {
				await context.close();
			}
		});

		test("your own relay: checked, kept, used instead of the shared one, and reset", async () => {
			const { context, page, all, calls } = await fresh(size);
			const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization", "access-control-expose-headers": "X-Relay-Final, X-Relay-Source, X-Relay-Error" };
			await context.route("https://challenges.cloudflare.com/**", (route) =>
				route.fulfill({ contentType: "text/javascript", body: "window.turnstile={render:(n,o)=>{window.siteKey=o.sitekey;setTimeout(()=>o.callback('proof'));return 'x'},remove(){}}" }));
			let mine = 0;
			await context.route("https://my-relay.example.workers.dev/**", (route) => {
				mine++;
				return route.fulfill(new URL(route.request().url()).pathname === "/session"
					? { headers: cors, contentType: "application/json", body: JSON.stringify({ token: "t", expires: Date.now() + 600_000 }) }
					: { headers: cors, contentType: "text/html", body: PAGE("A blocked essay") });
			});
			try {
				await page.click("#open-settings");
				await page.click("#own-relay summary");
				await page.fill("#relay-url", "http://my-relay.example.workers.dev");
				await page.fill("#relay-key", "0x4AAAAAAAmyownwidgetkey01");
				await page.click("#relay-save");
				await page.locator("#relay-status", { hasText: "HTTPS" }).waitFor();
				await page.fill("#relay-url", "https://my-relay.example.workers.dev/");
				await page.click("#relay-save");
				await page.locator("#relay-status", { hasText: "Your own relay is used." }).waitFor();
				await shot(page, `${size}-x-own-relay`);
				await page.selectOption("#relay-use", "always");
				await page.reload();
				await paste(page, [BLOCKED]);
				await page.locator("#queue li.ok", { hasText: "via relay" }).waitFor({ timeout: 30_000 });
				assert.ok(mine >= 2);
				assert.equal(await page.evaluate(() => window.siteKey), "0x4AAAAAAAmyownwidgetkey01");
				assert.ok(!calls.some((c) => c.includes("dala-page-relay")), "the shared relay isn't used");
				await page.click("#open-settings");
				await page.click("#own-relay summary");
				await page.click("#relay-reset");
				assert.equal(await page.locator("#relay-url").inputValue(), "");
				assert.equal(await page.evaluate(() => localStorage.getItem("epub-tools:own-relay")), null);
				clean(all, calls);
			} finally {
				await context.close();
			}
		});

		test("a blocked link: the extension first, then the relay; a page behind a login only offers to open it", async () => {
			const init = (html) => {
				addEventListener("message", (event) => {
					const data = event.data;
					if (event.source !== window) return;
					if (data?.type === "dala:ping") window.postMessage({ type: "dala:pong", version: "9.0.0", capabilities: ["capture", "capture-url"] }, location.origin);
					if (data?.type === "dala:capture-url") {
						const reply = data.url.includes("login") ? { error: "login" } : data.url.includes("refused") ? { error: "blocked" } : { capture: { url: data.url, html } };
						window.postMessage({ type: "dala:captured-url", id: data.id, ...reply }, location.origin);
					}
				});
			};
			const { context, page, all, calls } = await fresh(size, { relayDefault: true, init, initArg: PAGE("A members' essay") });
			const relayed = [];
			const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization", "access-control-expose-headers": "X-Relay-Final, X-Relay-Source, X-Relay-Error" };
			await context.route("https://challenges.cloudflare.com/**", (route) =>
				route.fulfill({ contentType: "text/javascript", body: "window.turnstile={render:(n,o)=>{setTimeout(()=>o.callback('proof'));return 'x'},remove(){}}" }));
			await context.route("https://dala-page-relay.edibilia.workers.dev/**", (route) => {
				const at = new URL(route.request().url());
				if (at.pathname === "/session") return route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify({ token: "t", expires: Date.now() + 600_000 }) });
				relayed.push(at.searchParams.get("url"));
				return route.fulfill({ headers: cors, contentType: "text/html", body: PAGE("A relayed essay") });
			});
			try {
				await paste(page, [BLOCKED]);
				await page.locator("#queue li.ok", { hasText: "A members' essay" }).waitFor();
				assert.match(await page.locator("#queue li").textContent(), /via the extension/);
				assert.equal(await page.locator("#relay-note").isVisible(), false);
				assert.deepEqual(relayed, [], "no relay when the extension can read it");

				await paste(page, [`${BLOCKED}?login`, `${BLOCKED}?refused`]);
				await page.locator("#queue li.ok", { hasText: "A relayed essay" }).waitFor({ timeout: 30_000 });
				await page.locator("#queue li.warn", { hasText: "Open it and use the extension" }).waitFor();
				assert.deepEqual(relayed, [`${BLOCKED}?refused`], "a page behind a login isn't sent to the relay");
				await shot(page, `${size}-x-extension-first`);

				await page.locator("#queue li.warn .x").click();
				await page.click("#make");
				await page.waitForSelector("#result:not([hidden])", { timeout: 60_000 });
				clean(all, calls);
			} finally {
				await context.close();
			}
		});

		for (const use of ["always", "ask", "never"]) {
			test(`a thread's blocked article, relay "${use}": ${use === "never" ? "says to open it" : "fetched through the relay and in the book"}`, async () => {
				const { context, page, all, calls } = await fresh(size, { init: (on) => localStorage.setItem("epub-tools:relay", on), initArg: use });
				const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization", "access-control-expose-headers": "X-Relay-Final, X-Relay-Source, X-Relay-Error" };
				await context.route("https://challenges.cloudflare.com/**", (route) =>
					route.fulfill({ contentType: "text/javascript", body: "window.turnstile={render:(n,o)=>{setTimeout(()=>o.callback('proof'));return 'x'},remove(){}}" }));
				await context.route("https://dala-page-relay.edibilia.workers.dev/**", (route) => {
					calls.push(`RELAY ${route.request().url()}`);
					return route.fulfill(new URL(route.request().url()).pathname === "/session"
						? { headers: cors, contentType: "application/json", body: JSON.stringify({ token: "t", expires: Date.now() + 600_000 }) }
						: { headers: cors, contentType: "text/html", body: PAGE("A blocked essay").replace("</p>", '</p><p><img src="/pictures/one.png" width="600" height="400" alt="A picture"></p>') });
				});
				try {
					await paste(page, [HN]);
					const row = page.locator("#queue li.ok");
					const offer = row.locator("button", { hasText: "Fetch the article through the relay" });
					if (use === "ask") {
						await offer.waitFor();
						assert.ok(!calls.some((c) => c.startsWith("RELAY")), "not without asking");
						await offer.click();
					}
					if (use === "never") {
						await row.locator("a.linked", { hasText: "Open article" }).waitFor();
						await page.waitForTimeout(500);
						assert.equal(await offer.count(), 0);
					} else {
						await row.locator(".linked.ok", { hasText: "Article ✓" }).waitFor({ timeout: 30_000 });
						assert.match(await row.textContent(), /via relay/);
						await shot(page, `${size}-x-article-relay-${use}`);
					}
					await page.click("#make");
					await page.waitForSelector("#result:not([hidden])", { timeout: 60_000 });
					const result = await page.locator("#result").textContent();
					if (use === "never") {
						assert.match(result, /The article wasn’t added/);
						assert.ok(!calls.some((c) => c.startsWith("RELAY")));
					} else {
						assert.doesNotMatch(result, /wasn’t added/);
						assert.ok(calls.some((c) => decodeURIComponent(c).includes("https://blocked.example.com/pictures/one.png")), "its pictures are asked for at the article's site");
						assert.equal(await page.locator("#queue li").count(), 1, "one row: the article belongs to its thread");
					}
					clean(all, calls);
				} finally {
					await context.close();
				}
			});
		}

		for (const choice of ["close", "keep"]) {
			test(`"After adding a page: ${choice}": the bookmarklet's extra tab ${choice === "close" ? "closes" : "stays"} once the open list has the page`, async () => {
				const { context, page, all, calls } = await fresh(size);
				try {
					await page.click("#open-settings");
					const select = page.locator("#after-forward");
					await select.waitFor();
					assert.equal(await select.inputValue(), "close", "default");
					await select.selectOption(choice);
					await page.reload();
					await page.click("#open-settings");
					assert.equal(await page.locator("#after-forward").inputValue(), choice, "kept after reload");
					await page.keyboard.press("Escape");
					const article = await context.newPage();
					await article.goto(BLOCKED);
					const extra = await bookmarklet(context, article);
					await page.waitForSelector("#queue li.ok", { timeout: 20_000 });
					await page.waitForTimeout(3000);
					assert.equal(extra.isClosed(), choice === "close", `extra tab ${choice === "close" ? "closed" : "open"}`);
					assert.equal(page.isClosed(), false, "the user's own tab never closes");
					clean(all, calls);
				} finally {
					await context.close();
				}
			});
		}

		test("“Check it works”: the test page arrives, ✓ in both tabs, and it isn't added", async () => {
			const { context, page, all, calls } = await fresh(size);
			try {
				await page.click("#open-settings");
				await page.locator("#way-bookmarklet").scrollIntoViewIfNeeded();
				const [testPage] = await Promise.all([context.waitForEvent("page"), page.click("#check-bookmarklet")]);
				await testPage.waitForLoadState();
				assert.equal(testPage.url(), CHECK);
				assert.match(await page.locator("#check-status").textContent(), /tap the bookmarklet/);
				// the bookmarklet's tab hands the page to this open list (and may close itself)
				await bookmarklet(context, testPage);
				await page.waitForFunction(() => /✓ Bookmarklet works/.test(document.querySelector("#check-status")?.textContent ?? ""), null, { timeout: 20_000 });
				assert.equal(await page.locator("#queue li").count(), 0, "the test page isn't queued");
				assert.match(await page.locator("#bookmarklet-status").textContent(), /Set up · used just now/);
				await shot(page, `${size}-x-check-ok`);
				clean(all, calls);
			} finally {
				await context.close();
			}
		});

		test("the ⓘ notes on the kinds of file open and close (tap, keyboard, Escape, ✕), and don't open the file picker", async () => {
			const { context, page, all, calls } = await fresh(size);
			try {
				let picker = 0;
				page.on("filechooser", () => picker++);
				const notes = {
					"info-bilingual": /translation built in[\s\S]*Madame Bovary/,
					"info-reader": /web page from this site's reader[\s\S]*Download → Web page/,
					"info-backup": /Save all books to a file[\s\S]*another device/,
				};
				for (const [id, text] of Object.entries(notes)) {
					const button = page.locator(`.info[popovertarget="${id}"]`);
					const pop = page.locator(`#${id}`);
					await button.click();
					await page.waitForSelector(`#${id}:popover-open`);
					await page.waitForFunction((b) => b.getAttribute("aria-expanded") === "true", await button.elementHandle());
					assert.match(await pop.textContent(), text);
					const box = await pop.boundingBox();
					const view = page.viewportSize();
					assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, `${id} on screen`);
					if (id === "info-reader") await shot(page, `${size}-x-info`);
					await page.keyboard.press("Escape");
					await page.waitForSelector(`#${id}:not(:popover-open)`, { state: "attached" });
					assert.equal(await pop.isHidden(), true);
					// the keyboard opens it; its ✕ closes it
					await button.focus();
					await page.keyboard.press("Enter");
					await page.waitForSelector(`#${id}:popover-open`);
					await pop.locator("button[aria-label=Close]").click();
					await page.waitForSelector(`#${id}:not(:popover-open)`, { state: "attached" });
					assert.equal(await pop.isHidden(), true);
					await page.waitForFunction((b) => b.getAttribute("aria-expanded") === "false", await button.elementHandle());
				}
				assert.equal(picker, 0, "the file picker stayed shut");
				clean(all, calls);
			} finally {
				await context.close();
			}
		});

		test("an EPUB only: no status line (and what the site does, with an example)", async () => {
			const { context, page, all, calls } = await fresh(size);
			try {
				// what the site does: a list, folded on a phone; the example always in sight
				const example = page.locator(".about a:visible", { hasText: "Candide" });
				assert.equal(await example.count(), 1);
				assert.equal(await example.getAttribute("href"), "https://anaxonda.github.io/bitextual-epub/examples/candide.html");
				assert.equal(await page.locator("#about-list").isVisible(), size === "desktop");
				assert.equal(await page.locator("#about-toggle").isVisible(), size === "phone");
				if (size === "phone") {
					const drop = await page.locator("#drop").boundingBox();
					assert.ok(drop.y < 500, `the upload box stays near the top (${drop.y})`);
					await page.click("#about-toggle");
					assert.equal(await page.locator("#about-list li").count(), 6);
					assert.equal(await page.locator("#about-list").isVisible(), true);
					await page.click("#about-toggle");
					assert.equal(await page.locator("#about-list").isVisible(), false);
				}
				await page.waitForTimeout(1500);
				assert.equal(await page.locator("#access").isHidden(), true);
				await page.setInputFiles("#file", TINY);
				await page.waitForSelector("#book-card:not([hidden])");
				assert.equal(await page.locator("#access").isHidden(), true);
				clean(all, calls);
			} finally {
				await context.close();
			}
		});
	});

	describe(`${browserName} ${size} · storage`, () => {
		const kb = (text) => {
			const m = /([\d.]+) (KB|MB)/.exec(text);
			return m ? Number(m[1]) * (m[2] === "MB" ? 1024 : 1) : Number.NaN;
		};
		/** Opens the tiny book and chooses Download as…, which keeps it in My books. */
		let opened = 0;
		async function makeTiny(page) {
			const name = `tiny-${++opened}.epub`;
			await page.setInputFiles("#file", { name, mimeType: "application/epub+zip", buffer: await readFile(TINY) });
			await page.waitForSelector("#book-card:not([hidden])");
			await page.check('input[name="do"][value="deliver"]', { force: true });
			await page.waitForSelector(`#card-saved:has-text("My books")`, { timeout: 60_000 });
		}
		for (const estimate of [true, false]) {
			test(`the books' size: on each card and in all, after adding and deleting${estimate ? "" : " (no storage estimate, not persisted)"}`, async () => {
				const { context, page, all, calls } = await fresh(size, {
					init: (keep) => {
						if (!keep) {
							Object.defineProperty(StorageManager.prototype, "estimate", { configurable: true, value: undefined });
						}
						Object.defineProperty(StorageManager.prototype, "persisted", { configurable: true, value: async () => keep });
					},
					initArg: estimate,
				});
				try {
					assert.equal(await page.locator("#books-storage").isHidden(), true, "no line without books");
					await makeTiny(page);
					await page.waitForFunction(() => /^1 book · /.test(document.querySelector("#books-storage")?.textContent ?? ""));
					const one = await page.locator("#books-storage").textContent();
					const card = await page.locator("#book-list li.book .book-meta").first().textContent();
					assert.match(card, /\d+ KB/);
					assert.equal(kb(card), kb(one), "one book: the card and the total agree");
					if (estimate) {
						assert.match(one, /in this browser \(of about [\d.]+ (MB|GB) available\)$/);
						assert.equal(await page.locator("#books-risk").isHidden(), true, "persisted: no warning");
					} else {
						assert.match(one, /in this browser$/);
						assert.match(await page.locator("#books-risk").textContent(), /The browser may clear these if space runs low — save them to a file to keep a copy\./);
						const [file] = await Promise.all([page.waitForEvent("download"), page.click("#risk-export")]);
						assert.match(file.suggestedFilename(), /\.zip$/);
					}
					await page.locator("#books").scrollIntoViewIfNeeded();
					await shot(page, `${size}-x-storage${estimate ? "" : "-risk"}`);
					// a second book: the total grows; deleting it, back to one
					await page.click("#chosen-clear");
					await makeTiny(page);
					await page.waitForFunction(() => /^2 books · /.test(document.querySelector("#books-storage")?.textContent ?? ""));
					const two = await page.locator("#books-storage").textContent();
					assert.ok(kb(two) > kb(one), `${two} > ${one}`);
					await page.locator('#book-list li.book button:has-text("Delete")').first().click();
					await page.waitForFunction(() => /^1 book · /.test(document.querySelector("#books-storage")?.textContent ?? ""));
					assert.equal(kb(await page.locator("#books-storage").textContent()), kb(one));
					clean(all, calls);
				} finally {
					await context.close();
				}
			});
		}

		test("Delete, then Undo: the book, its original and its place come back (and stay after a reload); without Undo it's gone", async () => {
			const { context, page, all, calls } = await fresh(size);
			try {
				await makeTiny(page);
				await page.waitForSelector("#book-list li.book");
				const id = await page.locator("#book-list li.book").getAttribute("data-id");
				await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ percent: 40, chapter: "One" })), `bt:lib:${id}:where`);
				await page.reload();
				await page.waitForSelector("#book-list li.book");
				assert.match(await page.locator("#book-list li.book").textContent(), /40% read/);
				const total = await page.locator("#books-storage").textContent();
				await page.click('#book-list li.book button:has-text("Delete")');
				await page.waitForSelector("#book-list li.book", { state: "detached" });
				assert.equal(await page.locator("#books-storage").isHidden(), true);
				await page.waitForSelector("#toast:not([hidden])");
				assert.match(await page.locator("#toast").textContent(), /Deleted ‘A tiny book’ · Undo/);
				await shot(page, `${size}-x-undo`);
				await page.click('#toast button:has-text("Undo")');
				await page.waitForSelector("#book-list li.book");
				await page.waitForFunction((t) => document.querySelector("#books-storage")?.textContent === t, total);
				await page.reload();
				await page.waitForSelector("#book-list li.book");
				assert.equal(await page.locator("#book-list li.book").getAttribute("data-id"), id);
				assert.match(await page.locator("#book-list li.book").textContent(), /40% read/);
				// no Undo this time
				await page.click('#book-list li.book button:has-text("Delete")');
				await page.waitForSelector("#toast:not([hidden])");
				await page.waitForSelector("#toast", { state: "hidden", timeout: 12_000 });
				await page.reload();
				await page.waitForTimeout(800);
				assert.equal(await page.locator("#book-list li.book").count(), 0);
				assert.equal(await page.evaluate((key) => localStorage.getItem(key), `bt:lib:${id}:where`), null);
				clean(all, calls);
			} finally {
				await context.close();
			}
		});
	});
}
