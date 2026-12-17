// DeepSeek charges peak and off-peak prices. The peak hours (in UTC) come from
// env PRICE_PEAK_HOURS_UTC, for example "01:00-04:00,06:00-10:00".
// Peak hours apply Monday to Friday only; weekends are always off-peak.
// DeepSeek also treats Chinese public holidays as off-peak. We do not track
// those, so a holiday is counted as peak (the cost is never underestimated).

export type PeakWindow = { startMinute: number; endMinute: number };

const windowPattern = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;

/** Parses "HH:MM-HH:MM,HH:MM-HH:MM". Returns null if the text is not valid. */
export function parsePeakHours(text: string): PeakWindow[] | null {
  const windows: PeakWindow[] = [];
  for (const part of text.split(",")) {
    const match = windowPattern.exec(part.trim());
    if (!match) return null;
    const [startH, startM, endH, endM] = match.slice(1).map(Number) as [number, number, number, number];
    if (startM > 59 || endM > 59) return null;
    const startMinute = startH * 60 + startM;
    const endMinute = endH * 60 + endM;
    // 24:00 is allowed as an end time; the window must not be empty or backwards.
    if (startMinute >= 24 * 60 || endMinute > 24 * 60 || startMinute >= endMinute) return null;
    windows.push({ startMinute, endMinute });
  }
  return windows;
}

/** True if the moment falls inside a peak window on a weekday (UTC). End times are exclusive. */
export function isPeakTime(moment: Date, windows: PeakWindow[]): boolean {
  const day = moment.getUTCDay(); // 0 = Sunday, 6 = Saturday
  if (day === 0 || day === 6) return false;
  const minute = moment.getUTCHours() * 60 + moment.getUTCMinutes();
  return windows.some((w) => minute >= w.startMinute && minute < w.endMinute);
}
