# Requests to the tools

What the shell needs from each bundle beyond docs/contract.md and the tools'
docs/bundle-api.md, and how it works around each until then.

## bitextual.js (pinned 222da73)

Nothing open. The earlier requests (the reader's CSP hashes, `readerHtml`'s
`bookId` and `back`, position and cover in `library.list()`, backups
without storing, a quiet aligner) are all in the pinned bundle, and the
shell uses them: the reader runs with its own single bar (Back, Download ▾,
full screen) and keeps its place, words and highlights under the book's id.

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
