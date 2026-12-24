// The page's main flows, in one browser (BROWSER=chromium|firefox|webkit) at
// a phone size and a desktop size, against the built dist/ with the real
// vendored tools. No live network: every request leaving 127.0.0.1 is
// answered from a recording or a stub, or refused and reported.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chooseLanguage, browserName, launch, open, out, sizes, startServer } from "./harness.mjs";
import { ARTICLE, ITEM, item } from "./hn.mjs";
import { textOf, unzip } from "./zip.mjs";

const FIXTURES = process.env.FIXTURES ?? "/home/loki/projects/bilingual/bitextual/packages/test";
const FRENCH = join(FIXTURES, "bovary.french.epub");
const ENGLISH = join(FIXTURES, "bovary.english.epub");
const TINY = new URL("../fixtures/tiny.epub", import.meta.url).pathname;
const SHOTS = process.env.SHOTS !== "0";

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

/** Answers the outside world: recordings and stubs, and nothing else. */
async function offline(context, calls) {
	await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
		const request = route.request();
		const target = request.url();
		calls.push(`${request.method()} ${target}`);
		if (target === `https://hn.algolia.com/api/v1/items/${ITEM}`) {
			return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(item) });
		}
		if (target === "https://openrouter.ai/api/v1/models") {
			return route.fulfill({
				status: 200,
				contentType: "application/json",
				headers: { "access-control-allow-origin": "*" },
				body: JSON.stringify({ data: [{ id: "openai/gpt-6-luna", pricing: { prompt: "0.0000004", completion: "0.0000016" } }] }),
			});
		}
		if (target === "https://openrouter.ai/api/v1/chat/completions") {
			if (request.method() === "OPTIONS") {
				return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST" } });
			}
			const body = JSON.parse(request.postData() ?? "{}");
			const user = JSON.parse(body.messages?.at(-1)?.content ?? "{}");
			const translations = (user.items ?? []).map(({ id, text }) => ({ id, text: `EN: ${text}` }));
			return route.fulfill({
				status: 200,
				contentType: "application/json",
				headers: { "access-control-allow-origin": "*" },
				body: JSON.stringify({
					choices: [{ message: { content: JSON.stringify({ translations, story_so_far: "A story.", new_terms: [] }) } }],
					usage: { cost: 0.0001 },
				}),
			});
		}
		// everything else (the blocked article, Google, any provider) is refused
		return route.abort("failed");
	});
}

async function fresh(size, options = {}) {
	const calls = [];
	const opened = await open(browser, url, size, { ...options, beforeGoto: (context) => offline(context, calls) });
	opened.page.__problems = opened.problems;
	return { ...opened, calls };
}

async function shot(page, name) {
	if (!SHOTS) {
		return;
	}
	const problems = page.__problems ?? [];
	const before = problems.length;
	await page.screenshot({ path: join(out, `${browserName}-${name}.png`), fullPage: false, caret: "initial" });
	await page.waitForTimeout(150);
	// WebKit's screenshots add an inline style of Playwright's own (no source
	// file, line 5); that report isn't the page's
	const added = problems.splice(before);
	problems.push(...added.filter((p) => !/style-src-elem inline :5 $|Refused to apply a stylesheet because its hash/.test(p)));
}

async function chooseFile(page, selector, path) {
	await page.setInputFiles(selector, path);
}

/** Opens a book: its card, and nothing else happens. */
async function openBook(page, path) {
	await chooseFile(page, "#file", path);
	await page.waitForSelector("#book-card:not([hidden])", { timeout: 60_000 });
}

async function pick(page, value) {
	await page.check(`input[name="do"][value="${value}"]`, { force: true });
}

async function make(page) {
	await page.click("#make");
	await page.waitForSelector("#result:not([hidden]), #make-error:not([hidden])", { timeout: 240_000 });
	const error = await page.locator("#make-error").textContent();
	assert.equal(await page.locator("#make-error").isHidden(), true, `make failed: ${error}`);
}

async function download(page, menuScope, label) {
	const scope = page.locator(menuScope);
	await scope.locator("details.menu > summary").first().click();
	const [file] = await Promise.all([page.waitForEvent("download"), scope.locator(`.menu-list button:has-text("${label}")`).first().click()]);
	return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

function noProblems(problems, calls) {
	assert.deepEqual(problems, [], "page errors or CSP violations");
	assert.equal(calls.filter((c) => /translate\.googleapis\.com/.test(c)).length, 0, "Google was called");
}

for (const size of sizes) {
	describe(`${browserName} ${size}`, () => {
		test("a) a pasted HN link → dala → EPUB → reader, with the left-out article reported", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await page.fill("#links", `https://news.ycombinator.com/item?id=${ITEM}`);
				await page.press("#links", "Enter");
				await page.waitForSelector("#queue li.ok", { timeout: 30_000 });
				assert.match(await page.locator("#queue li.ok").textContent(), /A long essay about small tools/);
				assert.match(await page.locator("#summary").textContent(), /1 article with comments/);
				await shot(page, `${size}-a-queue`);
				await make(page);
				assert.equal(await page.locator("#omitted").isVisible(), true, "omitted notice");
				assert.match(await page.locator("#omitted").textContent(), /blocked\.example\.com/);
				await shot(page, `${size}-a-result`);
				await page.click('#result .actions button:has-text("Read it")');
				const frame = page.frameLocator("#reader-frame");
				await frame.locator("text=Small tools that do one thing well").first().waitFor({ timeout: 30_000 });
				await shot(page, `${size}-a-reader`);
				await frame.locator("#bt-back").click();
				await page.waitForSelector("#reader", { state: "hidden" });
				assert.ok(calls.some((c) => c.includes(ARTICLE)), "dala tried the article");
				noProblems(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("b) a plain EPUB translated with OpenRouter (stubbed) → footnote and inline EPUBs", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, FRENCH);
				assert.match(await page.locator("#card-meta").textContent(), /French/);
				await pick(page, "translate");
				await page.selectOption("#provider", "openrouter");
				await chooseLanguage(page, "English");
				await page.fill("#key", "sk-or-test-not-a-real-key");
				await page.locator("#key").dispatchEvent("change");
				await page.waitForSelector("#key-ready:not([hidden])");
				assert.doesNotMatch(await page.locator("#key-status").textContent(), /sk-or-test-not/);
				// only the first two chapters
				await page.click("#chapters-box > summary");
				await page.click("#chapters-none");
				const boxes = page.locator("#chapters input");
				await boxes.nth(0).check();
				await boxes.nth(1).check();
				await page.waitForFunction(() => /paragraphs/.test(document.querySelector("#estimate")?.textContent ?? ""));
				assert.match(await page.locator("#estimate").textContent(), /\$|¢/);
				await shot(page, `${size}-b-translate`);
				await make(page);
				assert.match(await page.locator("#result .result-meta").textContent(), /French \+ English/);
				const footnote = await download(page, "#result", "translation in popups");
				assert.match(footnote.name, /\.epub$/);
				const notes = unzip(footnote.bytes);
				assert.equal(notes.get("mimetype")?.toString(), "application/epub+zip");
				const notesText = textOf(notes);
				assert.match(notesText, /EN: /);
				assert.match(notesText, /footnote|noteref/);
				const inline = await download(page, "#result", "translation underneath");
				assert.match(inline.name, /inline.*\.epub$/);
				const inlineText = textOf(unzip(inline.bytes));
				assert.match(inlineText, /EN: /);
				assert.doesNotMatch(inlineText, /epub:type="footnote"/);
				assert.ok(calls.some((c) => c.startsWith("POST https://openrouter.ai/api/v1/chat/completions")));
				noProblems(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("c) original + published translation → paired → reader with over 1,000 pairs", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, FRENCH);
				await pick(page, "pair");
				await chooseFile(page, "#translation", ENGLISH);
				await page.waitForFunction(() => /English/.test(document.querySelector("#translation-label")?.textContent ?? ""));
				assert.equal(await page.isChecked("#keep-unmatched"), false);
				await page.check("#keep-unmatched");
				await shot(page, `${size}-c-published`);
				await make(page);
				await shot(page, `${size}-c-result`);
				await page.click('#result .actions button:has-text("Read it")');
				const frame = page.frameLocator("#reader-frame");
				await frame.locator(".pair").first().waitFor({ timeout: 60_000 });
				const pairs = await frame.locator(".pair").count();
				assert.ok(pairs > 1000, `only ${pairs} pairs`);
				// the English edition's introduction, which the French one lacks
				await frame.locator("a.fnref", { hasText: "✻" }).first().click();
				assert.match(await frame.locator("#fnpop").textContent(), /^Only in the translation.*Marie-Antoine-Jules Senard/s);
				await frame.locator("#fnpop").press("Escape");
				await shot(page, `${size}-c-reader`);
				// the reader's own Download ▾: the same formats as the page's menu; the page makes the file
				await frame.locator("#bt-dl-toggle").click();
				const offered = await frame.locator("#bt-dl-menu button").evaluateAll((items) => items.map((b) => b.dataset.format));
				assert.deepEqual(offered.filter(Boolean).sort(), ["footnote", "inline", "original", "pdf", "pdf-side", "pdf-translation", "plain", "reader-html", "translation"].sort());
				const [inline] = await Promise.all([page.waitForEvent("download"), frame.locator('#bt-dl-menu button[data-format="inline"]').click()]);
				assert.match(inline.suggestedFilename(), /\(inline\)\.epub$/);
				await frame.locator("#bt-back").click();
				await page.waitForSelector("#reader", { state: "hidden" });
				noProblems(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("d) My books: saved, kept on reload, backup out and in; with saving off nothing is kept", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, TINY);
				// opened, not yet kept: it's saved once something is chosen for it
				assert.equal(await page.locator("#book-list li.book").count(), 0);
				await pick(page, "deliver");
				await page.waitForSelector("#book-list li.book");
				assert.match(await page.locator("#book-list").textContent(), /A tiny book/);
				await page.waitForSelector(`#card-saved:has-text("My books")`);
				// choosing again doesn't save it twice
				await pick(page, "translate");
				await page.waitForTimeout(400);
				assert.equal(await page.locator("#book-list li.book").count(), 1);
				await page.reload();
				await page.waitForSelector("#book-list li.book");
				assert.equal(await page.locator("#book-list li.book").count(), 1);
				await page.locator("#books").scrollIntoViewIfNeeded();
				await shot(page, `${size}-d-books`);
				// backup out
				assert.equal(await page.locator("#export").textContent(), "Save all books to a file");
				assert.match(await page.locator("#books .books-foot").textContent(), /Restore books from a file/);
				const [file] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
				const backup = await readFile(await file.path());
				assert.ok(unzip(backup).size > 0, "backup is a zip");
				// delete, then the backup brings it back
				await page.click('#book-list li.book button:has-text("Delete")');
				await page.waitForSelector("#book-list li.book", { state: "detached" });
				await page.setInputFiles("#import", { name: "My books.zip", mimeType: "application/zip", buffer: backup });
				await page.waitForSelector("#book-list li.book");
				assert.match(await page.locator("#book-list").textContent(), /A tiny book/);
				assert.match(await page.locator("#books-message").textContent(), /Restored 1 book from the file/);
				// saving off: the saved book is let go, nothing new is kept
				await page.click("#open-settings");
				page.once("dialog", (dialog) => dialog.accept());
				await page.locator("#save-books").click({ force: true });
				await page.waitForFunction(() => /Off: nothing is saved/.test(document.querySelector("#save-note")?.textContent ?? ""));
				await shot(page, `${size}-d-settings`);
				await page.keyboard.press("Escape");
				await openBook(page, TINY);
				await pick(page, "deliver");
				await page.waitForSelector("#book-list li.book");
				await page.reload();
				await page.waitForTimeout(800);
				assert.equal(await page.locator("#book-list li.book").count(), 0, "nothing kept after reload");
				const stored = await page.evaluate(async () => {
					const names = (await indexedDB.databases?.())?.map((d) => d.name) ?? [];
					return names;
				});
				const kept = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("bt:")));
				assert.deepEqual(kept, []);
				void stored;
				noProblems(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("e) Send / Share: the system share sheet with one EPUB, or download and how-to", async () => {
			for (const canShare of [true, false]) {
				const { context, page, problems, calls } = await fresh(size, {
					init: (can) => {
						window.__shared = [];
						Object.defineProperty(navigator, "canShare", { configurable: true, value: () => can });
						Object.defineProperty(navigator, "share", {
							configurable: true,
							value: async (data) => {
								window.__shared.push((data.files ?? []).map((f) => ({ name: f.name, type: f.type, size: f.size })));
							},
						});
					},
					initArg: canShare,
				});
				try {
					await openBook(page, TINY);
					await pick(page, "deliver");
					await page.waitForSelector('#deliver button:has-text("Send / Share")');
					if (canShare) {
						await page.click('#deliver button:has-text("Send / Share")');
						await page.waitForFunction(() => window.__shared.length === 1);
						const shared = await page.evaluate(() => window.__shared);
						assert.equal(shared[0].length, 1);
						assert.match(shared[0][0].name, /\.epub$/);
						assert.equal(await page.locator("#send-help").isVisible(), false);
					} else {
						const [file] = await Promise.all([page.waitForEvent("download"), page.click('#deliver button:has-text("Send / Share")')]);
						assert.match(file.suggestedFilename(), /\.epub$/);
						await page.waitForSelector("#send-help[open]");
						assert.match(await page.locator("#send-help").textContent(), /@kindle\.com/);
						assert.match(await page.locator("#send-help").textContent(), /Nothing is uploaded/);
						await shot(page, `${size}-e-howto`);
					}
					noProblems(problems, calls);
				} finally {
					await context.close();
				}
			}
		});
	});
}
