import assert from "node:assert/strict";
import test from "node:test";
import { emptyLedger } from "../src/ledger.js";
import { todayKey } from "../src/keys.js";
import { rankDailyBalanced } from "../src/selector.js";
import type { ModelPoolEntry } from "../src/types.js";

const entries: ModelPoolEntry[] = [
  { provider: "openai-codex", model: "gpt-5.5", weight: 7 },
  { provider: "cursor", model: "gpt-5.5", weight: 2 },
  { provider: "fallback", model: "gpt-5.5", weight: 1 },
];

test("todayKey keeps the last instant of a UTC day on that day", () => {
  assert.equal(todayKey(new Date("2026-05-30T23:59:59.999Z")), "2026-05-30");
});

test("todayKey rolls over on the first instant of the next UTC day", () => {
  assert.equal(todayKey(new Date("2026-05-31T00:00:00.000Z")), "2026-05-31");
});

test("todayKey uses the UTC date of an instant written with a non-UTC offset", () => {
  // 2026-05-31T08:00+09:00 is 2026-05-30T23:00Z, so the JST morning still belongs to the previous UTC day.
  assert.equal(todayKey(new Date("2026-05-31T08:00:00+09:00")), "2026-05-30");
});

test("the day key gives every writer the same ranking for the same UTC day", () => {
  const ledger = emptyLedger();
  const fromUtc = rankDailyBalanced({
    poolName: "main",
    entries,
    ledger,
    date: todayKey(new Date("2026-05-30T23:00:00.000Z")),
  });
  const fromJst = rankDailyBalanced({
    poolName: "main",
    entries,
    ledger,
    date: todayKey(new Date("2026-05-31T08:00:00+09:00")),
  });

  assert.deepEqual(
    fromJst.map((result) => result.key),
    fromUtc.map((result) => result.key),
    "the same instant must produce the same day key, and therefore the same seeded selection order",
  );
  assert.deepEqual(
    fromJst.map((result) => result.score),
    fromUtc.map((result) => result.score),
  );
});
