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
