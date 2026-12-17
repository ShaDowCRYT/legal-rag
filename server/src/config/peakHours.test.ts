import { describe, expect, it } from "vitest";
import { isPeakTime, parsePeakHours } from "./peakHours.js";

// The windows from DeepSeek's pricing page (15 Dec 2026 copy).
const deepseekWindows = parsePeakHours("01:00-04:00,06:00-10:00")!;

// 2026-12-16 is a Wednesday; 2026-12-19 is a Saturday.
const at = (iso: string) => new Date(iso);

describe("parsePeakHours", () => {
  it("parses two windows into minutes", () => {
    expect(deepseekWindows).toEqual([
      { startMinute: 60, endMinute: 240 },
      { startMinute: 360, endMinute: 600 },
    ]);
  });

  it("allows spaces after commas and 24:00 as an end time", () => {
    expect(parsePeakHours("22:00-24:00, 00:00-01:00")).toEqual([
      { startMinute: 1320, endMinute: 1440 },
      { startMinute: 0, endMinute: 60 },
    ]);
  });

  // Negative controls: bad input must be rejected.
  it.each([
    "",
    "1:00-4:00",
    "01:00-04:00;06:00-10:00",
    "04:00-01:00",
    "01:00-01:00",
    "01:60-02:00",
    "25:00-26:00",
    "24:00-24:00",
    "01:00-04:00,",
  ])("rejects %j", (text) => {
    expect(parsePeakHours(text)).toBeNull();
  });
});

describe("isPeakTime (weekday)", () => {
  it.each([
    ["2026-12-16T00:59:00Z", false],
    ["2026-12-16T01:00:00Z", true],
    ["2026-12-16T03:59:00Z", true],
    ["2026-12-16T04:00:00Z", false],
    ["2026-12-16T05:30:00Z", false],
    ["2026-12-16T06:00:00Z", true],
    ["2026-12-16T09:59:00Z", true],
    ["2026-12-16T10:00:00Z", false],
    ["2026-12-16T23:00:00Z", false],
  ])("%s -> peak %s", (iso, expected) => {
    expect(isPeakTime(at(iso), deepseekWindows)).toBe(expected);
  });
});

describe("isPeakTime (weekend)", () => {
  it("is off-peak on Saturday and Sunday, even inside the windows", () => {
    expect(isPeakTime(at("2026-12-19T02:00:00Z"), deepseekWindows)).toBe(false);
    expect(isPeakTime(at("2026-12-20T07:00:00Z"), deepseekWindows)).toBe(false);
  });

  // Negative control: the same hour on a Friday IS peak, so the weekend test can fail.
  it("is peak at the same hour on Friday", () => {
    expect(isPeakTime(at("2026-12-18T02:00:00Z"), deepseekWindows)).toBe(true);
  });
});
