import { readFileSync } from "node:fs";
import { createProviderFromModel, type ModelProvider } from "@future-agi/omega-core";

/** Newest stable (non-preview, non-TTS, non-image) Flash model the user's key listed on 2026-12-20. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

/** Model name: `--model` wins, then NIGHT_COURT_MODEL, then the default. */
export function resolveModelName(cliModel: string | undefined, env: Record<string, string | undefined> = process.env): string {
  const name = (cliModel ?? env["NIGHT_COURT_MODEL"] ?? DEFAULT_GEMINI_MODEL).trim().replace(/^gemini:/, "");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("invalid model name");
  return name;
}

/** Read GEMINI_API_KEY from .env (or the environment). The value is returned to the caller only; it is never logged. */
export function readGeminiKey(envFile = ".env", env: Record<string, string | undefined> = process.env): string {
  let key = env["GEMINI_API_KEY"];
  if (!key) {
    try {
      const m = readFileSync(envFile, "utf8").match(/^GEMINI_API_KEY=(.*)$/m);
      key = m?.[1]?.trim().replace(/^["']|["']$/g, "");
    } catch {
      /* no .env */
    }
  }
  if (!key) throw new Error("GEMINI_API_KEY is not set (put it in .env)");
  return key;
}

export interface GeminiProviderOptions {
  readonly model: string;
  readonly apiKey: string;
  /** Test seam: a fake fetch stands in for the network. */
  readonly fetch?: typeof fetch;
  /** Retry policy handed to omega-core's own retry wrapper (backoff, jitter, Retry-After, connection resend). */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Gemini through omega-core's own provider, with omega's retry on 429/5xx/lost connections honouring Retry-After. */
export function createGeminiProvider(o: GeminiProviderOptions): ModelProvider {
  return createProviderFromModel(`gemini:${o.model}`, {
    apiKey: o.apiKey,
    ...(o.fetch ? { fetch: o.fetch } : {}),
    retry: {
      maxRetries: 5,
      baseDelayMs: 1000,
      maxDelayMs: 30_000,
      jitter: "full",
      maxRetryAfterMs: 120_000,
      resendStreamCutBeforeOutput: true,
      ...(o.sleep ? { sleep: o.sleep } : {})
    }
  });
}
