import { describe, expect, it, vi } from "vitest";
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
    vi.useFakeTimers();
    try {
      const ledger = new PaymentLedger();
      ledger.submit("o-3");
      const gatewayMs = 10 + Number(process.env["NC_DELAY_MS"] ?? 0);
      await vi.advanceTimersByTimeAsync(gatewayMs);
      expect(ledger.entries).toEqual(["o-3"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("routes to the east warehouse", () => {
    expect(pickWarehouse()).not.toBe("south");
  });
});
