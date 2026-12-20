# Requests to the tools

What the shell needs from each bundle beyond docs/contract.md, and how it
works around each until then. Newest first within each tool.

## bitextual.js

1. **The reader's CSP hashes.** The reader opens in a frame from a `blob:`
   address, so it runs under the shell's Content-Security-Policy. Export
   `readerCsp` = `{ scripts: ["'sha256-…'"], styles: ["'sha256-…'"] }` (or the
   raw `READER_SCRIPT` / `READER_CSS` strings), importable in Node at build
   time. *Meanwhile:* tools/build.ts looks for `readerCsp`, `readerAssets`, or
   `READER_SCRIPT`/`READER_CSS`, and warns if none is there.
2. **`readerHtml(epub, { id, back })`.** `id`: the saved book's id, so the
   reader keeps the reading position under it. `back: true`: show a back
   control in the reader's own bar that does `parent.postMessage("close", "*")`.
   *Meanwhile:* the shell's overlay has its own "← Back" bar.
3. **Reading position in `library.list()`** entries (`position`: 0–1) and a
   cover (`cover`: data: URL or Blob) for the My books cards. *Meanwhile:*
   shown only when present; else the title's first letter.
4. **Backups without storing them:** `library.exportAll(books?)` taking a list
   of `{ id, title, master, original?, meta }`, and `library.importAll(zip, {
   store: false })` returning that list. Needed when "Save my books in this
   browser" is off (books then live only in the shell's worker memory).
   *Meanwhile:* with saving off, Download all / Open backup say they need
   saving on.
