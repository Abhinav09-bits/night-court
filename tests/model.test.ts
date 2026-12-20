import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createGeminiProvider, DEFAULT_GEMINI_MODEL, readGeminiKey, resolveModelName } from "../src/model.ts";

describe("model config", () => {
  it("defaults, then env, then --model", () => {
    expect(resolveModelName(undefined, {})).toBe(DEFAULT_GEMINI_MODEL);
    expect(resolveModelName(undefined, { NIGHT_COURT_MODEL: "gemini-2.5-flash" })).toBe("gemini-2.5-flash");
    expect(resolveModelName("gemini:gemini-3.7-flash", { NIGHT_COURT_MODEL: "x" })).toBe("gemini-3.7-flash");
    expect(() => resolveModelName("bad name; rm", {})).toThrow();
  });

  it("reads the key from .env without exposing it in errors", () => {
    const dir = mkdtempSync(join(tmpdir(), "nc-env-"));
    try {
      writeFileSync(join(dir, ".env"), "GEMINI_API_KEY=abc123\n");
      expect(readGeminiKey(join(dir, ".env"), {})).toBe("abc123");
      expect(() => readGeminiKey(join(dir, "missing"), {})).toThrow(/not set/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds omega's own gemini provider without touching the network", () => {
    const p = createGeminiProvider({ model: "gemini-3.8-flash", apiKey: "k", fetch: (() => Promise.reject(new Error("no network"))) as typeof fetch });
    expect(p.id).toContain("gemini");
  });
});
