import {
  CONFIG_VERSION,
  type ModelPoolEntry,
  type RouterConfig,
  type SessionStartReason,
} from "./types.js";
import { isRecord } from "./guards.js";
import { modelKey } from "./keys.js";
import { DEFAULT_RESELECT_ON, DEFAULT_RESTORE_ON, isSessionStartReason } from "./session-boundary.js";

export const DEFAULT_FALLBACK_STATUSES = [400, 429, 500, 502, 503, 504] as const;

/** Builds the default weighted-router configuration, including the default session boundary policy. */
export function defaultConfig(): RouterConfig {
  return {
    version: CONFIG_VERSION,
    defaultPool: "main",
    strategy: "smooth-weighted-daily",
    sessionBoundary: {
      restoreOn: [...DEFAULT_RESTORE_ON],
      reselectOn: [...DEFAULT_RESELECT_ON],
    },
    runtimeFallback: {
      enabled: true,
      statuses: [...DEFAULT_FALLBACK_STATUSES],
    },
    pools: {
      main: {
        entries: [
          { provider: "openai-codex", model: "gpt-5.5", weight: 7, label: "OpenAI Codex GPT-5.5" },
          { provider: "cursor", model: "gpt-5.5", weight: 2, label: "Cursor GPT-5.5" },
          { provider: "example-provider", model: "gpt-5.5", weight: 1, label: "Fallback GPT-5.5" },
        ],
      },
    },
  };
}

/** Returns the HTTP statuses that trigger runtime fallback for the given config. */
export function fallbackStatuses(config: RouterConfig): Set<number> {
  const configured = config.runtimeFallback?.statuses;
  return new Set(configured && configured.length > 0 ? configured : DEFAULT_FALLBACK_STATUSES);
}

/** Returns whether provider-response fallback is enabled for the given config. */
export function runtimeFallbackEnabled(config: RouterConfig): boolean {
  return config.runtimeFallback?.enabled ?? true;
}

/** Parses and validates a router config loaded from JSON-compatible data. */
export function validateConfigShape(value: unknown): RouterConfig {
  if (!isRecord(value)) throw new Error("Config must be an object.");
  if (value.version !== CONFIG_VERSION) {
    throw new Error(`Unsupported config version: ${String(value.version)}.`);
  }
  if (typeof value.defaultPool !== "string" || value.defaultPool.trim() === "") {
    throw new Error("defaultPool must be a non-empty string.");
  }
  if (!isRecord(value.pools)) throw new Error("pools must be an object.");
  if (!Object.hasOwn(value.pools, value.defaultPool)) {
    throw new Error(`defaultPool "${value.defaultPool}" is not defined in pools.`);
  }

  const pools: RouterConfig["pools"] = {};
  for (const [poolName, poolValue] of Object.entries(value.pools)) {
    if (!isRecord(poolValue)) throw new Error(`Pool "${poolName}" must be an object.`);
    if (!Array.isArray(poolValue.entries)) throw new Error(`Pool "${poolName}" entries must be an array.`);
    if (poolValue.entries.length === 0) throw new Error(`Pool "${poolName}" must include at least one entry.`);

    const seen = new Set<string>();
    const entries: ModelPoolEntry[] = poolValue.entries.map((entryValue, index) => {
      if (!isRecord(entryValue)) throw new Error(`Pool "${poolName}" entry ${index} must be an object.`);
      const provider = readNonEmptyString(entryValue.provider, `Pool "${poolName}" entry ${index} provider`);
      const model = readNonEmptyString(entryValue.model, `Pool "${poolName}" entry ${index} model`);
      const weight = readPositiveNumber(entryValue.weight, `Pool "${poolName}" entry ${index} weight`);
      const entry: ModelPoolEntry = { provider, model, weight };
      if (typeof entryValue.label === "string" && entryValue.label.trim() !== "") entry.label = entryValue.label;

      const key = modelKey(entry);
      if (seen.has(key)) throw new Error(`Pool "${poolName}" contains duplicate model "${key}".`);
      seen.add(key);
      return entry;
    });

    pools[poolName] = { entries };
  }

  const strategy = value.strategy === undefined ? "smooth-weighted-daily" : value.strategy;
  if (strategy !== "smooth-weighted-daily") {
    throw new Error('strategy must be "smooth-weighted-daily".');
  }

  const config: RouterConfig = {
    version: CONFIG_VERSION,
    defaultPool: value.defaultPool,
    pools,
    strategy,
  };

  if (isRecord(value.sessionBoundary)) {
    const restoreOn = readSessionReasonList(value.sessionBoundary.restoreOn, "sessionBoundary.restoreOn");
    const reselectOn = readSessionReasonList(value.sessionBoundary.reselectOn, "sessionBoundary.reselectOn");

    const restoreValues = restoreOn ?? [...DEFAULT_RESTORE_ON];
    const reselectValues = reselectOn ?? [...DEFAULT_RESELECT_ON];
    const overlap = restoreValues.filter((reason) => reselectValues.includes(reason));
    if (overlap.length > 0) {
      throw new Error(`sessionBoundary restoreOn/reselectOn overlap: ${overlap.join(", ")}.`);
    }

    config.sessionBoundary = {};
    if (restoreOn) config.sessionBoundary.restoreOn = restoreOn;
    if (reselectOn) config.sessionBoundary.reselectOn = reselectOn;
  }

  if (isRecord(value.runtimeFallback)) {
    config.runtimeFallback = {
      enabled: typeof value.runtimeFallback.enabled === "boolean" ? value.runtimeFallback.enabled : true,
      statuses: readFallbackStatusList(value.runtimeFallback.statuses),
    };
  }

  return config;
}

/** Reads a required, non-empty string field from untrusted config input. */
function readNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${label} must be a non-empty string.`);
  return value;
}

/** Reads a required positive numeric weight from untrusted config input. */
function readPositiveNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be a positive number.`);
  }
  return value;
}

/** Reads a valid HTTP status code from untrusted config input. */
function readIntegerStatus(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 100 || value > 599) {
    throw new Error(`${label} must be an HTTP status code.`);
  }
  return value;
}

/**
 * Reads the runtime fallback status list from untrusted config input.
 *
 * An omitted or non-array list means "use the defaults", and an empty list stays empty so
 * `fallbackStatuses()` resolves it to the defaults. Entries must be error statuses and unique,
 * because a success status can never trigger a fallback and a repeated entry collapses silently.
 */
function readFallbackStatusList(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_FALLBACK_STATUSES];

  const statuses: number[] = [];
  for (const [index, entry] of value.entries()) {
    const label = `runtimeFallback.statuses[${index}]`;
    const status = readIntegerStatus(entry, label);
    if (status < 400) {
      const reason =
        status >= 200 && status < 300 ? "never triggers a fallback" : "is not a provider error response";
      throw new Error(`${label} must be an error status (4xx or 5xx); ${status} ${reason}.`);
    }
    if (statuses.includes(status)) throw new Error(`${label} duplicates status ${status}.`);
    statuses.push(status);
  }
  return statuses;
}

/** Reads an optional, de-duplicated list of session start reasons from untrusted config input. */
function readSessionReasonList(value: unknown, label: string): SessionStartReason[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);

  const reasons: SessionStartReason[] = [];
  const seen = new Set<SessionStartReason>();
  for (const [index, reason] of value.entries()) {
    if (typeof reason !== "string" || !isSessionStartReason(reason)) {
      throw new Error(`${label}[${index}] must be one of startup, resume, new, reload, fork.`);
    }
    if (!seen.has(reason)) {
      seen.add(reason);
      reasons.push(reason);
    }
  }
  return reasons;
}
