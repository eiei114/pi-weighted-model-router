import assert from "node:assert/strict";
import test from "node:test";
import { emptyLedger, failureCounts, recordFailure, recordSuccess, successCounts, validateLedgerShape } from "../src/ledger.js";
import { modelKey } from "../src/keys.js";
import { rankDailyBalanced } from "../src/selector.js";
import type { ModelPoolEntry } from "../src/types.js";

const date = "2026-05-28";
const pool = "main";
const key = "openai-codex/gpt-5.5";

const entries: ModelPoolEntry[] = [
  { provider: "openai-codex", model: "gpt-5.5", weight: 7 },
  { provider: "cursor", model: "gpt-5.5", weight: 2 },
  { provider: "fallback", model: "gpt-5.5", weight: 1 },
];

test("recordFailure increments the failure count for the failed model key", () => {
  const ledger = emptyLedger();

  const once = recordFailure(ledger, date, pool, key);
  const twice = recordFailure(once, date, pool, key);

  assert.deepEqual(failureCounts(once, date, pool), { [key]: 1 });
  assert.deepEqual(failureCounts(twice, date, pool), { [key]: 2 });
  assert.deepEqual(successCounts(twice, date, pool), {});
});

test("recordFailure leaves its input ledger untouched", () => {
  const ledger = emptyLedger();
  const before = structuredClone(ledger);

  recordFailure(ledger, date, pool, key);

  assert.deepEqual(ledger, before, "recordFailure must be a pure function of its input");
});

test("recordFailure creates the day and pool entries when they are missing", () => {
  const ledger = emptyLedger();

  const next = recordFailure(ledger, date, "secondary", key);

  assert.deepEqual(next.days[date].pools.secondary, { success: {}, failure: { [key]: 1 } });
  assert.deepEqual(successCounts(next, date, "secondary"), {});
});

test("failureCounts is empty-safe for days and pools without recorded failures", () => {
  const ledger = recordSuccess(emptyLedger(), date, pool, key);

  assert.deepEqual(failureCounts(ledger, date, pool), {});
  assert.deepEqual(failureCounts(ledger, "2026-05-29", pool), {});
  assert.deepEqual(failureCounts(ledger, date, "missing"), {});
});

test("recorded failures do not change the weighted ranking", () => {
  const rankDate = "2026-06-01";
  const baseline = rankDailyBalanced({ poolName: pool, entries, ledger: emptyLedger(), date: rankDate });
  const withFailures = rankDailyBalanced({
    poolName: pool,
    entries,
    ledger: recordFailure(
      recordFailure(emptyLedger(), rankDate, pool, modelKey(entries[1])),
      rankDate,
      pool,
      modelKey(entries[1]),
    ),
    date: rankDate,
  });

  assert.deepEqual(
    withFailures.map((result) => result.key),
    baseline.map((result) => result.key),
  );
  assert.deepEqual(
    withFailures.map((result) => result.score),
    baseline.map((result) => result.score),
  );
});

test("validateLedgerShape accepts ledgers written before failures were recorded", () => {
  const legacy = {
    version: 1,
    days: { [date]: { pools: { [pool]: { success: { [key]: 3 } } } } },
  };

  const parsed = validateLedgerShape(legacy);

  assert.deepEqual(parsed.days[date].pools[pool], { success: { [key]: 3 }, failure: {} });
});

test("validateLedgerShape keeps recorded failure counts", () => {
  const written = recordFailure(recordFailure(emptyLedger(), date, pool, key), date, pool, "cursor/gpt-5.5");

  const parsed = validateLedgerShape(JSON.parse(JSON.stringify(written)));

  assert.deepEqual(failureCounts(parsed, date, pool), { [key]: 1, "cursor/gpt-5.5": 1 });
});
