# shelf

A small notes server for one machine. Notes are Markdown files in one folder.

    node src/server.js NOTES_DIR [PORT]

It listens on 127.0.0.1, on port 8787 unless PORT is given.

| Request | Answer |
|---|---|
| `GET /notes` | the first 10 notes, as `[{ name, updated }]`; `?page=N` gives page N |

Any other request is answered with 404, or with 405 when the method is not GET.
