// Returns the n most recently updated notes, newest first.
export function recent(notes, n = 5) {
  return [...notes].sort((a, b) => a.updated < b.updated).slice(0, n);
}
