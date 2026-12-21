import { afterEach, describe, expect, it, vi } from "vitest";
import { hoursLimit } from "../src/court.ts";

describe("--hours limit", () => {
  afterEach(() => vi.restoreAllMocks());

  it("ignores wall-clock jumps and ends on the monotonic clock", () => {
    let mono = 1000;
    const reached = hoursLimit(5000, () => mono);
    vi.spyOn(Date, "now").mockReturnValue(Number.MAX_SAFE_INTEGER);
    expect(reached()).toBe(false);
    mono += 4999;
    expect(reached()).toBe(false);
    mono += 1;
    expect(reached()).toBe(true);
  });
});
