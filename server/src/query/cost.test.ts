import { describe, expect, it } from "vitest";
import { parsePeakHours } from "../config/peakHours.js";
import { costAt, costUsd, type Prices } from "./cost.js";

// The deepseek-flash prices you put in .env (US dollars per 1 million tokens).
const prices: Prices = {
  offpeak: { inputPerMtok: 0.15, cacheHitPerMtok: 0.003, outputPerMtok: 0.6 },
  peak: { inputPerMtok: 0.3, cacheHitPerMtok: 0.006, outputPerMtok: 1.2 },
  peakWindows: parsePeakHours("01:00-04:00,06:00-10:00")!,
};

// 2026-12-16 is a Wednesday; 2026-12-19 is a Saturday.
const WED = (hhmm: string) => new Date(`2026-12-16T${hhmm}:00Z`);
const SAT = (hhmm: string) => new Date(`2026-12-19T${hhmm}:00Z`);

describe("cost calculation (hand-worked examples)", () => {
  it("OFF-PEAK: EA-03 from the Phase 2 chat proof: 628 cache-miss input tokens, 0 cache-hit, 48 output tokens", () => {
    // (628 x 0.15  +  0 x 0.003  +  48 x 0.6) / 1,000,000
    // = (94.2 + 0 + 28.8) / 1,000,000 = 123 / 1,000,000 = 0.000123 USD
    const usage = { cacheMissTokens: 628, cacheHitTokens: 0, completionTokens: 48 };
    expect(costUsd(usage, prices.offpeak)).toBeCloseTo(0.000123, 12);
    expect(costAt(usage, SAT("12:00"), prices)).toEqual({ cost: expect.closeTo(0.000123, 12), peak: false });
  });

  it("PEAK: 229 cache-miss + 1,024 cache-hit input tokens, 148 output tokens, Wednesday 02:00 UTC", () => {
    // (229 x 0.30  +  1,024 x 0.006  +  148 x 1.20) / 1,000,000
    // = (68.7 + 6.144 + 177.6) / 1,000,000 = 252.444 / 1,000,000 = 0.000252444 USD
    const usage = { cacheMissTokens: 229, cacheHitTokens: 1024, completionTokens: 148 };
    expect(costAt(usage, WED("02:00"), prices)).toEqual({ cost: expect.closeTo(0.000252444, 12), peak: true });
  });

  it("the same usage costs exactly half off-peak", () => {
    const usage = { cacheMissTokens: 229, cacheHitTokens: 1024, completionTokens: 148 };
    expect(costAt(usage, WED("12:00"), prices).cost).toBeCloseTo(0.000126222, 12);
  });

  it("no model call (threshold refusal): 0 tokens cost 0", () => {
    expect(costUsd({ cacheMissTokens: 0, cacheHitTokens: 0, completionTokens: 0 }, prices.peak)).toBe(0);
  });
});

describe("peak or off-peak by time (boundaries)", () => {
  it.each([
    ["Wednesday 00:59", false, WED("00:59")],
    ["Wednesday 01:00", true, WED("01:00")],
    ["Wednesday 03:59", true, WED("03:59")],
    ["Wednesday 04:00", false, WED("04:00")],
    ["Wednesday 06:00", true, WED("06:00")],
    ["Wednesday 10:00", false, WED("10:00")],
    ["Saturday 01:00", false, SAT("01:00")],
    ["Saturday 03:59", false, SAT("03:59")],
    ["Saturday 04:00", false, SAT("04:00")],
  ])("%s UTC -> peak %s", (_name, peak, at) => {
    const usage = { cacheMissTokens: 1000, cacheHitTokens: 0, completionTokens: 0 };
    const out = costAt(usage, at, prices);
    expect(out.peak).toBe(peak);
    // 1,000 input tokens: 0.0003 USD at peak, 0.00015 USD off-peak.
    expect(out.cost).toBeCloseTo(peak ? 0.0003 : 0.00015, 12);
  });
});
