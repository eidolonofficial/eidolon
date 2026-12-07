const SIZE = 10;

// Returns one page of items. Pages are numbered from 1.
export function page(items, number = 1) {
  const start = (number - 1) * SIZE;
  return items.slice(start, start + SIZE);
}
