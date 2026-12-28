# Changelog

## [0.5.26] - 2026-12-29

### Changed

- Dependabot: chore(deps-dev): bump the npm-dependencies group across 1 directory with 4 updates (#116).

## [0.5.25] - 2026-12-10

### Changed

- Reject `runtimeFallback.statuses` entries that can never fire. Every entry must now be an error status between `400` and `599`: `after_provider_response` commits the ledger and returns on a successful response before consulting the list, so a 2xx entry validated but never triggered a fallback, and informational or redirect statuses are rejected on the same documented contract. Duplicate entries are rejected rather than silently collapsed by `fallbackStatuses()`, so a list no longer reads as more triggers than it has. Both messages name the index and the value, for example `runtimeFallback.statuses[0] must be an error status (4xx or 5xx); 200 never triggers a fallback.` An omitted, absent, or `[]` list still resolves to the defaults `400`, `429`, `500`, `502`, `503`, and `504`, and `enabled: false` remains the way to turn provider-response fallback off. `fallbackStatuses()`, the default list, and the `after_provider_response` ordering are unchanged; `docs/usage.md` documents the accepted range and the duplicate rule.

## [0.5.24] - 2026-12-08

### Fixed

- Document the router's three state files in `docs/usage.md`. `routerPaths()` in `src/storage.ts` puts `config.json`, `ledger.json` and `state.json` side by side in one router directory, but `docs/usage.md` documented only the `config.json` paths of both install modes, named the ledger without ever giving its path, and never mentioned `state.json` at all. The new "State files" section gives all three exact paths for the project-local (`.pi/weighted-model-router/`) and global (`~/.pi/agent/weighted-model-router/`) directories, and a table of which file is user-authored, what each holds, and how each degrades: a damaged `ledger.json` or `state.json` falls back to an empty ledger or no notices and is rewritten on the next save, while a filesystem read error is rethrown rather than reported as an empty file so a failed read cannot erase the recorded counts. It states that deleting `ledger.json` resets today's balance, that counts are keyed by the UTC day the `status` section already describes, and that deleting `state.json` brings the one-time "not configured" notice back. Documentation only: no code, test or workflow change.

## [0.5.23] - 2026-12-08

### Changed

- Update the Pi SDK development and test dependencies (`@earendil-works/pi-agent-core`, `pi-ai`, `pi-coding-agent`, `pi-tui`) from 1.7.0 to 1.8.0, including the resolved SDK package graph. The router does not reference the APIs changed upstream in 1.8.0 (`getShellConfig` / `SHELL_COMMAND_ENV_VAR`, `SettingsManager`, `onResponse`, or the renamed `openrouter-images` provider); its only SDK surface remains `ExtensionAPI` / `ExtensionContext` / `getAgentDir` in `src/index.ts`, `ExtensionContext` in `src/diagnostics.ts`, and `StringEnum` from `pi-ai`, all unchanged. Verified against an actual Pi 1.8.0 host with the `pi-sdk-behavior-v2` smoke contract: `extension_load`, `happy_path`, `error_path`, `reload_cleanup` and `host_shell` all pass, and `docs/verification/pi-sdk-smoke.json` records the observed 1.8.0 run. No selection, config, ledger or release workflow change.

## [0.5.22] - 2026-12-07

### Fixed

- Document the release dispatch `.github/workflows/auto-release.yml` actually offers. Both `README.md` and `docs/release.md` told maintainers to dispatch it "with `release_authorized` checked", but the workflow's `on:` block is a bare `workflow_dispatch:` with no `inputs:`, so the checkbox the docs described does not exist and the documented procedure sent maintainers looking for it. `docs/release.md` now gives the dispatch command (`gh workflow run auto-release.yml --ref main`), states that the trigger takes no inputs, and lists the checks the workflow performs before it tags: the run must be a `workflow_dispatch` on `refs/heads/main` checked out with `fetch-depth: 0`, `package.json` must hold a stable `MAJOR.MINOR.PATCH` version, and no `v<version>` tag may exist yet. The README "Release" section says the same in one sentence. `test/docs-accuracy.test.ts` gains a guard that extracts the `workflow_dispatch` inputs from `auto-release.yml` and fails when a release document names an input the workflow does not declare, or when the workflow declares an input no release document mentions. Documentation and tests only: no workflow file changed, so the triggers, the `publish.yml` handoff and the release boundary are untouched.

## [0.5.21] - 2026-12-07

### Fixed

- Ship `docs/` and `CHANGELOG.md` in the npm package. `package.json` `files` listed only `README.md`, `SECURITY.md`, `LICENSE` and `src`, so every `docs/usage.md`, `docs/release.md` and `docs/RACE_CONDITIONS.md` link in the published README was dead on npmjs.com and the README "Package contents" table described files the tarball did not contain. `docs` (with `!docs/verification` so the smoke report stays repository-only) and `CHANGELOG.md` now ship, matching the table. `test/docs-accuracy.test.ts` gains a guard that reads `files` and the README "Package contents" section and fails when a documented path is not shipped, when a shipped entry is undocumented, or when a `docs/...` link in the README would not resolve in the tarball. No selection, config, ledger or release workflow change.

## [0.5.20] - 2026-12-05

### Fixed

- Commit the daily ledger only after `ledger.json` is written. Both commit paths now compute the next ledger into a local value, persist it through the unchanged atomic `writeLedger`, and only then assign the in-memory ledger (and `ledgerCommitted` for the success path). Previously a failed write (for example a full disk or a rename that exhausts its retries) left the increment live in memory while the selection stayed uncommitted, so the next successful response counted the same session twice and skewed the daily weighted balance. A failed write now leaves the in-memory counts and the file at their previous values, and the retry records exactly one increment for both the success and the fallback-failure counters.

## [0.5.19] - 2026-12-04

### Changed

- Explain the README install pin and the fallback failure counters. The pinned install line tracks the version in `package.json`, so the README now says that npm `latest` can lag behind it until a maintainer dispatches the release workflow and links `docs/release.md`; readers can tell whether the pin or `latest` is current before installing. The runtime fallback feature and the `/model-router:status` row now say that a recorded fallback failure is visibility-only and changes neither pool weights nor the next pick, matching the behaviour `docs/usage.md` already documents. Documentation and version metadata only: no selection behaviour, config schema, stored `ledger.json` data, or release workflow changes.

## [0.5.18] - 2026-12-04

### Changed

- State the daily ledger day boundary explicitly instead of leaving it implicit. `todayKey` keeps returning the UTC calendar date, and its JSDoc, the `/model-router:status` section of `docs/usage.md`, and the README daily-balance feature now say that the counters roll over at 00:00 UTC (09:00 JST, and 16:00 of the previous day in UTC-8) and that the same day string also seeds the deterministic jitter, so every writer of a shared `ledger.json` agrees on both the day and the selection order. No stored `days` key changes and `todayKey`'s signature is unchanged; `test/keys.test.ts` pins the last instant of a day, the first instant of the next, an instant written with a `+09:00` offset, and the zone-independent ranking.

## [0.5.17] - 2026-11-30

### Changed

- Update the Pi SDK development and test dependencies to 1.7.0, including the resolved SDK package graph. The router does not use the telemetry settings APIs removed in 1.7.0, and its `after_provider_response` fallback handling still receives the failing status it depends on. Verified against an actual Pi 1.7.0 host with the `pi-sdk-behavior-v2` smoke contract.

## [0.5.16] - 2026-11-23

### Changed

- Update the Pi SDK development and test dependencies to 1.6.0, including the resolved SDK package graph.

## [0.5.15] - 2026-11-18

### Changed

- Update the Pi SDK development and test dependencies to 1.5.2, including the resolved SDK package graph.

## [0.5.14] - 2026-11-18

### Fixed

- Write `config.json` and `state.json` to a same-directory temporary file, fsync it, then atomically rename it into place, preserving the previous file if a write or rename fails. A failed save no longer risks truncating the user's hand-authored pool weights.

## [0.5.13] - 2026-11-08

### Fixed

- Write `ledger.json` to a same-directory temporary file, fsync it, then atomically rename it into place, preserving the previous ledger if a write or rename fails.

## [0.5.12] - 2026-11-08

### Fixed

- Start a session, fall back, and report status even when `ledger.json` or `state.json` is truncated or hand-edited. Those router-written files now degrade to their defaults and are rewritten on the next save, instead of raising an uncaught `SyntaxError` that aborted the extension handler. Only a JSON parse error is treated as damaged data: filesystem read errors such as `EACCES`, `EIO` or `EMFILE` still surface, so a ledger that cannot be read is never mistaken for an empty one and overwritten on the next commit. An unreadable `config.json` still surfaces a config warning.

## [0.5.11] - 2026-11-07

### Changed

- Pin the Pi SDK dev/test dependencies to 1.5.0, align TypeBox with the host, and preserve the tool action enum schema typing.

## [0.5.10] - 2026-11-02

### Changed

- Restore the latest saved selection by scanning session history backward without copying the full entry list.

## [0.5.9] - 2026-10-20

### Fixed

- Remove the duplicate `if:` key on the release job so GitHub can parse and dispatch `auto-release.yml` again. Releases stay behind the manual `workflow_dispatch` authorization and do not run on merge.

## [0.5.8] - 2026-10-16

### Changed

- Update the Pi SDK dev/test dependencies to 1.2.0 and handle custom `before_agent_start` events.

## [0.5.7] - 2026-10-12

### Changed

- Pin the Pi SDK 1.1.0 dev/test dependencies and verify the extension in the actual Pi host.

## [0.5.6] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.5.5] - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.5.4 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.5.3 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.5.2 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.5.1 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## [0.5.0] - 2026-09-13

### Added

- Add read-only `/model-router:diagnostics` command and `model_router_config` action `diagnostics` to report session boundary restore/reselect intent and persisted selection warnings without switching models.
- Document diagnostics versus status versus next in `docs/usage.md`.

## [0.4.5] - 2026-08-22

### Changed

- Merge the 2026-08-22 managed OSS dependency and maintenance PR batch.

## [0.4.4] - 2026-08-04

### Changed

- Bump package version for the Discord release webhook verification.

## [0.4.3] - 2026-07-20

### Changed

- Bump package version to `0.4.3` for the next patch release.

## [0.4.2] - 2026-07-04

### Added

- Add Buy Me a Coffee sponsor button to README and native GitHub funding link via `.github/FUNDING.yml`.

## [0.4.1] - 2026-06-30

### Changed

- Align README with Pi OSS minimal-docs policy: add Quick start, Package contents, Release, Links, and License sections.
- Move detailed configuration and command docs to `docs/usage.md`.
- Add `docs/release.md` for maintainer release workflow.

## [0.4.0] - 2026-06-08

### Added

- Colon flat Pi commands for model-router actions (`/model-router:status`, `/model-router:next`, `/model-router:configure`) while keeping legacy `/model-router` space dispatch available as deprecated aliases.

## [0.3.2] - 2026-06-07

### Added

- Add `SECURITY.md` with vulnerability reporting instructions.
- Link Security section in README.

## [0.3.1] - 2026-06-06

### Fixed

- `ci.yml`: downgraded `actions/checkout@v6` / `actions/setup-node@v6` → `@v4` (v6 does not exist).
- `ci.yml`: added `branches: [main]` filter to `pull_request` trigger.
- `auto-release.yml`: replaced pinned SHA with `actions/checkout@v4`.
- `publish.yml`: replaced pinned SHAs with `@v4`, fixed concurrency key to include `inputs.ref`.

## 0.3.0 - 2026-05-31

- Define a session boundary policy that restores on `startup`/`resume` and reselects on `new`/`reload`/`fork` by default.
- Add `/model-router next` to reselect a weighted model without starting a new session.
- Record boundary reasons (for example `next` or `config`) in status output.
- Clarify manual model overrides: manual `/model` picks persist until the next router boundary.
