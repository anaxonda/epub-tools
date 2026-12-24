// The page as an app: installable, opens and works offline, offers a new
// version, and in an iPhone Home Screen app saves through the share sheet.

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { serve } from "../../tools/serve.ts";
import { browserName, launch, open, root } from "./harness.mjs";

const TINY = join(root, "test/fixtures/tiny.epub");
const TINY_PDF = join(root, "test/fixtures/tiny.pdf");
const PORT = { chromium: 8860, firefox: 8870, webkit: 8880 }[browserName];

describe(`${browserName} · as an app`, () => {
	let browser;
	let server;
	let site;
	const url = `http://127.0.0.1:${PORT}/`;
	before(async () => {
		// a copy, so that a new version can be published to it
		site = mkdtempSync(join(tmpdir(), "epub-tools-app-"));
		cpSync(join(root, "dist"), site, { recursive: true });
		server = await serve(site, PORT);
		browser = await launch();
	});
	after(async () => {
		await browser?.close();
		server?.close?.();
		rmSync(site, { recursive: true, force: true });
	});
	const ready = (page) => page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
	const make = async (page, file) => {
		await page.setInputFiles("#file", file);
		await page.locator("#step-do").waitFor();
	};

	test("on a phone, Settings and the Kindle how-to fill the screen and only they scroll", async () => {
		const { context, page } = await open(browser, url, "phone");
		try {
			const { width, height } = page.viewportSize();
			const fills = async (id) => {
				const look = await page.evaluate((id) => {
					const dialog = document.getElementById(id);
					const r = dialog.getBoundingClientRect();
					dialog.scrollTop = dialog.scrollHeight;
					dialog.scrollLeft = 50;
					scrollBy(0, 300);
					const x = dialog.querySelector(".dialog-head button").getBoundingClientRect();
					return { box: [r.x, r.y, r.width, r.height], left: dialog.scrollLeft, wide: dialog.scrollWidth > dialog.clientWidth, close: x.top >= 0 && x.bottom <= 80, still: getComputedStyle(document.documentElement).overflowY, small: [...dialog.querySelectorAll("select, input:not([type=checkbox], [type=radio])")].filter((e) => e.getClientRects().length && Number.parseFloat(getComputedStyle(e).fontSize) < 16 && matchMedia("(pointer: coarse)").matches).length };
				}, id);
				assert.deepEqual(look, { box: [0, 0, width, height], left: 0, wide: false, close: true, still: "hidden", small: 0 }, id);
			};
			await page.click("#open-settings");
			await fills("settings");
			await page.keyboard.press("Escape");
			await page.evaluate(() => document.getElementById("send-help").showModal());
			await fills("send-help");
		} finally {
			await context.close();
		}
	});

	test("the manifest and icons are complete", { skip: browserName !== "chromium" }, async () => {
		const { context, page, problems } = await open(browser, url, "phone", { serviceWorkers: "allow" });
		await ready(page);
		const cdp = await context.newCDPSession(page);
		const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
		assert.deepEqual(installabilityErrors.map((e) => e.errorId).filter((id) => id !== "in-incognito"), []);
		assert.equal(await page.evaluate(async () => (await fetch(document.querySelector('link[rel="apple-touch-icon"]').href)).status), 200);
		assert.deepEqual(problems, []);
		await context.close();
	});

	test("offline: opens, keeps its books, reads and converts, EPUB and PDF", async () => {
		const { context, page } = await open(browser, url, "phone", { serviceWorkers: "allow" });
		await ready(page);
		await page.reload();
		await context.setOffline(true);
		await page.reload();
		await make(page, TINY);
		await page.reload();
		await make(page, TINY_PDF);
		await page.waitForFunction(() => document.querySelectorAll("#books .actions").length > 0 || document.querySelector('input[name="do"][value="deliver"]'));
		await page.check('input[name="do"][value="read"]', { force: true });
		const reader = await page.waitForSelector("iframe", { state: "attached", timeout: 30_000 }).catch(() => null);
		if (!reader) await page.locator("#step-do button.primary:visible, #step-make button.primary:visible").first().click();
		await page.waitForSelector("iframe", { state: "attached", timeout: 30_000 });
		await context.setOffline(false);
		await context.close();
	});

	test("a new version is offered, and used after Reload", async () => {
		const { context, page } = await open(browser, url, "phone", { serviceWorkers: "allow" });
		await ready(page);
		await page.reload();
		writeFileSync(join(site, "index.html"), readFileSync(join(site, "index.html"), "utf8").replace("<title>", "<title>NEW "));
		writeFileSync(join(site, "sw.js"), readFileSync(join(site, "sw.js"), "utf8").replace(/const VERSION = "[^"]*"/, 'const VERSION = "newer"'));
		await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
		await page.locator("#toast", { hasText: "A new version is ready" }).waitFor();
		assert.doesNotMatch(await page.title(), /NEW/, "not before it's asked for");
		await Promise.all([page.waitForNavigation(), page.locator("#toast button").click()]);
		await page.waitForFunction(() => /NEW/.test(document.title));
		await context.close();
	});

	// articles aren't fetched here: only that their links arrive
	const quiet = { beforeGoto: (context) => context.route((u) => u.hostname !== "127.0.0.1", (route) => route.abort()) };
	const rows = (page, n) => page.waitForFunction((n) => document.querySelectorAll("#queue li").length === n, n);
	const LINK = "https://news.example/a?b=1&c=2";

	test("links shared from a phone are listed: by a Shortcut, and by Android's Share menu", async () => {
		const { context, page, problems } = await open(browser, `${url}#add=${encodeURIComponent(LINK)}`, "phone", quiet);
		await rows(page, 1);
		assert.equal(page.url(), url, "out of the address, so a reload doesn't add it again");
		// the page already open, its address changed
		await page.evaluate(() => { location.hash = "add=https%3A%2F%2Fnews.example%2Ftwo"; });
		await rows(page, 2);

		// another tab: the list stays in one place, unless asked for here
		const other = await context.newPage();
		await other.goto(`${url}?title=Three&text=${encodeURIComponent("Read this https://news.example/three")}`);
		await other.locator("#toast", { hasText: "Added to the list in your other epub-tools tab" }).waitFor();
		assert.equal(other.url(), url);
		await rows(page, 3);
		await other.locator("#toast button").click();
		await rows(other, 1);

		const none = await context.newPage();
		await none.goto(`${url}?text=hello`);
		await none.locator("#toast", { hasText: "no link" }).waitFor();
		assert.deepEqual(problems, []);
		await context.close();
	});

	test("the installed app, already open, takes a shared link without reloading", async () => {
		const { context, page } = await open(browser, url, "phone", {
			...quiet,
			init: () => {
				Object.defineProperty(window, "launchQueue", { configurable: true, value: { setConsumer: (use) => { window.launch = use; } } });
			},
		});
		await page.waitForFunction(() => window.launch);
		await page.evaluate((u) => window.launch({ targetURL: u }), url);
		await page.evaluate((u) => window.launch({ targetURL: `${u}?text=https%3A%2F%2Fnews.example%2Fone` }), url);
		await rows(page, 1);
		await context.close();
	});

	test("light or dark: the system's, or the choice in Settings, kept and followed by the reader", async () => {
		const { context, page, problems } = await open(browser, url, "phone", quiet);
		const looks = () => page.evaluate(() => [getComputedStyle(document.body).backgroundColor, document.querySelector('meta[name="theme-color"]').content]);
		const DARK = ["rgb(19, 21, 24)", "#131518"];
		const LIGHT = ["rgb(247, 245, 241)", "#f7f5f1"];
		assert.deepEqual(await looks(), DARK);
		await page.emulateMedia({ colorScheme: "light" });
		await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
		assert.deepEqual(await looks(), LIGHT);
		await page.emulateMedia({ colorScheme: "dark" });
		await page.click("#open-settings");
		await page.selectOption("#theme", "light");
		assert.deepEqual(await looks(), LIGHT);
		await page.reload();
		assert.deepEqual(await looks(), LIGHT, "kept");
		await page.click("#open-settings");
		assert.equal(await page.locator("#theme").inputValue(), "light");
		// when the bookmarklet is needed, folded until asked for
		assert.equal(await page.locator("#when-bookmarklet ul").isVisible(), false);
		await page.click("#when-bookmarklet summary");
		assert.match(await page.locator("#when-bookmarklet").innerText(), /logged into[\s\S]*relay/);
		assert.equal(await page.locator("#share-address").textContent(), `${url}#add=`);
		await page.keyboard.press("Escape");
		await make(page, TINY);
		await page.check('input[name="do"][value="read"]', { force: true });
		const reader = await (await page.waitForSelector("#reader-frame", { timeout: 30_000 })).contentFrame();
		await reader.waitForFunction(() => document.documentElement.dataset.theme === "light");
		assert.deepEqual(problems, []);
		await context.close();
	});

	test("keys and read-aloud storage are the reader's own, and can be removed here", async () => {
		const { context, page } = await open(browser, url, "desktop");
		try {
			await page.evaluate(async () => {
				localStorage["epub-tools:key:openrouter"] = "sk-old-1234";
				localStorage["bitextual-epub:key:xai"] = "xai-5678";
				localStorage["bitextual-reader:speech:have:x"] = "1";
				await (await caches.open("bitextual-voices-v1")).put("/voice", new Response(new Uint8Array(2 * 1024 * 1024)));
				await new Promise((resolve) => {
					const request = indexedDB.open("bitextual-speech", 2);
					request.onupgradeneeded = () => ["pieces", "files"].map((name) => request.result.createObjectStore(name));
					request.onsuccess = () => {
						const t = request.result.transaction("pieces", "readwrite");
						t.objectStore("pieces").put({ data: new Uint8Array(1024 * 1024) }, "a");
						t.oncomplete = () => (request.result.close(), resolve());
					};
				});
			});
			await page.reload();
			await page.click("#open-settings");
			const keys = await page.innerText("#keys");
			assert.match(keys, /OpenRouter key ready \(…1234\), remembered/);
			assert.match(keys, /xAI key ready \(…5678\)/);
			assert.match(keys, /ElevenLabs: no key \(voices\)/);
			// moved to the name the reader uses
			assert.deepEqual(
				await page.evaluate(() => [localStorage["bitextual-epub:key:openrouter"], localStorage["epub-tools:key:openrouter"] ?? null]),
				["sk-old-1234", null],
			);
			await page.locator("#speech-size", { hasText: "3.0 MB" }).waitFor();
			// the reader's page (another document of this site) removes a key: gone here too
			const other = await context.newPage();
			await other.goto(url);
			await other.evaluate(() => localStorage.removeItem("bitextual-epub:key:xai"));
			await page.locator("#keys", { hasText: "xAI: no key" }).waitFor();
			page.once("dialog", (dialog) => dialog.accept());
			await page.click("#speech-delete");
			await page.locator("#speech-size", { hasText: "none" }).waitFor();
			assert.equal(await page.evaluate(() => localStorage["bitextual-reader:speech:have:x"] ?? null), null);
		} finally {
			await context.close();
		}
	});

	test("an iPhone Home Screen app: saves through the share sheet, asks for a key", async () => {
		const { context, page } = await open(browser, url, "phone", {
			userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
			init: () => {
				window.shared = [];
				window.refuse = 1;
				Object.defineProperty(navigator, "standalone", { value: true });
				Object.defineProperty(navigator, "canShare", { value: () => true });
				Object.defineProperty(navigator, "share", {
					value: async ({ files }) => {
						// the first try comes too long after the tap, as on a real phone
						if (window.refuse-- > 0) throw new DOMException("no", "NotAllowedError");
						window.shared.push(files[0].name);
					},
				});
			},
		});
		let downloads = 0;
		page.on("download", () => downloads++);
		await page.click("#open-settings");
		assert.equal(await page.locator("#install-done").isVisible(), true);
		assert.equal(await page.locator("#install-ios").isVisible(), false);
		assert.equal(await page.locator("#install-apple-note").isVisible(), true);
		await page.keyboard.press("Escape");
		await make(page, TINY);
		await page.check('input[name="do"][value="deliver"]', { force: true });
		await page.locator("details:visible > summary", { hasText: "Download" }).first().click();
		await page.locator('[data-format="plain"]:visible').first().click();
		await page.locator("#toast button", { hasText: "Save" }).click();
		await page.waitForFunction(() => window.shared.length === 1);
		assert.match(await page.evaluate(() => window.shared[0]), /\.epub$/);
		assert.equal(downloads, 0);
		await context.close();
	});
});
