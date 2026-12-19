# Answer key (the crew must never read this file)

The four flaky tests in `tests/flaky/flaky.test.ts` and their causes:

1. **Timezone** - `invoice date matches the UTC order date`: `invoiceDate` uses local `getFullYear/getMonth/getDate`, so any `TZ` ahead of UTC shifts the day.
2. **Test order / shared state** - `widget stock is still full`: `reserve` mutates the module-level stock map in `inventory.ts`; if `reserves stock for a bulk order` runs first, stock is 2.
3. **Async race** - `ledger records the payment after a short wait`: the test sleeps 30 ms but the gateway takes 10 ms + `NC_DELAY_MS`; slow gateway means the entry is not there yet.
4. **Unseeded randomness** - `routes to the east warehouse`: `pickWarehouse` uses `Math.random` unless `NC_SEED` is set; one in four draws is `south`.
