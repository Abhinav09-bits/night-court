/** Simulated payment gateway. NC_DELAY_MS adds latency (the crew varies it). */
export async function authorize(orderId: string): Promise<{ orderId: string; status: "authorized" }> {
  const extra = Number(process.env["NC_DELAY_MS"] ?? 0);
  await new Promise((r) => setTimeout(r, 10 + extra));
  return { orderId, status: "authorized" };
}

export class PaymentLedger {
  readonly entries: string[] = [];
  /** Fire-and-forget: records the authorization when the gateway answers. */
  submit(orderId: string): void {
    void authorize(orderId).then((r) => this.entries.push(r.orderId));
  }
}
