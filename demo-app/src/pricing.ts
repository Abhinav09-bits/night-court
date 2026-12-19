export interface LineItem {
  sku: string;
  unitCents: number;
  qty: number;
}

export function subtotalCents(items: readonly LineItem[]): number {
  return items.reduce((sum, i) => sum + i.unitCents * i.qty, 0);
}

export function applyDiscount(cents: number, percent: number): number {
  if (percent < 0 || percent > 100) throw new RangeError("percent must be 0-100");
  return Math.round(cents * (1 - percent / 100));
}

export function taxCents(cents: number, rate: number): number {
  return Math.round(cents * rate);
}

export function formatMoney(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
