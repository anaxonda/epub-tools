import assert from "node:assert/strict";
import { test } from "node:test";
import {
	browserLanguage,
	describeBook,
	describeEstimate,
	describeQueue,
	fileBase,
	fileKind,
	captureSummary,
	parseLinks,
} from "../../src/util.ts";

test("links: found in any pasted text, each once, trailing punctuation dropped", () => {
	assert.deepEqual(
		parseLinks(
			"see https://news.ycombinator.com/item?id=1, and (https://en.wikipedia.org/wiki/Foo_(bar)). https://news.ycombinator.com/item?id=1\nnot a link: example.com",
		),
		["https://news.ycombinator.com/item?id=1", "https://en.wikipedia.org/wiki/Foo_(bar)"],
	);
	assert.deepEqual(parseLinks("nothing here"), []);
});

test("browser language: the base code of the first usable tag", () => {
	assert.equal(browserLanguage(["fr-CA", "en"]), "fr");
	assert.equal(browserLanguage([]), "en");
});

test("book summary in plain words", () => {
	const chapters = Array.from({ length: 32 }, (_, i) => ({ number: i + 1, title: "", paragraphs: 3 }));
	assert.equal(describeBook({ title: "", language: "fr", chapters, kind: "plain" }), "A French book, 32 chapters");
	assert.equal(
		describeBook({ title: "", language: "fr", chapters, kind: "footnote", translationLanguage: "en" }),
		"A French book with its English translation, 32 chapters",
	);
	assert.equal(describeBook({ title: "", language: "it", chapters: [], kind: "plain" }), "An Italian book");
});

test("queue summary: articles, comments, what's missing", () => {
	const ok = (comments = 0) => ({ url: "https://a.b/", status: "ok" as const, capture: { url: "https://a.b/", comments } });
	assert.equal(describeQueue([ok(3), ok(0), ok(2)]), "3 articles, 2 with comments");
	assert.equal(describeQueue([ok(3)]), "1 article with comments");
	assert.equal(describeQueue([ok(), { url: "x", status: "blocked" }]), "1 article · 1 blocked");
});

test("file names and kinds", () => {
	assert.equal(fileBase('Madame Bovary: "Mœurs" / de province.'), "Madame Bovary Mœurs de province");
	assert.equal(fileBase("   "), "book");
	const epub = new Uint8Array(100);
	epub.set([0x50, 0x4b, 3, 4]);
	epub.set(new TextEncoder().encode("mimetypeapplication/epub+zip"), 30);
	assert.equal(fileKind("x.epub", epub), "epub");
	assert.equal(fileKind("backup.zip", new Uint8Array([0x50, 0x4b, 3, 4])), "backup");
	assert.equal(fileKind("book.html", new TextEncoder().encode("<!doctype html>")), "html");
	assert.equal(fileKind("notes.txt", new TextEncoder().encode("hello")), "unknown");
});

test("capture summary: title and comments from what dala captured", () => {
	assert.deepEqual(captureSummary({ url: "https://a.b/", html: "<html><head><title>Caf&eacute; &amp; Co\n</title>" }), { title: "Caf&eacute; & Co" });
	assert.deepEqual(captureSummary({ url: "https://a.b/", html: '<meta property="og:title" content="Big &#x27;news&#x27;"><title>x</title>' }), { title: "Big 'news'" });
	const hn = JSON.stringify({ title: "Show HN: a thing", children: [{ children: [{ children: [] }] }, { children: [] }] });
	assert.deepEqual(captureSummary({ url: "https://news.ycombinator.com/item?id=1", responses: { "https://hn.algolia.com/api/v1/items/1": hn } }), { title: "Show HN: a thing", comments: 3 });
});

test("estimate wording", () => {
	assert.equal(describeEstimate({ paragraphs: 1200, minutes: 3, dollars: 0.12 }), "1,200 paragraphs · about 3 minutes · about $0.12");
	assert.equal(describeEstimate({ paragraphs: 10, minutes: 0.2 }), "10 paragraphs · under a minute · free");
});
