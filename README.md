# Bedside

A warm, offline book reader for iPad. It opens EPUB and PDF files, sets them as proper book pages, and turns them with a paper curl.

**Install:** open https://hircle.github.io/bedside-reader/ in Safari on the iPad, tap Share, then Add to Home Screen.

Books, reading positions and bookmarks are stored only on the iPad. Nothing is uploaded.

## How it fits together

| File | What it does |
| --- | --- |
| `js/epub.js`, `js/pdf.js` | Turn a file into one shared format: blocks of text, headings and pictures |
| `js/layout.js` | Sets the blocks into pages: line breaks, hyphenation, page breaks |
| `js/curl.js` | Draws the pages and the page curl with WebGL |
| `js/reader.js` | Reading position, page drawing, gestures, bookmarks |
| `js/app.js`, `js/ui.js` | Library, menus and settings |
| `js/settings.js` | Colours, saved settings and the change of colours in the evening |
| `js/search.js`, `js/find-sheet.js` | Search, which stops at the page being read unless asked |
| `js/notes.js` | Footnotes that open on the page |
| `js/pace.js` | Learns the reading speed, to show minutes left |
| `js/backup.js` | Saves places, bookmarks and settings to a file and restores them |
| `js/dictionary.js`, `dict/` | Word meanings. `dict/dune.txt` is original and spoiler-free, so please keep it that way |
| `js/db.js` | Storage on the device. The reading place is kept in a small record of its own |

There is no build step. After a change, run `node tools/release.mjs` so installed copies pick it up.

It uses [pdf.js](https://github.com/mozilla/pdf.js), [fflate](https://github.com/101arrowz/fflate), [Hypher](https://github.com/bramstein/hypher) and the fonts Literata, EB Garamond and Atkinson Hyperlegible. Everyday word meanings come from Princeton WordNet. Their licences sit beside them.
