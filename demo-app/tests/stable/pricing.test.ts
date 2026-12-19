import { describe, expect, it } from "vitest";
import { applyDiscount, formatMoney, subtotalCents, taxCents } from "../../src/pricing.ts";

describe("pricing", () => {
  it("sums line items", () => {
    expect(subtotalCents([{ sku: "a", unitCents: 250, qty: 3 }, { sku: "b", unitCents: 100, qty: 1 }])).toBe(850);
  });
  it("applies a percentage discount", () => {
    expect(applyDiscount(1000, 15)).toBe(850);
  });
  it("rejects out-of-range discounts", () => {
    expect(() => applyDiscount(1000, 120)).toThrow(RangeError);
  });
  it("computes tax", () => {
    expect(taxCents(1000, 0.08)).toBe(80);
  });
  it("formats money", () => {
    expect(formatMoney(1234)).toBe("$12.34");
  });
});
