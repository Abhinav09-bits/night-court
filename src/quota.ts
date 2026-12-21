import type { ModelProvider, ModelRequest, ModelResponse } from "@future-agi/omega-core";
import { atomicWriteJson, readJson } from "./store.ts";

/** A 429 asking for a longer wait than this blocks the model. Shorter waits are left to omega's retry and the backoff. */
export const LONG_RETRY_MS = 2 * 60_000;

export class QuotaBlockedError extends Error {}

/** How long a 429 error asks to wait: Retry-After (omega's retryAfterMs) or Gemini's retryDelay in the body. */
export function askedDelayMs(error: unknown): number | undefined {
  const e = error as { status?: unknown; retryAfterMs?: unknown; message?: unknown } | null;
  const message = typeof e?.message === "string" ? e.message : "";
  if (e?.status !== 429 && !/failed: 429\b/.test(message)) return undefined;
  const asks: number[] = [];
  if (typeof e?.retryAfterMs === "number") asks.push(e.retryAfterMs);
  const m = message.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (m) asks.push(Number(m[1]) * 1000);
  return asks.length > 0 ? Math.max(...asks) : undefined;
}

export interface QuotaGate {
  /** Wall-clock time (ms) until which the model must not be called; undefined if it may be called. */
  blockedUntil(model: string): number | undefined;
  /** Wrap a provider: no request is sent while its model is blocked, and a long 429 blocks it. */
  wrap(inner: ModelProvider, model: string): ModelProvider;
}

export interface QuotaClocks {
  readonly wall?: () => number;
  /** Monotonic milliseconds: the laptop's wall clock can jump. */
  readonly mono?: () => number;
}

/** Blocks are saved in `file`, so a restart or a later run does not spend requests finding out again. */
export function quotaGate(file: string, clocks: QuotaClocks = {}): QuotaGate {
  const wall = clocks.wall ?? (() => Date.now());
  const mono = clocks.mono ?? (() => performance.now());
  // The saved wall-clock end is turned into a monotonic one once per process.
  const ends = new Map<string, { until: string; monoEnd: number }>();
  const saved = (): Record<string, string> => readJson<Record<string, string>>(file) ?? {};

  function blockedUntil(model: string): number | undefined {
    const until = saved()[model];
    if (until === undefined) return undefined;
    let end = ends.get(model);
    if (end?.until !== until) {
      end = { until, monoEnd: mono() + (Date.parse(until) - wall()) };
      ends.set(model, end);
    }
    return mono() < end.monoEnd ? Date.parse(until) : undefined;
  }

  function block(models: readonly string[], ms: number): void {
    const all = saved();
    const until = new Date(wall() + ms).toISOString();
    for (const m of models) all[m] = until;
    atomicWriteJson(file, all);
  }

  function wrap(inner: ModelProvider, model: string): ModelProvider {
    const wrapper = {
      id: inner.id,
      supports: inner.supports,
      ...(inner.capabilities ? { capabilities: inner.capabilities } : {}),
      ...(inner.limits ? { limits: inner.limits } : {}),
      ...(inner.billing ? { billing: inner.billing } : {}),
      ...(inner.requestModel ? { requestModel: inner.requestModel } : {}),
      quotaBlockedUntil: () => blockedUntil(model),
      async generate(request: ModelRequest): Promise<ModelResponse> {
        const until = blockedUntil(model);
        if (until !== undefined) throw new QuotaBlockedError(`quota: ${model} is blocked until ${new Date(until).toISOString()}; not calling it`);
        try {
          return await inner.generate(request);
        } catch (e) {
          const ms = askedDelayMs(e);
          if (ms !== undefined && ms > LONG_RETRY_MS) {
            // Gemini can count one model's requests against another's quota, and names that one in the error.
            const counted = (e as Error).message.match(/"model"\s*:\s*"([A-Za-z0-9._-]+)"/)?.[1];
            block(counted && counted !== model ? [model, counted] : [model], ms);
          }
          throw e;
        }
      }
    };
    return wrapper as ModelProvider;
  }

  return { blockedUntil, wrap };
}
