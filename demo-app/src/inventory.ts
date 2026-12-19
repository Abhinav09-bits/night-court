// Module-level stock table shared by every caller in the process.
const stock = new Map<string, number>([
  ["widget", 10],
  ["gadget", 5]
]);

export function stockOf(sku: string): number {
  return stock.get(sku) ?? 0;
}

export function reserve(sku: string, qty: number): boolean {
  const have = stockOf(sku);
  if (have < qty) return false;
  stock.set(sku, have - qty);
  return true;
}
