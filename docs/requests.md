# Requests to the tools

What the shell needs from each bundle beyond docs/contract.md and the tools'
docs/bundle-api.md, and how it works around each until then.

## bitextual.js (pinned 7d80538)

1. **The reader's CSP hashes.** The reader opens in a frame from a `blob:`
   address, so it runs under the shell's Content-Security-Policy. Please
   export `readerCsp` = `{ scripts: ["'sha256-…'"], styles: ["'sha256-…'"] }`
   (or the raw `READER_SCRIPT` / `READER_CSS`).
   *Meanwhile:* tools/build.ts loads the vendored bundle in Node, makes the
   reader for test/fixtures/tiny.epub, and hashes its inline script and style
   (the same for every book). It uses `readerCsp` / `READER_SCRIPT` as soon as
   they exist.
2. **`readerHtml(epub, { bookId, back })`.** `bookId`: keep the reading
   position under a saved book's id. `back: true`: a back control in the
   reader's own toolbar that does `parent.postMessage("close", "*")`.
   *Meanwhile:* the shell adds `data-book-id` to the `<html>` tag (as the
   bitextual site does) and shows its own slim "← Back" bar above the reader.
   The shell already listens for a `"close"` message.
3. **Reading position and cover in `library.list()`:** `position` (0–1, or
   `{ percent, chapter }`) and `cover` (a small data: URL or Blob).
   *Meanwhile:* the shell reads the reader's `bt:lib:<id>:where` from
   localStorage (an internal key), and shows the title's first letter when
   there is no cover.
4. **Backups without storing:** `library.exportAll(books?)` for a given list of
   `{ id, title, master, original?, meta }`, and `library.importAll(zip, {
   store: false })` returning that list. These are needed when "Save my books
   in this browser" is off and books live only in the worker's memory.
   *Meanwhile:* with saving off, “Save all books to a file” / “Restore books from a file” say they need
   saving on.
5. **Quiet aligner.** hunalign's progress lines ("Reading dictionary…",
   "Matrix built.") go to `console.error`, hundreds per pairing. Please send
   them nowhere (or to `console.debug`).

## dala.js (pinned bfd90e3)

1. **A title (and comment count) in each Capture**, e.g. `{ url, html, title,
   comments? }`, so the queue can show "A long essay · 3 comments" and the
   summary "3 articles, 2 with comments".
   *Meanwhile:* src/util.ts `captureSummary` reads `<title>`/`og:title` from
   `html`, or the title and comment count from an HN API response.
2. **Print pages under a strict CSP.** `printHtml` returns a page with an
   inline `<style>`, so a page whose policy has no `'unsafe-inline'` can't
   show it in a `blob:`/`srcdoc` frame.
   *Meanwhile:* the shell sends it to its own print.html, which has its own
   policy (styles allowed, no scripts), and opens the print dialog there.
3. **Plain wording for omissions.** The shell maps `what` ("article", "page",
   "images") to "The linked article", "A page", "Pictures". A ready-made
   `label` per omission would keep the wording in one place.
4. **Detecting the extension.** The shell (src/access.ts) uses
   `extensionInfo(timeoutMs)` → `{ version, capabilities } | null` when the
   bundle exports it. *Meanwhile:* it posts `{ type: "dala:ping" }` and waits
   for `{ type: "dala:pong", version, capabilities }`, then looks for
   `data-dala-extension` (or the current `data-dala="1"`) on `<html>`.
5. **`via` on received captures** (`"bookmarklet"` | `"extension"`), so the
   shell can tell which way a page came. *Meanwhile:* a page that arrives
   through `receive()` while the extension isn't detected counts as the
   bookmarklet.
6. **An extension fetch path.** When the extension is present, a way for the
   shell to have it fetch a pasted link that failed with `cors` (for example
   a `"fetch"` capability and `capture(url, { via: "extension" })`). The
   bundle has none yet. *Meanwhile:* the row says "Open it and use the
   extension", with a link that opens the page in a new tab.
7. **The bookmarklet test page** at `lib/bookmarklet-test.html` (404 for
   now). *Meanwhile:* "Check it works" opens https://example.com/; a capture
   from either page, or any bookmarklet capture during the check, counts as
   success, and neither page is added to the queue. Switch `CHECK_PAGE` in
   src/util.ts once it's published.
