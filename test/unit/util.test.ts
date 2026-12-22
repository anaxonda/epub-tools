import assert from "node:assert/strict";
import { test } from "node:test";
import {
	browserLanguage,
	describeBook,
	describeEstimate,
	describeQueue,
	fileBase,
	fileKind,
	formatSize,
	captureSummary,
	isCheckPage,
	parseLinks,
	recommendedWay,
	sharedText,
	usedAgo,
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

test("the way in for blocked sites, by device", () => {
	const ua = {
		iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
		ipad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
		safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
		chromeAndroid: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
		firefoxAndroid: "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0",
		chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36",
		edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0",
		firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
		chromeIos: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0 Mobile/15E148 Safari/604.1",
	};
	assert.equal(recommendedWay(ua.iphone), "bookmarklet");
	assert.equal(recommendedWay(ua.ipad, 5), "bookmarklet");
	assert.equal(recommendedWay(ua.safari, 0), "bookmarklet");
	assert.equal(recommendedWay(ua.chromeAndroid), "bookmarklet");
	assert.equal(recommendedWay(ua.chromeIos), "bookmarklet");
	assert.equal(recommendedWay(ua.firefoxAndroid), "extension");
	assert.equal(recommendedWay(ua.chrome), "extension");
	assert.equal(recommendedWay(ua.edge), "extension");
	assert.equal(recommendedWay(ua.firefox), "extension");
});

test("when the bookmarklet was last used, in words", () => {
	const now = new Date(2026, 11, 20, 15, 0).getTime();
	const at = (days: number, hour = 9) => new Date(2026, 11, 20 - days, hour, 0).getTime();
	assert.equal(usedAgo(now - 20_000, now), "just now");
	assert.equal(usedAgo(at(0), now), "today");
	assert.equal(usedAgo(at(1, 23), now), "yesterday");
	assert.equal(usedAgo(at(3), now), "3 days ago");
	assert.equal(usedAgo(at(20), now), "2 weeks ago");
	assert.equal(usedAgo(at(100), now), "3 months ago");
	assert.equal(usedAgo(at(400), now), "over a year ago");
});

test("the bookmarklet check pages", () => {
	assert.equal(isCheckPage("https://example.com/"), false);
	assert.equal(isCheckPage("https://anaxonda.github.io/dala/lib/bookmarklet-test.html?x=1"), true);
	assert.equal(isCheckPage("https://example.com/article"), false);
	assert.equal(isCheckPage("not a url"), false);
});

test("sizes in plain units", () => {
	assert.equal(formatSize(700), "1 KB");
	assert.equal(formatSize(715 * 1024), "715 KB");
	assert.equal(formatSize(48 * 1024 * 1024), "48.0 MB");
	assert.equal(formatSize(2 * 1024 ** 3), "2 GB");
	assert.equal(formatSize(2.5 * 1024 ** 3), "2.5 GB");
	assert.equal(formatSize(40 * 1024 ** 3), "40 GB");
});

test("what another app shared: a Shortcut's #add=, or Android's Share menu", () => {
	const site = "https://example.org/epub-tools/";
	const link = "https://news.example/a?b=1&c=2#part";
	assert.equal(sharedText(site), undefined);
	assert.equal(sharedText(`${site}#install`), undefined);
	assert.equal(sharedText(`${site}?capture=1`), undefined);
	assert.equal(sharedText(`${site}#add=${encodeURIComponent(link)}`), link);
	assert.equal(sharedText(`${site}#add=${link}`), link, "not encoded: kept whole");
	assert.equal(sharedText(`${site}#add=100%`), "100%", "not a valid encoding");
	assert.deepEqual(parseLinks(sharedText(`${site}?title=News&text=${encodeURIComponent(`Look: ${link}`)}`) ?? ""), [link]);
	assert.deepEqual(parseLinks(sharedText(`${site}?title=News&text=&url=${encodeURIComponent(link)}`) ?? ""), [link]);
	assert.equal(sharedText(`${site}?text=`), "");
});
