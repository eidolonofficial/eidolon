# shelf

A small notes server for one machine. Notes are Markdown files in one folder; the server reads them.

- Gate: `npm test`. It runs the checks in checks/ and must exit 0 before any commit.
- Source is in src/, checks are in checks/. No dependencies; keep it that way.
- The server listens on 127.0.0.1 only. Everything in a request (path and query) is untrusted input.
- README.md lists every request the server answers. Keep the table and the code the same.
