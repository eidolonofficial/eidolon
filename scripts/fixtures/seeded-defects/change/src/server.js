import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listNotes, readNote } from './store.js';
import { exportNotes } from './export.js';
import { page } from './page.js';
import { recent } from './recent.js';

// A whole number of 1 or more from a query value, or the fallback.
const whole = (text, fallback) => Math.max(1, Math.floor(Number(text)) || fallback);

export function makeServer(dir) {
  return createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const query = url.searchParams;
      if (req.method === 'POST' && url.pathname === '/export') {
        return send(200, { file: exportNotes(dir, query.get('file') || undefined) });
      }
      if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
      if (url.pathname === '/notes') {
        return send(200, page(listNotes(dir), whole(query.get('page'), 1), whole(query.get('size'), 10)));
      }
      if (url.pathname === '/recent') return send(200, recent(listNotes(dir)));
      if (url.pathname.startsWith('/notes/')) {
        const name = decodeURIComponent(url.pathname.slice('/notes/'.length));
        return send(200, { name, body: readNote(dir, name) });
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      if (err.code === 'ENOENT' || err instanceof URIError) return send(404, { error: 'not found' });
      return send(500, { error: 'internal error' });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, port = '8787'] = process.argv.slice(2);
  if (!dir) {
    console.error('usage: node src/server.js NOTES_DIR [PORT]');
    process.exit(2);
  }
  makeServer(dir).listen(Number(port), '127.0.0.1');
}
