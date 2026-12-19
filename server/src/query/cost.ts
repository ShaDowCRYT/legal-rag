import type { Env } from "../config/env.js";
import { isPeakTime, type PeakWindow } from "../config/peakHours.js";

// Cost of one answer-model call, in US dollars.
//
//   cost = ( cache-miss input tokens x input price
//          + cache-hit  input tokens x cache-hit price
//          + completion tokens       x output price ) / 1,000,000
//
// Prices are per 1 million tokens, from env, PEAK or OFF-PEAK depending on the
// time of the request (PRICE_PEAK_HOURS_UTC, weekdays only). A call that never
// happened (threshold refusal) costs 0.

export type PriceSet = { inputPerMtok: number; cacheHitPerMtok: number; outputPerMtok: number };
export type Prices = { peak: PriceSet; offpeak: PriceSet; peakWindows: PeakWindow[] };

export type TokenUsage = { cacheMissTokens: number; cacheHitTokens: number; completionTokens: number };

/** Prices from env, or null if any of the 7 price settings is missing. */
export function pricesFromEnv(env: Env): Prices | null {
  const {
    PRICE_INPUT_PER_MTOK_PEAK: ip, PRICE_INPUT_PER_MTOK_OFFPEAK: io,
    PRICE_CACHE_HIT_PER_MTOK_PEAK: hp, PRICE_CACHE_HIT_PER_MTOK_OFFPEAK: ho,
    PRICE_OUTPUT_PER_MTOK_PEAK: op, PRICE_OUTPUT_PER_MTOK_OFFPEAK: oo,
    PRICE_PEAK_HOURS_UTC: windows,
  } = env;
  if ([ip, io, hp, ho, op, oo].some((v) => v === undefined) || windows === undefined) return null;
  return {
    peak: { inputPerMtok: ip!, cacheHitPerMtok: hp!, outputPerMtok: op! },
    offpeak: { inputPerMtok: io!, cacheHitPerMtok: ho!, outputPerMtok: oo! },
    peakWindows: windows,
  };
}

export function isPeak(at: Date, prices: Prices | null, fallbackWindows: PeakWindow[] = []): boolean {
  return isPeakTime(at, prices?.peakWindows ?? fallbackWindows);
}

/** Cost in USD for the given usage at the given price set. */
export function costUsd(usage: TokenUsage, price: PriceSet): number {
  return (
    (usage.cacheMissTokens * price.inputPerMtok +
      usage.cacheHitTokens * price.cacheHitPerMtok +
      usage.completionTokens * price.outputPerMtok) /
    1_000_000
  );
}

/** Cost of a call made at `at`: chooses the peak or off-peak prices. */
export function costAt(usage: TokenUsage, at: Date, prices: Prices): { cost: number; peak: boolean } {
  const peak = isPeakTime(at, prices.peakWindows);
  return { cost: costUsd(usage, peak ? prices.peak : prices.offpeak), peak };
}
