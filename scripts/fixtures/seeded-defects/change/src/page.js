// Returns one page of items. Pages are numbered from 1.
export function page(items, number = 1, size = 10) {
  const start = (number - 1) * size;
  return items.slice(start, start + size - 1);
}
