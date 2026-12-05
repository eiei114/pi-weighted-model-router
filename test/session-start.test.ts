import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import weightedModelRouter from "../src/index.js";
import { todayKey } from "../src/keys.js";
import { failureCounts, successCounts } from "../src/ledger.js";
import { readLedger, routerPaths, writeConfig } from "../src/storage.js";
import { withReadFileFault } from "./helpers/read-file-fault.js";
import { withWriteFileFault } from "./helpers/write-file-fault.js";
import type { ModelPoolEntry, RouterConfig, SelectedModel, SessionStartReason } from "../src/types.js";

const SELECTION_ENTRY = "weighted-model-router-selection";

test("session_start startup restores stored entry", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "startup" }, ctx);

    assert.deepEqual(setModels, ["stored/model"]);
    assert.equal(appended.length, 0);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main stored/model [startup]" });
  });
});

test("session_start restore chooses the newest saved selection in session history", async () => {
  const olderSelection = {
    pool: "main",
    provider: "stored",
    model: "model",
    key: "stored/model",
    reason: "initial",
    selectedAt: "2026-05-29T00:00:00.000Z",
    attemptedKeys: ["stored/model"],
    ledgerCommitted: false,
  };
  const newestSelection = {
    pool: "main",
    provider: "cursor",
    model: "gpt-5.5",
    key: "cursor/gpt-5.5",
    reason: "resume",
    selectedAt: "2026-05-30T00:00:00.000Z",
    attemptedKeys: ["cursor/gpt-5.5"],
    ledgerCommitted: true,
  };

  await withHarness(async ({ handlers, ctx, setModels }) => {
    const entries: Array<{ type: string; customType: string; data: unknown }> = Array.from({ length: 5_000 }, (_, index) => ({
      type: "message",
      customType: "",
      data: index,
    }));
    entries[0] = { type: "custom", customType: SELECTION_ENTRY, data: olderSelection };
    entries[entries.length - 1] = { type: "custom", customType: SELECTION_ENTRY, data: newestSelection };
    ctx.sessionManager.getEntries = () => entries;

    await handlers.session_start({ type: "session_start", reason: "startup" }, ctx);

    assert.deepEqual(setModels, ["cursor/gpt-5.5"]);
  });
});

test("session_start reload ignores stored entry and reselects", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, notifications, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    assert.deepEqual(setModels, ["openai-codex/gpt-5.5"]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].customType, SELECTION_ENTRY);
    assert.equal(appended[0].data.reason, "reload");
    assert.equal(appended[0].data.ledgerCommitted, false);
    assert.deepEqual(notifications, ["Model router: reload \u2192 openai-codex/gpt-5.5 (was stored/model)"]);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [reload]" });
  });
});

test("session_start fork treats copied parent selection as a boundary and reselects", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, notifications, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "fork" }, ctx);

    assert.deepEqual(setModels, ["openai-codex/gpt-5.5"]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "fork");
    assert.notEqual(appended[0].data.key, "stored/model");
    assert.deepEqual(notifications, ["Model router: fork → openai-codex/gpt-5.5 (was stored/model)"]);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [fork]" });
  });
});

test("session_start new without a stored entry selects and records a fresh model", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, notifications, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "new" }, ctx);

    assert.deepEqual(setModels, ["openai-codex/gpt-5.5"]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].customType, SELECTION_ENTRY);
    assert.equal(appended[0].data.reason, "new");
    assert.deepEqual(notifications, ["Model router: new → openai-codex/gpt-5.5 (was (none))"]);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [new]" });
  }, { includeStoredSelection: false });
});

test("consecutive new sessions converge to configured selector weights", async () => {
  const weightedEntries: ModelPoolEntry[] = [
    { provider: "openai-codex", model: "gpt-5.5", weight: 7 },
    { provider: "cursor", model: "gpt-5.5", weight: 2 },
    { provider: "fallback", model: "gpt-5.5", weight: 1 },
  ];

  await withHarness(async ({ handlers, ctx, ledgerCounts }) => {
    for (let index = 0; index < 10; index += 1) {
      await handlers.session_start({ type: "session_start", reason: "new" }, ctx);
      await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);
      await handlers.session_shutdown({ type: "session_shutdown" }, ctx);
    }

    assert.deepEqual(await ledgerCounts(), {
      "openai-codex/gpt-5.5": 7,
      "cursor/gpt-5.5": 2,
      "fallback/gpt-5.5": 1,
    });
  }, { includeStoredSelection: false, entries: weightedEntries });
});

test("session boundary config override can restore reload from stored entry", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    assert.deepEqual(setModels, ["stored/model"]);
    assert.equal(appended.length, 0);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main stored/model [reload]" });
  }, {
    configPatch: {
      sessionBoundary: {
        restoreOn: ["startup", "resume", "reload"],
        reselectOn: ["new", "fork"],
      },
    },
  });
});

test("session boundary config override can reselect resume despite stored entry", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, notifications, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);

    assert.deepEqual(setModels, ["openai-codex/gpt-5.5"]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "resume");
    assert.deepEqual(notifications, ["Model router: resume → openai-codex/gpt-5.5 (was stored/model)"]);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [resume]" });
  }, {
    configPatch: {
      sessionBoundary: {
        restoreOn: ["startup"],
        reselectOn: ["resume", "new", "reload", "fork"],
      },
    },
  });
});

test("status includes boundary reason and previous model", async () => {
  await withHarness(async ({ handlers, tools, ctx }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    const status = result.content[0].text;

    assert.match(status, /^boundary: reload$/m);
    assert.match(status, /^previous: stored\/model$/m);
  });
});

test("session_start resume restores stored entry", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);

    assert.deepEqual(setModels, ["stored/model"]);
    assert.equal(appended.length, 0);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main stored/model [resume]" });
  });
});

test("reselect failure preserves current selection and status", async () => {
  await withHarness(async ({ handlers, tools, ctx, controls, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);
    controls.setModelSuccess = false;

    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main stored/model [resume]" });

    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    const status = result.content[0].text;
    assert.match(status, /^model: stored\/model$/m);
    assert.match(status, /^boundary: resume$/m);
  });
});

test("reselect abandons uncommitted old selection and commits only after first success", async () => {
  await withHarness(async ({ handlers, ctx, paths, appended }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    let ledger = await readLedger(paths.ledger);
    assert.deepEqual(successCounts(ledger, todayKey(), "main"), {});
    assert.equal(appended[0].data.ledgerCommitted, false);

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    ledger = await readLedger(paths.ledger);
    assert.deepEqual(successCounts(ledger, todayKey(), "main"), { "openai-codex/gpt-5.5": 1 });
    assert.equal(appended.length, 2);
    assert.equal(appended[1].data.ledgerCommitted, true);

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);
    ledger = await readLedger(paths.ledger);
    assert.deepEqual(successCounts(ledger, todayKey(), "main"), { "openai-codex/gpt-5.5": 1 });
  });
});

test("committed selection can be reselected and counted again after first success", async () => {
  await withHarness(async ({ handlers, ctx, appended, ledgerCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    const before = await ledgerCounts();
    const previousAppendCount = appended.length;

    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    const reselected = appended.at(-1)?.data;
    assert.ok(reselected);
    assert.equal(reselected.reason, "reload");
    assert.equal(reselected.ledgerCommitted, false);

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    const after = await ledgerCounts();
    assert.equal(after[reselected.key], (before[reselected.key] ?? 0) + 1);
    assert.equal(appended.length, previousAppendCount + 2);
    assert.equal(appended.at(-1)?.data.key, reselected.key);
    assert.equal(appended.at(-1)?.data.ledgerCommitted, true);
  });
});

/**
 * Regression for the DOT-88 handler wiring: overlapping router mutations must go
 * through runSerialized, so a provider response cannot run while session_start is
 * still choosing a model. Unwrapping either handler loses the ledger commit; using
 * the public commitLedgerIfPending wrapper inside a serialized body deadlocks and
 * trips the test timeout instead of resolving Promise.all.
 */
test("concurrent session_start and provider response serialize into one commit per selection", { timeout: 5_000 }, async () => {
  await withHarness(async ({ handlers, ctx, appended, statuses, ledgerCounts }) => {
    const reload = handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    const response = handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);
    await Promise.all([reload, response]);

    assert.equal(appended.length, 2);
    assert.equal(appended[0].customType, SELECTION_ENTRY);
    assert.equal(appended[0].data.reason, "reload");
    assert.equal(appended[0].data.ledgerCommitted, false);
    assert.deepEqual(appended[1].data, { ...appended[0].data, ledgerCommitted: true });

    const committed = appended.filter((entry) => entry.data.ledgerCommitted);
    const counts = await ledgerCounts();
    assert.deepEqual(counts, { "openai-codex/gpt-5.5": 1 });
    assert.equal(
      Object.values(counts).reduce((total, count) => total + count, 0),
      committed.length,
      "each committed selection must produce exactly one ledger success, never a doubled count",
    );
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [reload]" });
  });
});

test("session_shutdown clears selected model and session-scoped status", async () => {
  await withHarness(async ({ handlers, tools, ctx, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    await handlers.session_shutdown({ type: "session_shutdown" }, ctx);

    assert.deepEqual(statuses.at(-1), { key: "model-router", value: undefined });

    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    const status = result.content[0].text;
    assert.match(status, /^model: \(none\)$/m);
    assert.match(status, /^boundary: \(none\)$/m);
    assert.match(status, /^previous: \(none\)$/m);
  });
});

test("config save reselects with config reason", async () => {
  await withHarness(async ({ handlers, tools, ctx, appended, notifications, statuses, config }) => {
    ctx.hasUI = true;

    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    const result = await tools.model_router_config.execute(
      "tool-call",
      { action: "save", configJson: JSON.stringify(config) },
      undefined,
      undefined,
      ctx,
    );

    assert.equal(result.content[0].text, "Config saved.");
    assert.equal(appended.at(-1)?.data.reason, "config");
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [config]" });
    assert.equal(notifications.at(-1), "Model router: config \u2192 openai-codex/gpt-5.5 (was openai-codex/gpt-5.5)");
  });
});

test("model-router:next reselects without session reload and commits after success", async () => {
  await withHarness(async ({ handlers, commands, ctx, appended, notifications, statuses, ledgerCounts, sessionActions }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    appended.length = 0;
    notifications.length = 0;

    await commands["model-router:next"].handler("", ctx);

    assert.deepEqual(sessionActions, []);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "next");
    assert.equal(appended[0].data.provider, "cursor");
    assert.equal(appended[0].data.ledgerCommitted, false);
    assert.deepEqual(await ledgerCounts(), {});
    assert.deepEqual(notifications, ["Model router: next \u2192 cursor/gpt-5.5 (was openai-codex/gpt-5.5)"]);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main cursor/gpt-5.5 [next]" });

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    assert.deepEqual(await ledgerCounts(), { "cursor/gpt-5.5": 1 });
    assert.equal(appended.length, 2);
    assert.equal(appended[1].data.reason, "next");
    assert.equal(appended[1].data.ledgerCommitted, true);
  });
});

test("model-router menu can trigger next reselect", async () => {
  await withHarness(async ({ handlers, commands, ctx, appended, controls }) => {
    ctx.hasUI = true;
    controls.selectChoice = "Next model";

    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    appended.length = 0;

    await commands["model-router"].handler("", ctx);

    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "next");
    assert.equal(appended[0].data.provider, "cursor");
  });
});

test("registers colon flat commands and delegates to shared handlers", async () => {
  await withHarness(async ({ handlers, commands, ctx, appended, notifications, userMessages }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    appended.length = 0;
    notifications.length = 0;
    userMessages.length = 0;

    assert.ok(commands["model-router:status"]);
    assert.ok(commands["model-router:diagnostics"]);
    assert.ok(commands["model-router:next"]);
    assert.ok(commands["model-router:configure"]);

    await commands["model-router:status"].handler("", ctx);
    assert.match(notifications.at(-1) ?? "", /^pool: main$/m);

    await commands["model-router:diagnostics"].handler("", ctx);
    assert.match(notifications.at(-1) ?? "", /^policy intent: reselect$/m);

    await commands["model-router:next"].handler("", ctx);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "next");

    await commands["model-router:configure"].handler("", ctx);
    assert.equal(userMessages.length, 1);
    assert.match(userMessages[0], /Start pi-weighted-model-router weight setup\./);
  });
});

test("diagnostics reports restore intent after startup", async () => {
  await withHarness(async ({ handlers, commands, ctx, notifications }) => {
    await handlers.session_start({ type: "session_start", reason: "startup" }, ctx);
    notifications.length = 0;

    await commands["model-router:diagnostics"].handler("", ctx);
    const output = notifications.at(-1) ?? "";

    assert.match(output, /^boundary reason: startup$/m);
    assert.match(output, /^policy intent: restore$/m);
    assert.match(output, /^active selection: stored\/model$/m);
    assert.match(output, /^persisted selection: stored\/model$/m);
    assert.match(output, /^warning: persisted model stored\/model is not in pool "main"$/m);
  });
});

test("diagnostics reports reselect intent after reload", async () => {
  await withHarness(async ({ handlers, commands, ctx, notifications }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    notifications.length = 0;

    await commands["model-router:diagnostics"].handler("", ctx);
    const output = notifications.at(-1) ?? "";

    assert.match(output, /^boundary reason: reload$/m);
    assert.match(output, /^policy intent: reselect$/m);
    assert.match(output, /^active selection: openai-codex\/gpt-5\.5$/m);
    assert.match(output, /^persisted selection: openai-codex\/gpt-5\.5$/m);
    assert.match(output, /^warnings: \(none\)$/m);
  });
});

test("diagnostics reports restore intent after resume", async () => {
  await withHarness(async ({ handlers, commands, ctx, notifications }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);
    notifications.length = 0;

    await commands["model-router:diagnostics"].handler("", ctx);
    const output = notifications.at(-1) ?? "";

    assert.match(output, /^boundary reason: resume$/m);
    assert.match(output, /^policy intent: restore$/m);
    assert.match(output, /^active selection: stored\/model$/m);
    assert.match(output, /^persisted selection: stored\/model$/m);
    assert.match(output, /^warning: persisted model stored\/model is not in pool "main"$/m);
  });
});

test("diagnostics warns when persisted selection is missing", async () => {
  await withHarness(async ({ commands, ctx, notifications }) => {
    await commands["model-router:diagnostics"].handler("", ctx);
    const output = notifications.at(-1) ?? "";

    assert.match(output, /^boundary reason: \(none\)$/m);
    assert.match(output, /^policy intent: \(none\)$/m);
    assert.match(output, /^warning: no persisted selection entry in session$/m);
  }, { includeStoredSelection: false });
});

test("diagnostics does not mutate session state", async () => {
  await withHarness(async ({ handlers, commands, tools, ctx, appended, setModels }) => {
    await handlers.session_start({ type: "session_start", reason: "startup" }, ctx);
    appended.length = 0;
    setModels.length = 0;

    await commands["model-router:diagnostics"].handler("", ctx);
    const toolResult = await tools.model_router_config.execute(
      "tool-call",
      { action: "diagnostics" },
      undefined,
      undefined,
      ctx,
    );

    assert.equal(appended.length, 0);
    assert.deepEqual(setModels, []);
    assert.match(toolResult.content[0].text, /^policy intent: restore$/m);
  });
});

test("legacy model-router next remains available as deprecated alias", async () => {
  await withHarness(async ({ handlers, commands, ctx, appended }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    appended.length = 0;

    await commands["model-router"].handler("next", ctx);

    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "next");
  });
});


test("before_agent_start reselects when selected model lacks image capability", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, notifications, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);
    setModels.length = 0;
    appended.length = 0;
    notifications.length = 0;

    await handlers.before_agent_start({ type: "before_agent_start", messageType: "user", images: [{ id: "img-1" }] }, ctx);

    assert.deepEqual(setModels, ["cursor/gpt-5.5"]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "capability");
    assert.equal(appended[0].data.provider, "cursor");
    assert.equal(appended[0].data.ledgerCommitted, false);
    assert.deepEqual(notifications, []);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main cursor/gpt-5.5 [capability]" });
  });
});

test("before_agent_start preserves image detection for legacy events without messageType", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);
    setModels.length = 0;
    appended.length = 0;

    await handlers.before_agent_start({ type: "before_agent_start", images: [{ id: "img-legacy" }] }, ctx);

    assert.deepEqual(setModels, ["cursor/gpt-5.5"]);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "capability");
    assert.equal(appended[0].data.provider, "cursor");
  });
});

test("before_agent_start does not require image capability when a user event has no images", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);
    setModels.length = 0;
    appended.length = 0;

    await handlers.before_agent_start({ type: "before_agent_start", messageType: "user", images: [] }, ctx);

    assert.deepEqual(setModels, []);
    assert.equal(appended.length, 0);
  });
});

test("before_agent_start ignores custom messages when detecting image inputs", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended }) => {
    await handlers.session_start({ type: "session_start", reason: "resume" }, ctx);
    setModels.length = 0;
    appended.length = 0;

    await handlers.before_agent_start({ type: "before_agent_start", messageType: "custom", message: "extension-triggered" }, ctx);

    assert.deepEqual(setModels, []);
    assert.equal(appended.length, 0);

    await handlers.before_agent_start({
      type: "before_agent_start",
      messageType: "custom",
      message: "extension-triggered",
      images: [{ id: "img-custom" }],
    }, ctx);

    assert.deepEqual(setModels, []);
    assert.equal(appended.length, 0);
  });
});

test("after_provider_response falls back on configured error statuses", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, statuses }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    setModels.length = 0;
    appended.length = 0;

    await handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx);

    assert.equal(appended.length, 1);
    assert.equal(appended[0].data.reason, "fallback");
    assert.equal(appended[0].data.provider, "cursor");
    assert.equal(appended[0].data.ledgerCommitted, false);
    assert.deepEqual(setModels, ["cursor/gpt-5.5"]);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main cursor/gpt-5.5 [fallback]" });
  });
});

test("after_provider_response ignores error statuses when runtime fallback is disabled", async () => {
  await withHarness(async ({ handlers, tools, ctx, setModels, appended, statuses, failureCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    setModels.length = 0;
    appended.length = 0;

    await handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx);

    assert.equal(appended.length, 0);
    assert.deepEqual(setModels, []);
    assert.deepEqual(await failureCounts(), {}, "a disabled runtime fallback must not record failures");

    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    const status = result.content[0].text;
    assert.match(status, /^model: openai-codex\/gpt-5\.5$/m);
    assert.match(status, /^boundary: reload$/m);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [reload]" });
  }, {
    configPatch: {
      runtimeFallback: { enabled: false },
    },
  });
});

test("after_provider_response records a fallback failure for the model that returned it", async () => {
  await withHarness(async ({ handlers, tools, ctx, ledgerCounts, failureCounts, paths }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    await handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx);

    assert.deepEqual(await failureCounts(), { "openai-codex/gpt-5.5": 1 });
    assert.deepEqual(await ledgerCounts(), {}, "a failed model must not be counted as a success");
    assert.equal(
      (JSON.parse(readFileSync(paths.ledger, "utf8")) as { days: Record<string, unknown> }).days[todayKey()] !== undefined,
      true,
      "the failure count must be persisted through the ledger file, not kept in memory only",
    );

    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    assert.match(result.content[0].text, /^failures: openai-codex\/gpt-5\.5=1$/m);
  });
});

test("a 2xx provider response still records only a success", async () => {
  await withHarness(async ({ handlers, ctx, ledgerCounts, failureCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    assert.deepEqual(await ledgerCounts(), { "openai-codex/gpt-5.5": 1 });
    assert.deepEqual(await failureCounts(), {});
  });
});

test("repeated fallbacks accumulate failure counts per model key", async () => {
  await withHarness(async ({ handlers, ctx, failureCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    await handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx);
    await handlers.after_provider_response({ type: "after_provider_response", status: 503, headers: {} }, ctx);

    assert.deepEqual(await failureCounts(), { "openai-codex/gpt-5.5": 1, "cursor/gpt-5.5": 1 });
  });
});

/**
 * Regression for DOT-4859: the success commit must assign the in-memory ledger only
 * after `writeLedger` resolves. Incrementing before the write left the module-level
 * count live while `ledgerCommitted` stayed false, so the retry doubled the count and
 * skewed `rankDailyBalanced` for the rest of the UTC day.
 */
test("a failed ledger write keeps the old success count and the retry commits exactly once", async () => {
  await withHarness(async ({ handlers, tools, ctx, appended, paths, ledgerCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);
    assert.deepEqual(await ledgerCounts(), { "openai-codex/gpt-5.5": 1 });

    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    assert.equal(appended.at(-1)?.data.ledgerCommitted, false);
    const before = readFileSync(paths.ledger, "utf8");

    await assert.rejects(
      withWriteFileFault(paths.ledger, "ENOSPC", () =>
        handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx),
      ),
      (error: NodeJS.ErrnoException) => error.code === "ENOSPC",
    );

    assert.equal(readFileSync(paths.ledger, "utf8"), before, "a failed write must leave ledger.json untouched");
    assert.equal(appended.at(-1)?.data.ledgerCommitted, false, "the retry must still see a pending commit");
    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    assert.match(result.content[0].text, /^counts: openai-codex\/gpt-5\.5=1$/m, "the in-memory ledger must keep the pre-failure count");

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    assert.deepEqual(await ledgerCounts(), { "openai-codex/gpt-5.5": 2 }, "the retry must record exactly one increment");
    assert.equal(appended.at(-1)?.data.ledgerCommitted, true);

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);
    assert.deepEqual(await ledgerCounts(), { "openai-codex/gpt-5.5": 2 }, "a committed selection must not count again");
  });
});

/**
 * Regression for DOT-4859 on the failure counter: `recordFallbackFailureBody` must also
 * assign the in-memory ledger only after the write succeeds, so a failed write keeps the
 * previous failure counts and the next error response records exactly one failure.
 */
test("a failed ledger write keeps the old failure count and the next fallback records exactly one failure", async () => {
  await withHarness(async ({ handlers, tools, ctx, setModels, paths, ledgerCounts, failureCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    await handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx);
    assert.deepEqual(await failureCounts(), { "openai-codex/gpt-5.5": 1 });
    assert.deepEqual(setModels.at(-1), "cursor/gpt-5.5");
    const before = readFileSync(paths.ledger, "utf8");

    await assert.rejects(
      withWriteFileFault(paths.ledger, "ENOSPC", () =>
        handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx),
      ),
      (error: NodeJS.ErrnoException) => error.code === "ENOSPC",
    );

    assert.equal(readFileSync(paths.ledger, "utf8"), before, "a failed write must leave ledger.json untouched");
    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    assert.match(result.content[0].text, /^failures: openai-codex\/gpt-5\.5=1$/m, "the in-memory ledger must keep the pre-failure count");

    await handlers.after_provider_response({ type: "after_provider_response", status: 429, headers: {} }, ctx);

    assert.deepEqual(
      await failureCounts(),
      { "openai-codex/gpt-5.5": 1, "cursor/gpt-5.5": 1 },
      "the retried failure must be recorded exactly once",
    );
    assert.deepEqual(await ledgerCounts(), {}, "a failed model must not be counted as a success");
  });
});

test("status shows failure counts as empty-safe when no fallback happened", async () => {
  await withHarness(async ({ handlers, tools, ctx }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    const result = await tools.model_router_config.execute("tool-call", { action: "status" }, undefined, undefined, ctx);
    const status = result.content[0].text;

    assert.match(status, /^counts: \(none\)$/m);
    assert.match(status, /^failures: \(none\)$/m);
  });
});

test("corrupt ledger file no longer aborts session start and is rewritten as valid JSON on commit", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, notifications, statuses, ledgerCounts, paths }) => {
    await handlers.session_start({ type: "session_start", reason: "startup" }, ctx);

    assert.deepEqual(setModels, ["stored/model"]);
    assert.deepEqual(notifications, []);
    assert.equal(appended.length, 0);
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main stored/model [startup]" });
    assert.deepEqual(await ledgerCounts(), {});

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    assert.deepEqual(await ledgerCounts(), { "stored/model": 1 });
    assert.doesNotThrow(
      () => JSON.parse(readFileSync(paths.ledger, "utf8")),
      "the damaged ledger file should be replaced by a valid one after the commit",
    );
  }, { includeStoredSelection: true, ledgerFileContents: '{"version":1,"days":{"2026-05-28":{"pools":' });
});

test("corrupt ledger file does not block a reload reselect or the ledger commit that follows", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, statuses, ledgerCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);

    assert.deepEqual(setModels, ["openai-codex/gpt-5.5"]);
    assert.equal(appended.at(-1)?.data.reason, "reload");
    assert.deepEqual(statuses.at(-1), { key: "model-router", value: "router:main openai-codex/gpt-5.5 [reload]" });

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    assert.deepEqual(await ledgerCounts(), { "openai-codex/gpt-5.5": 1 });
  }, { includeStoredSelection: false, ledgerFileContents: "not json at all" });
});

test("corrupt ledger file still allows runtime fallback on a provider error status", async () => {
  await withHarness(async ({ handlers, ctx, setModels, appended, ledgerCounts }) => {
    await handlers.session_start({ type: "session_start", reason: "reload" }, ctx);
    setModels.length = 0;
    appended.length = 0;

    await handlers.after_provider_response({ type: "after_provider_response", status: 503, headers: {} }, ctx);

    assert.deepEqual(setModels, ["cursor/gpt-5.5"]);
    assert.equal(appended.at(-1)?.data.reason, "fallback");
    assert.deepEqual(await ledgerCounts(), {});
  }, { includeStoredSelection: false, ledgerFileContents: '{"version":1,"days":' });
});

/**
 * Regression for the data-loss path an over-broad `catch` would reintroduce: a corrupt file
 * may degrade to a default, but an intact file whose read fails must not. If the failure were
 * reported as an empty ledger, the commit below would rewrite `ledger.json` from that empty
 * baseline and delete the counts recorded earlier.
 */
test("an unreadable ledger read is propagated and never resets the intact ledger file", async () => {
  const seeded = JSON.stringify({
    version: 1,
    days: { [todayKey()]: { pools: { main: { success: { "stored/model": 5 }, failure: {} } } } },
  });

  await withHarness(async ({ handlers, ctx, setModels, ledgerCounts, paths }) => {
    const original = readFileSync(paths.ledger, "utf8");
    assert.deepEqual(await ledgerCounts(), { "stored/model": 5 });

    await assert.rejects(
      withReadFileFault(paths.ledger, "EACCES", () => handlers.session_start({ type: "session_start", reason: "startup" }, ctx)),
      (error: NodeJS.ErrnoException) => error.code === "EACCES",
    );
    assert.deepEqual(setModels, [], "an unreadable ledger must not let the session continue on a fabricated empty ledger");
    assert.equal(readFileSync(paths.ledger, "utf8"), original, "the intact ledger file must be left untouched");

    await handlers.session_start({ type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(setModels, ["stored/model"]);

    await handlers.after_provider_response({ type: "after_provider_response", status: 200, headers: {} }, ctx);

    assert.deepEqual(await ledgerCounts(), { "stored/model": 6 }, "the commit must add to the preserved counts, not replace them");
  }, { includeStoredSelection: true, ledgerFileContents: seeded });
});

/**
 * Creates an isolated temporary project, installs the mocked router extension,
 * and removes all project-local state after the supplied assertions complete.
 */
async function withHarness(
  run: (harness: Awaited<ReturnType<typeof createHarness>>) => Promise<void>,
  options: HarnessOptions = {},
): Promise<void> {
  const cwd = await mkdtemp(join(tmpdir(), "pi-router-test-"));
  try {
    const harness = await createHarness(cwd, options);
    await run(harness);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** Options for shaping the mock project/session state used by integration tests. */
interface HarnessOptions {
  /** Controls whether the mock session starts with a copied persisted selection entry. */
  includeStoredSelection?: boolean;
  /** Overrides the default pool entries to exercise weighted selection scenarios. */
  entries?: ModelPoolEntry[];
  /** Merges extra router config, such as sessionBoundary overrides, into the fixture. */
  configPatch?: Partial<RouterConfig>;
  /** Writes raw bytes to `ledger.json` before the extension loads, to simulate a damaged file. */
  ledgerFileContents?: string;
}

/**
 * Builds a mocked Pi ExtensionContext and ExtensionAPI around project-local
 * router config, ledger, session entries, model registry, UI, tools, and commands.
 */
async function createHarness(cwd: string, options: HarnessOptions = {}) {
  await mkdir(join(cwd, ".pi"), { recursive: true });
  await writeJson(join(cwd, ".pi", "settings.json"), { packages: ["pi-weighted-model-router"] });

  const paths = routerPaths(join(cwd, ".pi"));
  const entry: ModelPoolEntry = { provider: "openai-codex", model: "gpt-5.5", weight: 1_000_000 };
  const nextEntry: ModelPoolEntry = { provider: "cursor", model: "gpt-5.5", weight: 1 };
  const config: RouterConfig = {
    version: 1,
    defaultPool: "main",
    pools: { main: { entries: options.entries ?? [entry, nextEntry] } },
    ...options.configPatch,
  };
  await writeConfig(paths.config, config);
  if (options.ledgerFileContents !== undefined) await writeJsonFile(paths.ledger, options.ledgerFileContents);

  const storedSelection: SelectedModel = {
    pool: "main",
    provider: "stored",
    model: "model",
    key: "stored/model",
    reason: "initial",
    selectedAt: "2026-05-29T00:00:00.000Z",
    attemptedKeys: ["stored/model"],
    ledgerCommitted: false,
  };

  const sessionEntries: Array<{ type: string; customType: string; data: unknown }> =
    options.includeStoredSelection === false ? [] : [{ type: "custom", customType: SELECTION_ENTRY, data: storedSelection }];
  const setModels: string[] = [];
  const appended: Array<{ customType: string; data: SelectedModel }> = [];
  const handlers: Partial<Record<string, (event: any, ctx: any) => Promise<void> | void>> = {};
  const tools: Record<string, any> = {};
  const commands: Record<string, any> = {};
  const notifications: string[] = [];
  const statuses: Array<{ key: string; value: string | undefined }> = [];
  const controls = { setModelSuccess: true, selectChoice: undefined as string | undefined };
  const sessionActions: string[] = [];
  const userMessages: string[] = [];

  const models = [
    { provider: "stored", id: "model", input: [] },
    { provider: "openai-codex", id: "gpt-5.5", input: [] },
    { provider: "cursor", id: "gpt-5.5", input: ["image"] },
    { provider: "fallback", id: "gpt-5.5", input: [] },
  ];

  const pi = {
    on(event: string, handler: (event: any, ctx: any) => Promise<void> | void) {
      handlers[event] = handler;
    },
    async setModel(model: { provider: string; id: string }) {
      setModels.push(`${model.provider}/${model.id}`);
      return controls.setModelSuccess;
    },
    appendEntry(customType: string, data: SelectedModel) {
      appended.push({ customType, data });
      sessionEntries.push({ type: "custom", customType, data });
    },
    registerCommand(name: string, command: any) {
      commands[name] = command;
    },
    registerTool(tool: { name: string }) {
      tools[tool.name] = tool;
    },
    sendUserMessage(message: string) {
      userMessages.push(message);
    },
  };

  const ctx = {
    cwd,
    hasUI: false,
    ui: {
      notify(message: string) {
        notifications.push(message);
      },
      setStatus(key: string, value: string | undefined) {
        statuses.push({ key, value });
      },
      async select() {
        return controls.selectChoice;
      },
      async confirm() {
        return true;
      },
    },
    sessionManager: {
      getEntries() {
        return [...sessionEntries];
      },
    },
    modelRegistry: {
      find(provider: string, model: string) {
        return models.find((registered) => registered.provider === provider && registered.id === model);
      },
      getAll() {
        return models;
      },
    },
    model: undefined,
    isIdle() {
      return true;
    },
    signal: undefined,
    abort() {},
    hasPendingMessages() {
      return false;
    },
    shutdown() {},
    getContextUsage() {
      return undefined;
    },
    compact() {},
    async newSession() {
      sessionActions.push("newSession");
      return { cancelled: false };
    },
    async reload() {
      sessionActions.push("reload");
    },
    getSystemPrompt() {
      return "";
    },
  };

  weightedModelRouter(pi as never);

  return {
    handlers: handlers as {
      session_start: (event: { type: "session_start"; reason: SessionStartReason }, ctx: any) => Promise<void>;
      session_shutdown: (event: { type: "session_shutdown" }, ctx: any) => Promise<void> | void;
      before_agent_start: (event:
        | { type: "before_agent_start"; messageType: "user"; images: unknown[] }
        | { type: "before_agent_start"; images: unknown[] }
        | { type: "before_agent_start"; messageType: "custom"; message: string; images?: unknown[] }, ctx: any) => Promise<void>;
      after_provider_response: (event: { type: "after_provider_response"; status: number; headers: Record<string, string> }, ctx: any) => Promise<void>;
    },
    ctx,
    paths,
    config,
    setModels,
    appended,
    tools,
    commands,
    notifications,
    statuses,
    controls,
    sessionActions,
    userMessages,
    async ledgerCounts() {
      const ledger = await readLedger(paths.ledger);
      return successCounts(ledger, todayKey(), "main");
    },
    async failureCounts() {
      const ledger = await readLedger(paths.ledger);
      return failureCounts(ledger, todayKey(), "main");
    },
  };
}

/** Writes pretty-printed JSON fixtures with a trailing newline for deterministic tests. */
async function writeJson(path: string, value: unknown): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** Writes raw file bytes verbatim, used to simulate a truncated or hand-edited state file. */
async function writeJsonFile(path: string, contents: string): Promise<void> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, contents, "utf8");
}
