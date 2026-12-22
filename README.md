# epub-tools

One web page for books and web pages: open an EPUB or paste a few links, then read it in the browser, add a translation (or take one out), download it in the style your e-reader likes, or send it to your Kindle, Kobo or phone. Everything happens in your browser and nothing is uploaded.

**Site:** https://anaxonda.github.io/epub-tools/

**Example:** [*Candide*, French with the published English translation](https://anaxonda.github.io/bitextual-epub/examples/candide.html), in bitextual's web reader. The page links its examples under the intro (`ul.examples` in src/index.html; add more there).

1. **What do you have?** Drop an EPUB (plain or bilingual), a reader page (.html) or a My books backup (.zip), or paste links to articles and discussions. A book shows as a **card** (title, author, language, chapters, size; "French + English" for a bilingual book). Nothing opens yet. Links go into a **queue** (✓ / ⚠ per page, the relay for blocked ones, drag a row by its ⋮⋮ grip or Alt+↑/↓ to reorder, × to remove). Pages that block other sites can come in through dala's bookmarklet or browser extension.
2. **What do you want to do?** For a book:
   - **Read it** opens the reader right away.
   - **Translate it**: Into, With (free with Google Translate, or a language model through OpenRouter, OpenAI or a model on your computer), original and translation or the translation only, Chapters, Try a few paragraphs.
   - **Pair with the published translation**: choose that EPUB; Chapters; fill gaps with a language model.
   - **Take it apart** (a bilingual book): the original only, the translation only, or both as two books; Chapters.
   - **Download as… / Send**: every format (with Chapters in the menu) and Send / Share…, with no Make step.

   For links: **Make a book** or **Make it and translate it**, with the Options (comments, Archive.org, pictures, one book per page…).

   Choosing anything for a book keeps it in **My books** (once; the same file opened again isn't saved twice), so its choices are there later.
3. **Make it** appears only for what makes a new book (translate, pair, take apart, links). The result card shows ✓ the title, chapters and size, with **Read it**, **Download ▾** and **Send / Share…**; it's saved in My books.

**Download as…** is the same everywhere (the book card, the result, the reader, My books): EPUB with the translation in popups (footnotes), EPUB with the translation underneath (inline), EPUB of the original only, EPUB of the translation only (a bilingual book; its own language and title), EPUB (a plain book), a web page (.html, the reader), PDF, and the original file when there is one, all of them for **Chapters: All** or the ones ticked.

**The reader** has one bar, its own: ← Back, Download ▾ (all the formats above, and "Only some chapters…", which epub-tools makes from the reader's page), ⛶ full screen; the bar hides while reading. It keeps the reading position, highlights and looked-up words under the book's id in My books, and its looked-up words become an **Anki deck** (.apkg) made here.

**As an app**: the site can be installed (Settings → Install as an app) and opens offline once visited: reading saved books and converting files work without a connection; links, translation and word lookups need one. A new version waits for "Reload". In an iPhone or iPad Home Screen app, files are saved through the share sheet and AI keys are pasted rather than fetched by signing in, because downloads and sign-in redirects are unreliable there. That app has its own library, separate from Safari's.

**Links shared from a phone**: once installed on Android, epub-tools is in the Share menu (not on phones without Google's own Play services, such as with microG: there the browser can only add an icon). On iPhone and iPad a Shortcut does it: *URL Encode* the Shortcut Input, then *Open URLs* with `https://anaxonda.github.io/epub-tools/#add=` followed by the encoded text, with *Show in Share Sheet* on (the steps are in Settings too). Any link of the form `#add=<encoded address>` works, up to 20 addresses at once; what follows the `#` isn't sent to the server. A link goes to the tab that already has a list, if there is one. Only the address is shared, so a page you're logged into still needs the bookmarklet or the extension.

**Light or dark**: the system's, or the choice in Settings. The reader follows it unless it has a theme of its own (Aa).

**My books**: each book has Read · Download ▾ · Share · Translate… (a book without a translation) or Take apart (one with) · Delete (with Undo), plus **Words (n) ▾** (CSV or Anki deck) and **Highlights (n) ▾** (Markdown or CSV) once the reader has kept some.

**Sites that block other websites.** Most news sites and blogs don't let another website read them, so a pasted link to one can't be read directly. By default epub-tools then fetches the public page through dala's **relay**, a small Cloudflare Worker that sees the page's address but none of your logins, and says so the first time (Settings → *Blocked links*: always, ask for each link, or never; or [your own relay](https://github.com/anaxonda/dala/blob/browser-engine/docs/own-relay.md), as the shared one has a daily limit). When the extension is installed it is tried first, and the relay only if it can't read the page. For pages you're logged into, or that refuse the relay, dala's **browser extension** or its **bookmarklet** brings them in. Once links are pasted, step 1 says which one is ready: the extension is detected on the page, and the bookmarklet is remembered when a page arrives through it ("used yesterday"; kept in this browser only while saving is on). With neither, it suggests the one that suits the device: the extension on desktop Chrome, Edge, Brave and Firefox and on Firefox for Android, the bookmarklet on iPhone, iPad, Safari and Chrome for Android. Settings → *Save pages from any site* has both, and **Check it works** for the bookmarklet. Someone who only opens EPUB files never sees any of this.

Books are kept under **My books** in this browser. A switch in Settings turns that off. **Save all books to a file** makes a backup (.zip); **Restore books from a file** (or dropping it in step 1) brings them back, on this or another device.

## The tools it uses

epub-tools has no engine of its own. It chains two small tools. Each one lives in its own repository, has its own command line and site, and publishes one browser bundle:

| Tool | What it does here | Bundle |
|---|---|---|
| [dala](https://github.com/anaxonda/dala) | web pages, HN threads and forums → EPUB; the bookmarklet; print pages for PDF | [`dala.js`](https://anaxonda.github.io/dala/lib/dala.js) |
| [bitextual](https://github.com/anaxonda/bitextual-epub) | book + translation → bilingual EPUB; machine translation; footnote ↔ inline ↔ plain; the web reader; saved books | [`bitextual.js`](https://anaxonda.github.io/bitextual-epub/lib/bitextual.js) |

## How it fits together

**EPUB is the pipe.** Every tool takes and returns EPUB bytes:

```
links ──dala.capture──▶ captures ──dala.makeEpub──▶ EPUB ─┐
file ─────────────────────────────────────────────▶ EPUB ─┤
                                                          ├─ bitextual.translate / bitextual.pair ─▶ bilingual EPUB
                                                          ├─ bitextual.takeApart ─▶ original EPUB + translation EPUB
                                                          └─▶ bitextual.library (My books)
any book ──bitextual.convert {to, chapters}──▶ footnote / inline / plain / translation EPUB, reader .html
         ──bitextual.readerHtml {back, bookId, download}──▶ Read it (its Download ▾ asks the page)
         ──dala.printHtml──▶ PDF (the browser's print dialog)
reader notes ──bitextual.readerNotes──▶ exportWords (CSV, .apkg) / exportHighlights (Markdown, CSV)
```

- `src/main.ts` holds the page: the three steps (what you have, what to do, make it), My books, Settings, Download and Share. `src/worker.ts` is a module Worker. It loads the vendored bundles and runs their calls with progress and cancelling. `src/tools.ts` is the page's side of that worker.
- The shell contains only layout, flow, wiring, settings and tests. It has no code that makes or changes EPUBs.
- The contract between the shell and the tools is in [docs/contract.md](docs/contract.md). Open requests to the tools, with the shell's current workaround for each, are in [docs/requests.md](docs/requests.md).

## Privacy

- epub-tools has no server. Files and books stay in your browser. With **Save my books in this browser** off, nothing is stored, and closing the tab clears everything.
- Pasted links are fetched from their own sites. A page that blocks this can be sent with the bookmarklet or the extension.
- Translation sends text only to the service you choose: Google, OpenRouter, OpenAI or a model on your computer.
- Your API key goes only to its provider. By default the key is kept in memory for this visit. Tick "Remember" to keep it in this browser. "Connect OpenRouter" uses OpenRouter's PKCE sign-in, which returns a key to this page alone.
- A strict Content-Security-Policy allows scripts from the site itself plus the reader's own hashed script. The page can connect only to the providers, Wiktionary, Google's translation endpoint, a model on your computer, and https pages for dala.

## Self-hosting

```sh
npm ci
npm run build      # → dist/: index.html, main.js, worker.js, vendor/…
npm run serve      # http://127.0.0.1:8810/
```

`dist/` is static and can be served from any host. Serve it over https so the bookmarklet works. `.github/workflows/pages.yml` runs the tests and publishes `dist/` to GitHub Pages on every push to `main`.

## Updating a tool

The bundles are vendored into `vendor/<tool>/` and pinned in `tools.json`. `vendor/versions.json` records the repository, commit and SHA-256 of every vendored file. The site changes only when this repository changes, and the build refuses to run if `vendor/` doesn't match `versions.json`.

1. Set the new commit in `tools.json` (`"commit"`). If the tool publishes SHA-256s, update `"sha256"` too.
2. Run `npm run update-tools` (or `node tools/update-tools.ts dala` for one tool). It downloads the files from the tool's Pages site and refuses if the site serves a different commit or a file's checksum differs.
3. Run `npm test`, then commit `tools.json` and `vendor/`.

To vendor from local builds instead, run `node tools/update-tools.ts --from local`. The paths are in `tools.json` under `"local"`, and the commit is recorded with `+local-changes` if the tool's working tree is dirty.

## Tests

```sh
npm test                                  # types, unit tests, build, browser tests (Chromium)
BROWSER=firefox npm run test:browser      # or webkit; SIZES=phone,desktop
```

The browser tests run the built site with the real vendored tools. Each one runs at 390×844 (touch) and 1280×860, with no live network: HN, OpenRouter and the pages are recordings or stubs, and any other request is refused. The tests cover:

- a pasted HN link through to the reader
- a book translated with OpenRouter and downloaded as footnote and inline EPUBs
- a book paired with its published translation (over 1,000 pairs), and the reader's own Download ▾
- opening a book: its card, nothing opens, Read it (the reader's one bar, Back), Download as… from the card
- a bilingual book taken apart (the translation alone, in its language), and a download of some chapters
- the reader's messages: a download of some chapters made from the reader's page, the Anki deck
- My books: saving, reloading, backups and the storage switch; Words and Highlights exports (CSV, .apkg, Markdown); Take apart
- the links queue: reordering and removing rows
- Send / Share
- sites that block other websites: the extension detected (page mark or ping), a bookmarklet hand-off remembered (or not, with saving off), the advice for each device, a blocked link's row, "Check it works", and nothing shown for a file
- the ⓘ notes on the kinds of file

Every test fails on a page error or a CSP violation. The sample books come from bitextual-epub's `packages/test` (`FIXTURES=…`).
