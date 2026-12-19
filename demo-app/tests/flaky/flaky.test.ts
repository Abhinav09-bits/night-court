import { describe, expect, it } from "vitest";
import { invoiceDate, type Order } from "../../src/orders.ts";
import { reserve, stockOf } from "../../src/inventory.ts";
import { PaymentLedger } from "../../src/payments.ts";
import { pickWarehouse } from "../../src/rng.ts";

describe("intentionally flaky", () => {
  it("invoice date matches the UTC order date", () => {
    const order: Order = { id: "o-2", createdAt: new Date("2024-03-10T23:30:00Z"), items: [] };
    expect(invoiceDate(order)).toBe("2024-03-10");
  });

  it("reserves stock for a bulk order", () => {
    expect(reserve("widget", 8)).toBe(true);
  });

  it("widget stock is still full", () => {
    expect(stockOf("widget")).toBe(10);
  });

  it("ledger records the payment after a short wait", async () => {
    const ledger = new PaymentLedger();
    ledger.submit("o-3");
    await new Promise((r) => setTimeout(r, 30));
    expect(ledger.entries).toEqual(["o-3"]);
  });

  it("routes to the east warehouse", () => {
    expect(pickWarehouse()).not.toBe("south");
  });
});
