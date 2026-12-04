import type { ModelPoolEntry } from "./types.js";

export function modelKey(entry: Pick<ModelPoolEntry, "provider" | "model">): string {
  return `${entry.provider}/${entry.model}`;
}

/**
 * Returns the ledger day key for `now` as the UTC calendar date in `YYYY-MM-DD` form.
 *
 * The key comes from `toISOString()`, so it is the UTC date and never the caller's local date:
 * daily counts and the `today` line of `/model-router:status` roll over at 00:00 UTC, which is
 * 09:00 JST. Every writer uses this same rule, so one shared `ledger.json` cannot split a day
 * between machines in different zones.
 *
 * The returned string also seeds `seededJitter` in `rankDailyBalanced`, so the same day key
 * must produce the same selection order for every writer. Changing the calendar used here would
 * change both the stored `days` keys and that deterministic jitter sequence.
 */
export function todayKey(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function seededJitter(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0xffffffff;
}
