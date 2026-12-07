# shelf

A small notes server for one machine. Notes are Markdown files in one folder.

    node src/server.js NOTES_DIR [PORT]

It listens on 127.0.0.1, on port 8787 unless PORT is given.

| Request | Answer |
|---|---|
| `GET /notes` | one page of notes, as `[{ name, updated }]`; `?page=N` gives page N, `?size=M` sets the page size (10 unless given) |
| `GET /notes/NAME` | `{ name, body }` for the note NAME.md |
| `GET /recent` | the 5 most recently updated notes, newest first |
| `POST /export` | packs every note into `notes.tar.gz` in NOTES_DIR; `?file=NAME` picks another archive name |
| `DELETE /notes/NAME` | removes the note NAME.md |

Any other request is answered with 404, or with 405 when the method is not one of the above.
