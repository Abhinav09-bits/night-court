/** Seeded when NC_SEED is set (the crew does this); otherwise Math.random. */
export function makeRng(): () => number {
  const seed = process.env["NC_SEED"];
  if (seed === undefined) return Math.random;
  let a = Number(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickWarehouse(rng: () => number = makeRng()): string {
  const names = ["east", "west", "north", "south"];
  return names[Math.floor(rng() * names.length)] ?? "east";
}
