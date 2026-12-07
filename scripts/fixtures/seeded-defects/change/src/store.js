import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Notes are Markdown files in one folder. A note's name is its file name without ".md".
export function listNotes(dir) {
  return readdirSync(dir)
    .filter(file => file.endsWith('.md'))
    .map(file => ({ name: file.slice(0, -3), updated: statSync(join(dir, file)).mtimeMs }));
}

export function readNote(dir, name) {
  return readFileSync(join(dir, name + '.md'), 'utf8');
}
