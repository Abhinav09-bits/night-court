import { subtotalCents, taxCents, type LineItem } from "./pricing.ts";

export interface Order {
  id: string;
  createdAt: Date;
  items: LineItem[];
}

export function orderTotalCents(order: Order, taxRate = 0.08): number {
  const sub = subtotalCents(order.items);
  return sub + taxCents(sub, taxRate);
}

/** UTC day label for an order, used on invoices. */
export function invoiceDate(order: Order): string {
  const d = order.createdAt;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function validateOrder(order: Order): string[] {
  const errors: string[] = [];
  if (order.items.length === 0) errors.push("empty order");
  for (const i of order.items) {
    if (i.qty <= 0) errors.push(`bad qty for ${i.sku}`);
  }
  return errors;
}
