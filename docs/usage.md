# Usage

Detailed configuration, session boundaries, and command behavior for `pi-weighted-model-router`.

## Config paths

When this repository is loaded through its project-local `.pi/settings.json`, config is stored at:

```text
.pi/weighted-model-router/config.json
```

When installed globally, config is stored at:

```text
~/.pi/agent/weighted-model-router/config.json
```

## State files

`routerPaths()` in `src/storage.ts` puts three files side by side in one router directory. For a project-local install that directory is `.pi/weighted-model-router/`; for a global install it is `~/.pi/agent/weighted-model-router/`.

Project-local:

```text
.pi/weighted-model-router/config.json
.pi/weighted-model-router/ledger.json
.pi/weighted-model-router/state.json
```

Global install:

```text
~/.pi/agent/weighted-model-router/config.json
~/.pi/agent/weighted-model-router/ledger.json
~/.pi/agent/weighted-model-router/state.json
```

| File | Written by | Holds | Notes |
| --- | --- | --- | --- |
| `config.json` | You, or a confirmed `model_router_config` save | `pools` and weights, `sessionBoundary`, `runtimeFallback` | User-authored. A parse failure surfaces as a `Model router config error` warning instead of quietly becoming the default config, and the router leaves the file untouched. |
| `ledger.json` | The router | Per-UTC-day `success` and `failure` counts for each pool entry | Atomic write: a temp file is flushed and renamed over the previous one. A damaged file degrades to an empty ledger and is rewritten on the next save. Failure counts are user-visible evidence only; ranking reads success counts. |
| `state.json` | The router | One-time notices, currently `configMissingNoticeShown` | Safe to delete. With no `config.json`, the router then shows the `pi-weighted-model-router is not configured` notice again the next time it loads config. |

Deleting `ledger.json` resets today's balance: every pool entry starts from zero again, so the next selection ranks as if nothing had been used yet today. Counts are keyed by the UTC day described in [Status](#status), not your local day, which is what keeps one shared ledger consistent between writers in different zones.

A damaged `ledger.json` or `state.json` — truncated JSON, or a hand-edit that left invalid JSON — degrades to the router's default (an empty ledger, or no notices shown yet) and is rewritten on the next save, so one damaged file cannot abort session start or a provider fallback. Filesystem read errors behave differently: they are rethrown rather than treated as an empty file, because reporting an intact ledger as empty would let the next successful commit rewrite the file from that empty baseline and drop every recorded count.

## Example config

Replace provider and model IDs with entries that exist in your Pi model registry:

```json
{
  "version": 1,
  "defaultPool": "main",
  "strategy": "smooth-weighted-daily",
  "runtimeFallback": {
    "enabled": true,
    "statuses": [400, 429, 500, 502, 503, 504]
  },
  "sessionBoundary": {
    "restoreOn": ["startup", "resume"],
    "reselectOn": ["new", "reload", "fork"]
  },
  "pools": {
    "main": {
      "entries": [
        {
          "provider": "openai-codex",
          "model": "gpt-5.5",
          "weight": 7,
          "label": "OpenAI Codex GPT-5.5"
        },
        {
          "provider": "cursor",
          "model": "gpt-5.5",
          "weight": 2,
          "label": "Cursor GPT-5.5"
        },
        {
          "provider": "example-provider",
          "model": "gpt-5.5",
          "weight": 1,
          "label": "Fallback GPT-5.5"
        }
      ]
    }
  }
}
```

Provider and model IDs must exist in Pi's model registry. If a model is registered but lacks credentials, the router skips it during selection. Some providers can also return `400` when a registered model is temporarily unavailable, disabled for the account, or unsupported by the upstream backend; by default that response is treated as a runtime fallback signal. The sample values are placeholders, not endorsements or guarantees that a provider exposes a specific model name.

`sessionBoundary` is optional. Defaults restore the saved model for `startup` and `resume`, but reselect on `new`, `reload`, and `fork` even when the previous session contains a saved router selection.

## Runtime fallback

Provider-response fallback is enabled by default. When `runtimeFallback.statuses` is omitted (including when the entire `runtimeFallback` section is omitted) or set to `[]`, the router uses the default HTTP statuses: `400`, `429`, `500`, `502`, `503`, and `504`. A nonempty list replaces the defaults rather than adding to them.

Each entry of a nonempty list must be an error status between `400` and `599`, and must appear only once. A 2xx entry can never trigger a fallback, because a successful provider response is committed and returned before the list is consulted. Informational and redirect statuses are rejected on the same rule: the list holds the provider failure statuses, and only 4xx and 5xx responses are provider failures, so `429, 302` is a config error instead of a redirect counted as a failed model. A repeated entry is rejected instead of being silently collapsed, so `[429, 429, 503]` is a config error rather than a list that reads like three triggers. Validation names the index and the value:

```text
runtimeFallback.statuses[0] must be an error status (4xx or 5xx); 200 never triggers a fallback.
runtimeFallback.statuses[1] must be an error status (4xx or 5xx); 302 is not a provider error response.
runtimeFallback.statuses[1] duplicates status 429.
```

A config that fails this validation is not loaded: the router stays off and reports the message as a `Model router config error` warning, and `model_router_config` returns the same message for a `validate` or `save` action.

To fall back only on `429` and `503`, replace the top-level `runtimeFallback` section of your config with:

```json
{
  "runtimeFallback": {
    "statuses": [429, 503]
  }
}
```

To disable provider-response fallback, use `enabled: false` instead of an empty list:

```json
{
  "runtimeFallback": {
    "enabled": false
  }
}
```

This disables fallback triggered by provider responses only. It does not disable capability-based model selection.

Each fallback triggered this way records a failure count for the model that returned the error status, next to the existing success counts in `ledger.json`. Recording a failure is user-visible evidence only: the weighted selection still ranks entries by success counts, so failures never change pool weights or which entry is picked next. With `enabled: false`, or when `runtimeFallback.statuses` does not include the returned status, no failure is recorded.

## Session boundary behavior

The router decides whether to restore or reselect based on the session start reason. Defaults are:

| Session start reason | Default action | Notes |
| --- | --- | --- |
| `startup` | Restore | Attempts to reuse the saved router selection from the prior session. |
| `resume` | Restore | Continues the last session with the same router-selected model. |
| `new` | Reselect | Chooses a fresh weighted entry and records reason `new`. |
| `reload` | Reselect | Reloading the extension picks a new weighted entry. |
| `fork` | Reselect | Forked sessions can diverge from the parent selection. |

Manual boundaries that trigger a reselect without starting a new session:

| Trigger | Action | Notes |
| --- | --- | --- |
| `/model-router:next` | Reselect | Keeps the same session, excludes the previous selection, reason `next`. |
| Config save | Reselect | `model_router_config` save (or `/model-router:configure`) uses reason `config`. |
| Manual `/model` or Ctrl+P | Outside router | Manual picks persist until the next router boundary (`new`, `reload`, `fork`, `next`, `config`). |

## Manual model changes

Manual model selection through Pi (for example `/model` or the Ctrl+P model picker) is outside the router's control. The manual choice remains active until the next router boundary that reselects a model, such as `new`, `reload`, `fork`, `/model-router:next`, or a confirmed config save.

## Commands

### Guided setup

```text
/model-router:configure
```

The command sends a normal agent prompt that asks you about model candidates and desired weights one question at a time, then saves through `model_router_config` after confirmation.

You can also ask the agent in normal language:

```text
Configure the model router so my primary GPT-5.5 provider has weight 7, my secondary GPT-5.5 provider has weight 2, and my tertiary GPT-5.5 provider has weight 1.
```

The agent should call `model_router_config`, show the change, and ask for confirmation before saving.

### Status

```text
/model-router:status
```

Status reports the current pool, current model, today's success counts, today's fallback failure counts, and the config path. `counts` lists per-model success counts and `failures` lists per-model failure counts, both in `provider/model=count` form, so a model that produced provider errors is visible even when its success count is `0`. Either line shows `(none)` when the day has no recorded value yet.

`today` is the UTC calendar date in `YYYY-MM-DD` form, not your local date, and the counts next to it are the counts recorded under that UTC day. The day boundary therefore rolls over at 00:00 UTC, which is 09:00 JST and 16:00 of the previous day in UTC-8. This keeps one shared `ledger.json` consistent: every writer derives the same day key, and because that key also seeds the deterministic tie-break jitter in the weighted ranking, every writer gets the same selection order for the same day.

```text
pool: main
model: openai-codex/gpt-5.5
boundary: reload
previous: (none)
today: 2026-05-30
counts: openai-codex/gpt-5.5=2
failures: openai-codex/gpt-5.5=1, cursor/gpt-5.5=1
config: /home/user/.pi/agent/weighted-model-router/config.json
```

`today: 2026-05-30` above is the UTC date the router was reading, so those counts cover 2026-05-30T00:00:00Z to 2026-05-31T00:00:00Z.

### Diagnostics

```text
/model-router:diagnostics
```

Diagnostics is read-only. It reports the active session boundary reason, whether the configured policy would restore or reselect at that boundary, and the active versus persisted selection state. Use it when you need to inspect boundary decisions without changing the model.
Use `/model-router:status` for day-to-day pool, model, and ledger success/failure counts. Use `/model-router:diagnostics` when startup, resume, reload, or fork behavior looks wrong. Use `/model-router:next` only when you intentionally want a new weighted selection in the current session.

Before the first `session_start` in a process, or after `session_shutdown`, `boundary reason` and `policy intent` show `(none)` until the next boundary runs.

Example after process startup or resume (restore intent):

```text
boundary reason: startup
policy intent: restore
active selection: openai-codex/gpt-5.5
persisted selection: openai-codex/gpt-5.5
warnings: (none)
config: .pi/weighted-model-router/config.json
```

Example after a new session or extension reload (reselect intent):

After reselect completes, the router appends a fresh selection entry, so `active selection` and `persisted selection` normally match:

```text
boundary reason: reload
policy intent: reselect
active selection: openai-codex/gpt-5.5
persisted selection: openai-codex/gpt-5.5
warnings: (none)
config: .pi/weighted-model-router/config.json
```

Example when persisted state is stale relative to the current config (restore path):

```text
boundary reason: startup
policy intent: restore
active selection: stored/model
persisted selection: stored/model
warning: persisted model stored/model is not in pool "main"
config: .pi/weighted-model-router/config.json
```

When persisted state is missing or stale, diagnostics adds explicit `warning:` lines and still returns without switching models.

The `model_router_config` tool also accepts `action: "diagnostics"` with the same output.

### Reselect in session

```text
/model-router:next
```

The conversation history stays in the same session; the router appends a new `weighted-model-router-selection` entry with reason `next` and commits ledger usage only after the first successful provider response.

Legacy `/model-router` with a selection menu and `/model-router next` remain available as deprecated aliases; prefer the colon commands above.

## Privacy

The README and examples use placeholder provider and model IDs. Do not publish local config files, API keys, account identifiers, or provider-specific contract details.

## Concurrency

Selection, ledger commit, and session-boundary handlers share in-memory state inside one extension instance. Overlapping async handlers can interleave unless serialized. See [RACE_CONDITIONS.md](RACE_CONDITIONS.md) for risks, mitigations, and follow-up ideas.
