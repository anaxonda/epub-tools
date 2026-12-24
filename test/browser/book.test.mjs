// The book card and its choices: opening a file opens nothing, Read it, Take
// it apart, Download as… (every style, some chapters), the reader's own bar
// and its messages, My books' words and highlights, and reordering the links
// queue. Same rules as flows: no live network, no page errors, no CSP
// violations, at a phone size and a desktop size.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, describe, test } from "node:test";
import { browserName, launch, open, out, root, sizes, startServer } from "./harness.mjs";
import { textOf, unzip } from "./zip.mjs";

const FIXTURES = process.env.FIXTURES ?? "/home/loki/projects/bilingual/bitextual/packages/test";
const FRENCH = join(FIXTURES, "bovary.french.epub");
const TINY = new URL("../fixtures/tiny.epub", import.meta.url).pathname;
const TINY_PDF = new URL("../fixtures/tiny.pdf", import.meta.url).pathname;
const SHOTS = process.env.SHOTS !== "0";
/** Made in before(): Madame Bovary with chapters 1–3 machine-translated (a stub), a bilingual footnote EPUB. */
const BILINGUAL = join(out, "bovary-bilingual.epub");

let server;
let url;
let browser;
before(async () => {
	await mkdir(out, { recursive: true });
	const bitextual = await import(pathToFileURL(join(root, "vendor/bitextual/bitextual.js")).href);
	const stub = async (_url, init) => {
		const body = JSON.parse(init.body);
		const user = JSON.parse(body.messages.at(-1).content);
		const translations = (user.items ?? []).map(({ id, text }) => ({ id, text: `EN: ${text}` }));
		return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translations, story_so_far: "", new_terms: [] }) } }] }), { status: 200 });
	};
	const book = await bitextual.translate(new Uint8Array(await readFile(FRENCH)), { provider: "openrouter", key: "x", targetLanguage: "en", chapters: [1, 2, 3], fetch: stub, cache: false });
	await writeFile(BILINGUAL, book);
	({ server, url } = await startServer());
	browser = await launch();
});
after(async () => {
	await browser?.close();
	server?.close();
});

async function fresh(size, options = {}) {
	const calls = [];
	const opened = await open(browser, url, size, {
		...options,
		beforeGoto: (context) =>
			context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
				calls.push(`${route.request().method()} ${route.request().url()}`);
				return route.abort("failed");
			}),
	});
	return { ...opened, calls };
}

async function shot(page, problems, name) {
	if (!SHOTS) {
		return;
	}
	const before = problems.length;
	await page.screenshot({ path: join(out, `${browserName}-${name}.png`), caret: "initial" });
	await page.waitForTimeout(100);
	const added = problems.splice(before);
	problems.push(...added.filter((p) => !/style-src-elem inline :5 $|Refused to apply a stylesheet because its hash/.test(p)));
}

function clean(problems, calls) {
	assert.deepEqual(problems, [], "page errors or CSP violations");
	assert.equal(calls.filter((c) => /translate\.googleapis\.com/.test(c)).length, 0, "Google was called");
}

async function openBook(page, path) {
	await page.setInputFiles("#file", path);
	await page.waitForSelector("#book-card:not([hidden])", { timeout: 60_000 });
}
const pick = (page, value) => page.check(`input[name="do"][value="${value}"]`, { force: true });
const shownChoices = (page) => page.locator('#choices .choice:not([hidden]) input').evaluateAll((inputs) => inputs.map((i) => i.value));

/** Download ▾ in `scope`, then the item labelled `label`. */
async function download(page, scope, label, { chapters } = {}) {
	const box = page.locator(scope);
	await box.locator("details.menu > summary").first().click();
	if (chapters) {
		await box.locator(".menu-chapters").first().click();
		await box.locator('.menu-chapter-list button:has-text("None")').first().click();
		for (const n of chapters) {
			await box.locator(`.menu-chapter-list input[value="${n}"]`).first().check();
		}
	}
	const item = box.locator(".menu-list button[data-format]", { hasText: label }).first();
	const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), item.click()]);
	return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

const opf = (files) => [...files].find(([name]) => name.endsWith(".opf"))?.[1].toString("utf8") ?? "";
const language = (files) => /<dc:language[^>]*>([^<]+)</.exec(opf(files))?.[1];

/** The reader's frame, as a Playwright Frame (for evaluating in it). */
async function readerFrame(page) {
	await page.frameLocator("#reader-frame").locator("#bt-back").waitFor({ timeout: 60_000 });
	return page.frames().find((f) => f.url().startsWith("blob:"));
}

for (const size of sizes) {
	describe(`${browserName} ${size} · the book card`, () => {
		test("a PDF → turned into an EPUB in the browser → its card; plain EPUB download has its text", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, TINY_PDF);
				const card = await page.locator("#book-card").innerText();
				assert.match(card, /tiny/i);
				assert.equal(await page.locator("#reader:not([hidden])").count(), 0, "nothing opens");
				await pick(page, "deliver");
				const { name, bytes } = await download(page, "#deliver", "EPUB");
				assert.match(name, /\.epub$/);
				const text = [...unzip(bytes)].filter(([n]) => /\.x?html?$/.test(n)).map(([, b]) => b.toString("utf8")).join(" ");
				assert.match(text, /text layer, so it can be turned into an EPUB/);
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});
		test("a plain EPUB → its card, nothing opens; Read it → the reader with one bar; its Back returns", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, TINY);
				assert.equal(await page.locator("#card-title").textContent(), "A tiny book");
				assert.match(await page.locator("#card-meta").textContent(), /English · [\d.]+ KB/);
				assert.equal(await page.locator("#reader").isHidden(), true, "the reader didn't open");
				assert.equal(await page.locator("#step-make").isHidden(), true, "no Make it step");
				assert.deepEqual(await shownChoices(page), ["read", "translate", "pair", "deliver"]);
				assert.equal(await page.locator("#book-list li.book").count(), 0, "not saved until something is chosen");
				await shot(page, problems, `${size}-card-plain`);
				await pick(page, "read");
				const frame = page.frameLocator("#reader-frame");
				await frame.locator("#bt-back").waitFor({ timeout: 30_000 });
				assert.equal(await page.locator("#reader .reader-bar").count(), 0, "no bar of the page's own");
				assert.equal(await page.locator("#reader-frame").getAttribute("allow"), "fullscreen");
				assert.equal(await frame.locator("#bt-dl-toggle").count(), 1, "the reader's Download ▾");
				await shot(page, problems, `${size}-card-reader`);
				// kept in My books, and the reader keeps its place under that book
				const id = await page.locator("#book-list li.book").getAttribute("data-id");
				assert.ok(id, "saved when read");
				assert.equal(await frame.locator("html").getAttribute("data-book-id"), id);
				await frame.locator("#bt-back").click();
				await page.waitForSelector("#reader", { state: "hidden" });
				assert.equal(await page.locator("#book-card").isVisible(), true, "back at the card");
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("Download as… from the card: the plain EPUB, no Make step", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, TINY);
				await pick(page, "deliver");
				assert.equal(await page.locator("#step-make").isHidden(), true);
				await page.locator("#deliver details.menu > summary").click();
				await page.waitForSelector("#deliver .menu-list button[data-format]");
				const labels = await page.locator("#deliver .menu-list button[data-format]").evaluateAll((b) => b.map((x) => x.dataset.format));
				assert.deepEqual(labels, ["plain", "pdf", "reader-html"]);
				await shot(page, problems, `${size}-card-deliver`);
				await page.locator("#deliver details.menu > summary").click();
				const epub = await download(page, "#deliver", "EPUB");
				assert.equal(epub.name, "A tiny book.epub");
				const files = unzip(epub.bytes);
				assert.equal(files.get("mimetype")?.toString(), "application/epub+zip");
				assert.equal(language(files), "en");
				const html = await download(page, "#deliver", "Web page");
				assert.match(html.name, /\.html$/);
				assert.match(html.bytes.toString("utf8"), /A tiny book/);
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("a bilingual EPUB: Take it apart → the translation alone, in English; some chapters only", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, BILINGUAL);
				assert.match(await page.locator("#card-meta").textContent(), /Gustave Flaubert · French \+ English · \d+ chapters/);
				assert.deepEqual(await shownChoices(page), ["read", "apart", "deliver"]);
				await pick(page, "apart");
				await page.check('input[name="apart"][value="translation"]', { force: true });
				assert.match(await page.locator("#apart").textContent(), /Translation only \(English\)/);
				await shot(page, problems, `${size}-card-apart`);
				await page.click("#make");
				await page.waitForSelector("#result:not([hidden]), #make-error:not([hidden])", { timeout: 120_000 });
				assert.equal(await page.locator("#make-error").isHidden(), true, await page.locator("#make-error").textContent());
				assert.match(await page.locator("#result .result-title").textContent(), /Madame Bovary \(English\)/);
				assert.match(await page.locator("#result .result-meta").textContent(), /English/);
				assert.match(await page.locator("#result").textContent(), /Saved to My books/);
				await shot(page, problems, `${size}-card-apart-result`);
				const made = await download(page, "#result", "EPUB");
				const files = unzip(made.bytes);
				assert.equal(language(files), "en");
				assert.match(textOf(files), /EN: /);
				// My books: the opened book and its translation
				await page
					.waitForFunction(() => document.querySelectorAll("#book-list li.book").length === 2, null, { timeout: 90_000 })
					.catch(async (error) => {
						throw new Error(`My books has ${await page.locator("#book-list li.book").count()} books, expected 2: ${error.message}`);
					});
				// back on the card: the translation only, from chapter 2 only, without making a book
				await pick(page, "deliver");
				const all = await download(page, "#deliver", "translation only");
				const two = await download(page, "#deliver", "translation only", { chapters: [2] });
				assert.match(two.name, /\(English\) \(ch\. 2\)\.epub$/);
				assert.equal(language(unzip(two.bytes)), "en");
				const [some, every] = [textOf(unzip(two.bytes)), textOf(unzip(all.bytes))];
				assert.ok(some.length < every.length / 2, `${some.length} < ${every.length} / 2: less text`);
				assert.match(every, /PREMIÈRE PARTIE/);
				assert.doesNotMatch(some, /PREMIÈRE PARTIE/, "not chapter 1");
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("the reader's messages: download with chapters is made from the reader's page; the Anki deck", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, BILINGUAL);
				await pick(page, "read");
				const frame = await readerFrame(page);
				const id = await page.locator("#book-list li.book").getAttribute("data-id");
				const menu = await frame.locator("#bt-dl-menu button[data-format]").evaluateAll((b) => b.map((x) => x.dataset.format));
				assert.deepEqual(menu, ["footnote", "inline", "plain", "translation", "pdf", "pdf-side", "pdf-translation", "reader-html"]);
				assert.equal(await frame.locator("#bt-dl-menu [data-chapters]").count(), 1, "Only some chapters…");
				assert.equal(await frame.locator("#bt-dl-menu [data-audiobook]").count(), 1, "Audiobook (MP3)…");
				assert.equal(await frame.locator("#bt-listen").count(), 1, "Read aloud");
				// what the reader posts for "Only some chapters…" → chapter 2
				const [file] = await Promise.all([
					page.waitForEvent("download", { timeout: 60_000 }),
					frame.evaluate(() => parent.postMessage({ type: "download", format: "translation", paragraphBreaks: "lines", chapters: [2] }, "*")),
				]);
				assert.match(file.suggestedFilename(), /\(English\) \(ch\. 2\)\.epub$/);
				const files = unzip(await readFile(await file.path()));
				assert.equal(language(files), "en");
				assert.match(textOf(files), /EN: /);
				// a message from anywhere else is ignored
				await page.evaluate(() => postMessage({ type: "download", format: "plain" }, "*"));
				// looked-up words → the Anki deck, made here
				await page.evaluate(
					([key]) =>
						localStorage.setItem(
							key,
							JSON.stringify([{ word: "rêverie", lang: "fr", def: "daydream", tr: "", ctx: "", sentence: "Une longue rêverie.", pub: "A long daydream.", book: "Madame Bovary", chapter: "II", at: "p3", t: 1 }]),
						),
					[`bt:lib:${id}:words`],
				);
				const [deck] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), frame.evaluate(() => parent.postMessage({ type: "export-words", format: "apkg" }, "*"))]);
				assert.match(deck.suggestedFilename(), /words\.apkg$/);
				assert.ok(unzip(await readFile(await deck.path())).size > 0, "an .apkg is a zip");
				// the same chapters as a PDF, from the reader's own list (no print dialog: Firefox stops the page for it)
				const script = await readFile(join(root, "src/print.js"), "utf8");
				await page.route("**/print.js", (route) => route.fulfill({ contentType: "text/javascript", body: script.replace("\t\tprint();\n", "") }));
				await frame.evaluate(() => document.querySelector("#bt-dl-menu [data-chapters]").click());
				await frame.selectOption("#bt-chap select", { label: "PDF, side by side" });
				await frame.evaluate(() => document.querySelector("#bt-chap [data-go]").click());
				const printed = page.frameLocator("iframe.print-frame");
				await printed.locator("table.pair").first().waitFor({ state: "attached", timeout: 60_000 });
				assert.equal(await printed.locator("section.print-chapter").count(), 1, "one chapter ticked, one printed");
				await page.evaluate(() => document.querySelector("iframe.print-frame")?.remove());
				await page.frameLocator("#reader-frame").locator("#bt-back").click();
				await page.waitForSelector("#reader", { state: "hidden" });
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("My books: Read · Download ▾ · Share · Take apart · Delete, and the words and highlights kept", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await openBook(page, BILINGUAL);
				await pick(page, "deliver");
				await page.waitForSelector("#book-list li.book");
				const id = await page.locator("#book-list li.book").getAttribute("data-id");
				await page.evaluate(
					([words, hl]) => {
						localStorage.setItem(words, JSON.stringify([{ word: "rêverie", lang: "fr", def: "daydream", tr: "", ctx: "", sentence: "Une longue rêverie.", pub: "A long daydream.", book: "Madame Bovary", chapter: "II", at: "p3", t: 1 }]));
						localStorage.setItem(hl, JSON.stringify([{ id: "h1", at: "p3", side: "src", start: 0, end: 4, text: "Nous étions", note: "the start", chapter: "I", t: 1 }]));
					},
					[`bt:lib:${id}:words`, `bt:lib:${id}:hl`],
				);
				await page.reload();
				const card = page.locator("#book-list li.book").first();
				await card.waitFor();
				const buttons = await card.locator(".actions > button, .actions > details > summary").evaluateAll((b) => b.map((x) => x.textContent.replace(/\s+/g, " ").trim()));
				assert.deepEqual(buttons, ["Read", "Download ▾", "Share", "Take apart", "Words (1) ▾", "Highlights (1) ▾", "Delete"]);
				await card.scrollIntoViewIfNeeded();
				await shot(page, problems, `${size}-books-notes`);
				// words as CSV, and as an Anki deck
				const csv = await menuDownload(page, card, "Words", "CSV");
				assert.match(csv.name, /words\.csv$/);
				assert.match(csv.bytes.toString("utf8"), /rêverie/);
				const apkg = await menuDownload(page, card, "Words", "Anki");
				assert.match(apkg.name, /words\.apkg$/);
				assert.ok(unzip(apkg.bytes).size > 0, "an .apkg is a zip");
				const md = await menuDownload(page, card, "Highlights", "Markdown");
				assert.match(md.name, /highlights\.md$/);
				assert.match(md.bytes.toString("utf8"), /Nous étions/);
				// Take apart: back to the card with that choice
				await card.locator('button:has-text("Take apart")').click();
				await page.waitForFunction(() => document.querySelector('input[name="do"][value="apart"]')?.checked);
				assert.equal(await page.locator("#apart").isVisible(), true);
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("PDF of an opened bilingual book: every style, one chapter", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await page.addInitScript(() => { window.print = () => {}; });
				await page.reload();
				await openBook(page, BILINGUAL);
				await pick(page, "deliver");
				const menu = page.locator("#deliver details.menu").first();
				await menu.locator("summary").click();
				await menu.locator(".menu-group").first().waitFor();
				assert.deepEqual(await menu.locator(".menu-group").allTextContents(), ["EPUB", "PDF", "Other"]);
				await menu.locator(".menu-chapters").click();
				await menu.locator('.menu-chapter-list button:has-text("None")').click();
				await menu.locator('.menu-chapter-list input[value="2"]').check();
				const box = await menu.locator(".menu-list").boundingBox();
				assert.ok(box.y >= 0, "the open menu stays on screen");
				await menu.locator("summary").click();
				for (const [format, translations, pairs] of [["pdf", true, false], ["pdf-side", true, true], ["pdf-translation", false, false]]) {
					await page.evaluate(() => document.querySelector("iframe.print-frame")?.remove());
					await menu.locator("summary").click();
					await menu.locator(`[data-format="${format}"]`).click();
					const pages = page.frameLocator("iframe.print-frame");
					await pages.locator("section.print-chapter").first().waitFor({ state: "attached", timeout: 60_000 });
					assert.equal((await pages.locator(".bitextual-inline-translation").count()) > 0, translations, `${format}: translations`);
					assert.equal((await pages.locator("table.pair").count()) > 0, pairs, `${format}: columns`);
					assert.equal(await pages.locator(".print-contents").count(), 0, `${format}: no contents page for one chapter`);
					assert.match(await pages.locator("style").first().textContent(), /@top-center/, `${format}: the book is named`);
				}
				await page.evaluate(() => document.querySelector("iframe.print-frame")?.remove());
				await menu.locator("summary").click();
				if (!(await menu.locator('.menu-chapter-list input[value="3"]').isVisible())) await menu.locator(".menu-chapters").click();
				await menu.locator('.menu-chapter-list input[value="3"]').check();
				await menu.locator('[data-format="pdf"]').click();
				const contents = page.frameLocator("iframe.print-frame").locator(".print-contents");
				await contents.waitFor({ state: "attached", timeout: 60_000 });
				assert.doesNotMatch(await contents.innerText(), /Chapter \d/, "the book's own chapter names");
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});

		test("links in a finished book leave the list; the button is for what's listed now", async () => {
			const { context, page, problems } = await fresh(size);
			try {
				for (const name of ["one", "two"]) {
					await context.route(`https://${name}.example.org/**`, (route) =>
						route.fulfill({ contentType: "text/html", headers: { "access-control-allow-origin": "*" }, body: `<!doctype html><title>Page ${name}</title><article><h1>Page ${name}</h1>${`<p>A paragraph about ${name}, long enough to count as the text of an article on this page.</p>`.repeat(12)}</article>` }),
					);
				}
				const add = async (name) => {
					await page.fill("#links", `https://${name}.example.org/a`);
					await page.click("#add-links");
					await page.locator("#queue li.ok", { hasText: `Page ${name}` }).waitFor({ timeout: 30_000 });
				};
				await add("one");
				await page.click("#make");
				await page.locator("#result", { hasText: "Saved to My books" }).waitFor({ timeout: 60_000 });
				assert.equal(await page.locator("#queue li").count(), 0);
				await add("two");
				assert.equal(await page.locator("#queue li").count(), 1);
				assert.equal(await page.locator("#make").textContent(), "Make it");
				await page.click("#make");
				await page.locator("#result", { hasText: "Page two" }).waitFor({ timeout: 60_000 });
				await page.locator("#result-used button").click();
				assert.equal(await page.locator("#queue li").count(), 1);
				assert.equal(await page.locator("#make").textContent(), "Make it again");
				await page.locator("#queue li .x").click();
				await add("one");
				assert.equal(await page.locator("#make").textContent(), "Make it");
				assert.deepEqual(problems.filter((p) => /pageerror|CSP/.test(p)), []);
			} finally {
				await context.close();
			}
		});

		test("the links queue: rows can be reordered (drag, or Alt+arrow) and removed", async () => {
			const { context, page, problems, calls } = await fresh(size);
			try {
				await page.fill("#links", "https://one.example.org/a\nhttps://two.example.org/b\nhttps://three.example.org/c");
				await page.click("#add-links");
				await page.waitForFunction(() => document.querySelectorAll("#queue li:not(.busy)").length === 3, null, { timeout: 30_000 });
				const order = () => page.locator("#queue li").evaluateAll((items) => items.map((li) => new URL(li.dataset.url).hostname.split(".")[0]));
				assert.deepEqual(await order(), ["one", "two", "three"]);
				assert.deepEqual(await shownChoices(page), ["book", "book-translate"]);
				assert.equal(await page.locator('input[name="do"][value="book"]').isChecked(), true, "Make a book, to begin with");
				await page.locator("#queue li .grip").first().focus();
				await page.keyboard.press("Alt+ArrowDown");
				assert.deepEqual(await order(), ["two", "one", "three"]);
				// drag the last row to the top (the whole list in view first: phones scroll)
				await page.locator("#queue").evaluate((list) => list.scrollIntoView({ block: "center" }));
				const grip = await page.locator("#queue li .grip").nth(2).boundingBox();
				const first = await page.locator("#queue li").first().boundingBox();
				await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
				await page.mouse.down();
				await page.mouse.move(grip.x + grip.width / 2, first.y + 4, { steps: 8 });
				await page.mouse.move(grip.x + grip.width / 2, first.y + 2, { steps: 4 });
				await page.mouse.up();
				for (let i = 0; i < 20 && (await order()).join() !== "three,two,one"; i++) await page.waitForTimeout(100);
				assert.deepEqual(await order(), ["three", "two", "one"]);
				await page.locator("#queue li .x").first().click();
				assert.deepEqual(await order(), ["two", "one"]);
				clean(problems, calls);
			} finally {
				await context.close();
			}
		});
	});
}

async function menuDownload(page, card, menu, label) {
	await card.locator(`details.menu > summary:has-text("${menu}")`).click();
	const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), card.locator(`details.menu[open] .menu-list button:has-text("${label}")`).click()]);
	return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}
