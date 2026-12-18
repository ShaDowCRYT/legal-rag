// Shared set-up for the scripts that call DeepSeek (they cost money).
// Refuses to run in DeepSeek's peak hours unless --allow-peak is given.

import { importServer } from "./server.mjs";

export async function realProvider() {
  const { DeepSeekProvider } = await importServer("src/query/provider.ts");
  const { DEEPSEEK_API_KEY: apiKey, DEEPSEEK_BASE_URL: baseUrl, ANSWER_MODEL: model } = process.env;
  if (!apiKey || !baseUrl || !model) {
    throw new Error("DEEPSEEK_API_KEY, DEEPSEEK_BASE_URL and ANSWER_MODEL must be set in .env");
  }
  return new DeepSeekProvider({ baseUrl, apiKey, model });
}

export async function refuseDuringPeak() {
  const { parsePeakHours, isPeakTime } = await importServer("src/config/peakHours.ts");
  const hours = process.env.PRICE_PEAK_HOURS_UTC;
  const windows = hours ? parsePeakHours(hours) : null;
  const now = new Date();
  console.log(`UTC time: ${now.toISOString().slice(0, 16).replace("T", " ")}   peak hours (weekdays): ${hours ?? "not set"}`);
  if (windows && isPeakTime(now, windows)) {
    if (process.argv.includes("--allow-peak")) {
      console.log("WARNING: running in DeepSeek peak hours (--allow-peak given).");
    } else {
      console.log("STOPPED: it is DeepSeek peak time. Run again off-peak, or add --allow-peak.");
      process.exit(1);
    }
  } else {
    console.log(windows ? "Off-peak: OK to call DeepSeek." : "PRICE_PEAK_HOURS_UTC not set: cannot check peak hours.");
  }
}

export const usageLine = (u) =>
  u
    ? `prompt ${u.promptTokens} (cache hit ${u.cacheHitTokens}, miss ${u.cacheMissTokens}), completion ${u.completionTokens}, reasoning tokens ${u.reasoningTokens}, reasoning_content chars ${u.reasoningContentChars}`
    : "none (model not called)";
