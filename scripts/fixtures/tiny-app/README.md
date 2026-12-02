# tiny-app

Fixture for scripts/live-e2e.mjs, the smallest project a build can be proven on.
It has one pure function, src/slug.js, with a real defect, and three checks in checks/ of which exactly one fails because of it.
Do not fix the defect here: the live proof copies this folder and expects a build to make the failing check pass.
The folder is named checks/ and the file *.check.mjs so that neither a bare `node --test` nor the repository's test globs run it.
