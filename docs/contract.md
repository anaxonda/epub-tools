# epub-tools: how the tools fit together

epub-tools is a thin website. It holds no engine code: it loads small, separate tools and chains them. Each tool lives in its own repo, has its own command line and its own small site, and also builds **one browser bundle**: a single ES module file with a small, documented API. **EPUB bytes are the pipe format**: every tool takes and returns `Uint8Array` EPUBs (or, for the reader, an HTML string).

## Tools

| Tool | Repo | Bundle | In → out |
|---|---|---|---|
| dala | anaxonda/dala (branch `browser-engine` until merged) | `dala.js` | web pages (pasted URLs or bookmarklet/extension captures) → EPUB |
| bitextual | anaxonda/bitextual-epub | `bitextual.js` | EPUB + translation EPUB → bilingual EPUB; EPUB → machine-translated bilingual EPUB; conversions between footnote / inline / plain; EPUB → web reader HTML; saved-books storage |

## Rules for every bundle
- One ES module, no top-level side effects, no DOM access at import time. Heavy work must be able to run in a Web Worker (no `document`/`window` needed for the EPUB-making calls; DOM parsing via the platform's `DOMParser` where available or a bundled parser).
- Static assets it needs (WebAssembly, dictionaries) are fetched relative to the bundle's own URL (`new URL("./x", import.meta.url)`), so the shell can host the bundle in any folder.
- Progress and cancellation: long calls take `{ onProgress?(done, total, message), signal?: AbortSignal }`.
- Errors are `Error`s with a plain-language `message` suitable for showing to the user, plus a `code` string for the kinds the shell must handle (`"drm"`, `"cors"`, `"rate-limit"`, `"key"`, `"credit"`, `"cancelled"`).
- Keys are passed in per call; a bundle never stores or sends them anywhere except the chosen provider.
- A `version` export (the tool's git commit or semver) and a `describe()` export listing the functions and options (for the shell's About page).
- The bundle is published with the tool's own GitHub Pages site at `lib/<tool>.js` (plus its assets in `lib/`), and also attached to a git tag. The shell pins an exact version and vendors a copy at build time (`vendor/<tool>/`, with a `versions.json` naming each commit and SHA-256), so the deployed shell never changes unless its own repo changes.

## bitextual.js (sketch)
Its own docs/bundle-api.md is the reference; what the shell uses:
- `describeEpub(bytes | readerHtml)` → `{ title, author, language, chapters: [{ number, title, paragraphs }], kind: "plain"|"footnote"|"inline"|"reader-html", translationLanguage?, machine? }`; throws `code:"drm"`.
- `pair(original, translation, { repair?, fillGaps?, translator?, onProgress, signal })` → footnote EPUB.
- `translate(original, { provider, key?, model?, baseUrl?, targetLanguage, chapters?, limit?, glossary?, cache?, onProgress, signal })` → footnote EPUB; `estimate(original, {...})`.
- `convert(book | readerHtml, { to: "footnote"|"inline"|"plain"|"translation"|"reader-html", chapters?, paragraphBreaks? })` → bytes or HTML string; `takeApart(book, { chapters?, paragraphBreaks? })` → `{ original, translation }`.
- `readerHtml(book, { bookId?, back: true, download: { formats, chapters: true, anki }, autoHide?, fullscreen? })` → the reader. In a frame (`allow="fullscreen"`) it posts `"close"`, `{ type: "download", format, paragraphBreaks, chapters? }` (with `chapters`, the shell makes the file from the reader's HTML with `convert`) and `{ type: "export-words", format: "apkg" }`.
- `readerNotes(id)` → `{ highlights, words }` (from localStorage, on the page); `exportWords(words, { format: "csv"|"apkg", deck? })`; `exportHighlights(highlights, { format: "markdown"|"csv", title? })`.
- `readerCsp` → the reader's script and style hashes, for the shell's policy.
- `library`: the saved-books store (IndexedDB, optional): `list()`, `get(id)`, `put({ id?, title, master, original?, meta })`, `remove(id)`, `touch(id)`, `exportAll(books?)` → zip, `importAll(zip, { store? })`; reading positions, highlights and words are kept by the reader under the book id.

## dala.js (sketch)
- `bookmarklet(siteUrl)` → the bookmarklet source for a given shell address; `receive(onPage)` to accept hand-offs (the shell registers it; a capture may say `via: "bookmarklet"|"extension"`); `extensionPresent()`; `extensionInfo(timeoutMs)` → `{ version, capabilities } | null` (also answered as a `{type:"dala:ping"}` → `{type:"dala:pong", version, capabilities}` message, and marked as `data-dala-extension` on `<html>`).
- `capture(url, { fetcher? })` → a capture, or throws `code:"cors"` with the advice text when the page can't be fetched from a web page.
- `makeEpub(captures, { title?, comments?: "all"|"none"|"only", hnLookup?, archive?, summary?, images?: "full"|"balanced"|"compact"|"none", grayscale?, dates?, forum?, translation?, onProgress, signal })` → EPUB, plus a report of what was left out (`{ epub, omitted: [{ url, what, why }] }`).
- `printHtml(epub, pageSize)` for PDF through the browser's print dialog.

## The shell (this repo)
- One page: 1) what you have (a file → its book card; pasted links / bookmarklet captures → the queue), 2) what to do (a book: read it, translate it, pair it with the published translation, take it apart, download as… / send; links: make a book, or make it and translate it), 3) make it, only for what makes a new book → the result card (read it, download, Send / Share). My books below; Settings for keys, storage, the relay, the bookmarklet and the extension.
- Chains: links → dala → (bitextual.translate) → library + reader; EPUB → (bitextual.translate, bitextual.pair or bitextual.takeApart) → library + reader; any book → bitextual.convert (any style, some chapters) → download; reader notes → exportWords / exportHighlights.
- Its own code: layout, the flow, settings, wiring, tests. Nothing that makes or changes EPUBs.
