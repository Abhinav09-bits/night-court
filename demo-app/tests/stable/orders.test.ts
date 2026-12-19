import { describe, expect, it } from "vitest";
import { orderTotalCents, validateOrder, type Order } from "../../src/orders.ts";

const order: Order = {
  id: "o-1",
  createdAt: new Date(2024, 5, 15, 12, 0, 0),
  items: [{ sku: "widget", unitCents: 1000, qty: 2 }]
};

describe("orders", () => {
  it("totals with tax", () => {
    expect(orderTotalCents(order)).toBe(2160);
  });
  it("flags empty orders", () => {
    expect(validateOrder({ ...order, items: [] })).toEqual(["empty order"]);
  });
});
