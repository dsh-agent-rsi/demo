# Changelog

All notable changes to `@dsh-agent-rsi/demo` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **Terminal-Bench `v4.1.0` Fresh-Episode P0 integration** (hybrid Node.js Adapter + optional Harbor CLI `>=0.31.0` + local Docker backend), keeping MiniShop SQLite and the 4 core `@dsh-agent-rsi/*` packages untouched:
  - Pinned manifest (`datasets/terminal-bench/manifest.json`) locked to `harbor-framework/terminal-bench` tag `v4.1.0` (`4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`), P0 `smoke` 2/1/1 split (`bun-sourcemap-leak`, `session-window-debug` / `risk-scorer-replay` / `mvcc-lsm-compaction`), multi-service exclusion rationale, and public benchmark contamination disclosure.
  - On-demand Git sparse-checkout fetcher (`scripts/tbench-fetch.mjs`, `npm run tbench:fetch`) into Host Vault (`.demo/vault/benchmarks/terminal-bench-4.1/`, mode `0700`) with exact commit and SHA-256 directory verification.
  - Thin Python Harbor agent subclass (`integrations/harbor/dsh_rsi_agent.py`) extending Harbor's official `DeepSeekHarness` plus container-side Cordis plugin (`integrations/harbor/dsh_rsi_cordis_plugin.mjs`) for candidate `system` prompt injection, safe Cordis `patch` merging (blocking protected IDs `llm-pi-ai`, `agent-default-model`, `dsh-rsi-harness-injector`), path-traversal/symlink guards, and hard `maxSteps`/`maxTreeSteps` caps.
  - JSON v1 Fresh-Episode replay bridge (`scripts/lib/harbor-replay.mjs`) supporting `compare` and `inspect`, 5-field `dsh-events.jsonl` token usage parsing (preserving `null`), Harbor `reward.json > reward.txt` precedence + multi-metric + `ctrf.json` support, 8 bounded failure categories (`none`, `task_failed`, `verifier_error`, `environment_error`, `agent_setup_error`, `api_error`, `timeout`, `step_limit`), thinking-stream stripping, and secret redaction.
  - Fail-closed Terminal-Bench evaluator (`evaluators/terminal-bench/{evaluation.yaml,tbench-reward.mjs}`), baseline & L1 preset prompts (`harness/terminal-bench/`), campaigns (`campaigns/tbench-{smoke,autonomous}.yaml`), and runner (`scripts/lib/tbench-runner.mjs`).
  - CLI commands `npm run tbench:fetch`, `npm run tbench:doctor` (with zero-API-cost `--verify-oracle` NOP+Oracle Docker self-check), `npm run tbench:smoke`, and `npm run tbench:autonomous` (safe dry-run by default; `--account` refused in favor of API keys / `--api-key-name` / `--base-url` proxy).
  - Unit & stub-Harbor end-to-end test coverage in `tests/terminal-bench.test.mjs` and `tests/test_dsh_rsi_agent.py`.
  - Host public CA bundle passthrough (`extra_ca_certs_file` / `NODE_EXTRA_CA_CERTS`) and pinned DSH runtime tarball caching (`runtime_cache_dir`, `.demo/cache/dsh-runtime/`, disable via `DSH_TBENCH_DISABLE_CACHE=1`) in `DshRsiHarborAgent`.
  - Live per-arm `stderr` progress lines in `scripts/lib/harbor-replay.mjs` (suppress with `DSH_TBENCH_QUIET=1`), cached `uvx` / custom-bin Harbor semver probing, and `firstCandidateMinCalls` reserve warning in dry-run previews.
  - Real-time cross-process progress streaming across `@dsh-agent-rsi/orchestrator`'s `spawnSync` boundary (`DSH_TBENCH_PROGRESS_FILE` + `spawnBinAsync` / `spawnJsonToolAsync` + `createProgressTailer`).
  - Zero-cost offline 4-scenario matrix (`--scenario improved|overfit|maintained|regression` on `npm run offline`) demonstrating Search improvement, Validation overfitting rejection, Occam tie-break (`seed_preferred_over_admitted`), and `maxRegressions: 0` blocking without API spend.
  - P1 stratified Terminal-Bench `v4.1.0` `quick` preset (`6/3/3` = 12 single-service CPU tasks across Software, ML, and Operations) plus `npm run tbench:quick` and automatic `maxReplayCalls` scaling in `scripts/lib/tbench-runner.mjs`.
  - Sanitized real cloud reference archive `examples/tbench-smoke-p0-30s/` (from `p0-smoke-30s` live `deepseek-flash` execution on 2026-12-26) and `tbench-progress.log` export support in `npm run export`.

### Changed
- Clarified **Operation Surfaces** (`Preset Selection`, `Dynamic Prompt Synthesis`, `Structural Cordis Patch`) in `README.md`, `README.zh-CN.md`, and `AGENTS.md` to eliminate numbering conflicts with the website's canonical RSI Research Levels (`L1` Harness Optimization, `L2` Autonomous Agent Architecture Design, `L3` Recursive Meta-Improvement).
- Isolated `DSH_RSI_QUOTA_REGISTRY` per run inside `.demo/runs/offline/<runId>/quota-registry.json` for simulated `npm run offline` runs when unset, preventing cross-scenario quota collisions and keeping host `~/.dsh` untouched.
- `proposers/external.mjs` strips `DSH_TBENCH_*`, `DSH_DEMO_HOME`, `DSH_REPLAY_BIN`, `DSH_EVAL_BIN`, and `DSH_READER_BIN` from child environments and tailors optimizer prompt boundaries for `dataset: "terminal-bench"` (exposing only `<runDir>/public-search-tasks/`).
- `scripts/lib/progress.mjs` renders explicit `fresh_episode` / `harbor-docker` badges, public benchmark contamination disclosures, `Holdout Verification (Fresh Episode)` labels, `evaluate=... (fresh_episode)` (omitting inapplicable `record`), and offline `Scenario` metadata.
- `scripts/lib/preflight-check.mjs` also flags Terminal-Bench verifier path references (`/logs/verifier`, `reward.json|txt`, `test_outputs.py`).
- Updated Terminal-Bench live doc examples to use `--max-steps 30 --max-total-model-calls 240 --max-cost-usd 1.00` (`tbench:smoke`) and `--max-steps 30 --max-total-model-calls 450 --max-cost-usd 2.00` (`tbench:autonomous`), and added the 3-tier Demo experience roadmap.

### Fixed
- Fixed `classifyHarborTrial()` in `scripts/lib/harbor-replay.mjs` so clean Cordis `maxSteps` stops (`NonZeroAgentExitCodeError` + `stepLimited` + `terminalReasonKind === 'blocked'`) report `step_limit` with the verifier reward instead of `environment_error` / `error`.
- Fixed `extractObservedModels()` for `executionMode: 'fresh_episode'` to emit `record: null` and `recordSource: 'not_applicable'` instead of inferring a non-existent record model.
- Hardened DSH runtime cache lifecycle in `integrations/harbor/dsh_rsi_agent.py` (guarding `cache_file.is_file()`, `upload_file`, `chmod 644`, `probe`, and cleanup; moving remote tarball `rm -f` to root `finally:` for sticky `/tmp`), degraded gracefully in `harbor-replay.mjs` when cache path is blocked (`EEXIST`), and prevented `spawnBinAsync` hangs on surviving grandchild stdio pipes.
- Quoted `process.execPath` and script paths in `tests/terminal-bench.test.mjs` for Windows installs under `C:\Program Files\nodejs\`.

## [0.3.1] - 2026-12-24

### Added
- `npm run export` (`scripts/run.mjs export --out <DIR> [--mode <MODE>] [--run-id <ID>] [--force]`) to copy a run's `reports/`, `archive/` (excluding `wt/`), and metadata into a persistent directory with portable relative links and traversal/overlap/non-empty guards.
- Per-run directory isolation under `.demo/runs/<mode>/<runId>/` with `--run-id <ID>` and `--mode <MODE>` flags (`scripts/lib/paths.mjs`).
- `--no-early-stop` flag (and `DSH_DEMO_STOP_ON_PERFECT=0|false`) to disable the built-in proposer's 100% Search pass-rate early stop for efficiency-focused experiments.
- Per-field missing telemetry tracking (`USAGE_TOKEN_FIELDS`, `createRecordBudget`, `usageMissingCounts`), separating `billableUsageComplete` (billing-required fields) from `telemetryComplete` / `usageComplete` (all 5 token fields).
- Explicit outcome selection and skip diagnostics in `scripts/lib/outcome.mjs`: `selectedCandidateId`, `admittedCandidates`, `validationPassedCandidates`, `selectionReason`, `holdoutSkipReason`, and `holdoutSkipMessage`.
- Model provenance tracking (`recordSource`, `evaluateSource`, `recordObserved`, `evaluateObserved`: `'observed' | 'inferred' | 'unknown'`) in `scripts/lib/campaign-builder.mjs`.

### Changed
- Upgraded `@dsh-agent-rsi/eval` to `0.4.1` and `@dsh-agent-rsi/orchestrator` to `0.4.1` (keeping `@dsh-agent-rsi/replay@0.4.0` and `@dsh-agent-rsi/reader@0.3.0`).
- `scripts/doctor.mjs` now separates `commandAvailability`, `credentialHints` (existence-only checks including `.credentials.yaml`, `.credentials.yml`, `credentials.*`, `auth.json`, `account.json`, and `settings.yaml` without reading secrets), and `authCheck` (`--verify-auth` clearly labeled as `cli_probe_only` / `dsh --help` only); table header updated from `Provider` to `CredHint`.
- `scripts/lib/progress.mjs` renders `Run ID`, separate `Validation passed` and `Final selected` (`selectionReason`), accurate `Skipped (<holdoutSkipReason>): <holdoutSkipMessage>`, `Paired Δ` when present, `(inferred)` model labels, missing telemetry field counts, and relative POSIX report links instead of runtime absolute paths.
- Single-sourced CLI help version from `package.json` and documented that `maxModelCallsUpperBound` in `scripts/lib/pricing.mjs` assumes `maxSteps` for record arms even though `dsh-replay record` ignores `--max-steps`.

### Fixed
- Resolved both absolute (`orchestrator@0.4.0`) and archive-relative (`orchestrator@0.4.1`) `holdout.reportPath` values against `archiveDir` in `summarizeRun` and `runExport` (`scripts/run.mjs`) so exported `summary.json` links remain portable.
- Fixed multi-candidate budget loop premature stop by recomputing per-candidate replay requirements (`computeCandidateReplayRequirements`, accounting for canary reuse, Search, Validation, and Holdout reserve) between rounds and inspecting `orchestrator`'s `budgetExhaustedDimension === 'maxReplayCalls'` (with fallback for `orchestrator@0.4.0`).
- Restricted deterministic proposer 100% pass-rate early stop (`isEligibleForPerfectEarlyStop`) to eligible, validation-passing candidates so validation-rejected candidates can no longer terminate search prematurely.
- Fixed outcome reporting when `bestId === 'seed'` with admitted candidate(s) to report `overall: 'maintained'` with tie-break `selectionReason: 'seed_preferred_over_admitted'` and `holdoutSkipReason: 'seed_preferred'` instead of `inconclusive` / "no candidate passed".
- Kept all-`null` optional token fields (e.g., 9/9 `reasoningTokens: null`) as `null` instead of coercing them to `0`, and noted that unreported optional telemetry does not imply extra billing.
- Fixed `extractObservedModels` to return `aligned: null` unless both record and evaluate sides are runtime-observed (instead of falsely returning `aligned: true` on empty records with `account=true`), and included Holdout `replay-compare.json` artifacts.

## [0.3.0] - 2026-12-24

### Added
- Persistent Git proposer workspace option and Search-only `searchTaskSummaries` feedback in `proposers/external.mjs` and `scripts/lib/campaign-builder.mjs`.
- Split macOS CI job into scheduled/manual `.github/workflows/ci-macos.yml` to avoid hosted ARM64 runner timeouts.

### Changed
- Upgraded core dependencies to `@dsh-agent-rsi/replay@0.4.0`, `@dsh-agent-rsi/eval@0.4.0`, and `@dsh-agent-rsi/orchestrator@0.4.0` (keeping `@dsh-agent-rsi/reader@0.3.0`).
- Made paid modes (`quick`, `minimal`, `autonomous`) safe preview-by-default requiring explicit `--live`.
- Hardened budget guards to fail closed on missing token usage or unmetered proposer calls, tightened validation verdict reporting, and aligned `README`, `README.zh-CN.md`, and `AGENTS.md` with AI-first positioning.

## [0.2.0] - 2026-12-23

### Added
- `npm run quick` (`--quick`) 12-execution smoke mode (`2` Search / `1` Validation / `1` Holdout, `1` candidate, `1` round), cutting worst-case task executions by ~78% vs `minimal`.
- `--dry-run` stage-by-stage task execution, Canary, model-call ceiling, and dated reference cost planner (`scripts/lib/pricing.mjs`).
- Runtime budget guards `--max-total-model-calls` and `--max-cost-usd` (with explicit error when model pricing is unknown unless custom `--input-price-per-1m` / `--output-price-per-1m` are supplied).
- L1 **Canary** fast-fail screening enabled in `campaigns/{offline,minimal,autonomous}.yaml` (`search-monthly-net-paid`, `search-repeat-purchase-rate`).
- Honest 5-state experiment outcome classifier (`scripts/lib/outcome.mjs`): `improved`, `cost_improved`, `maintained`, `regressed`, `inconclusive`.
- Read-only enforcement & integrity verification: `--permission-mode read-only` on `dsh-replay record`, required `readonly-workspace` diff gate (`max_files: 0`) in `evaluators/evaluation.yaml`, canonical MiniShop DB SHA-256 verification after every recorded task, inside `evaluators/sql-result.mjs` (`db_tampered`), and after campaign completion.
- Isolated temporary `cwd` for external CLI optimizers in `proposers/external.mjs`.
- `.dsh-demo-root` marker and allowlist protection in `scripts/reset.mjs` so unrelated files or unmarked `DSH_DEMO_HOME` directories are never deleted.
- Explicit **L1 / L2 / L3** research capability framing in docs and reports.

### Changed
- Fixed `buildHeadline` so pass-rate ties (`maintained`) and `inconclusive`/`regressed` holdouts are never misreported as `"verified improvement"`.
- Upgraded `scripts/doctor.mjs` to separate `runtimeAvailable`, `providerConfigured`, `authenticationVerified` (`"not_checked"` by default), `proposerConfigured` (`autonomous` requires explicit `DSH_DEMO_PROPOSER_CMD`), and `readyToExecute`.
- Updated `scripts/lib/progress.mjs` reports to include outcome verdicts, L1/L2 tier, DB integrity status, and execution/budget summary.

## [0.1.0] - 2026-12-23

### Added
- Deterministic **MiniShop SQLite** dataset (`datasets/minishop/`) built on Node.js 22 built-in `node:sqlite` (`schema.sql`, `generate.mjs` with fixed seed `20260401`, and 12 `tasks.json` prompts split 6 Search / 3 Validation / 3 Holdout with 3 Easy / 5 Medium / 4 Hard).
- Cross-platform read-only SQLite tool (`harness/tools/readonly-sql.mjs`) with comment/literal-aware statement validation, forbidden write-keyword blocking, `readOnly: true`, and `PRAGMA query_only = ON`.
- Baseline prompt (`harness/baseline/system.md`) and targeted harness presets (`schema-first`, `semantic-verify`, `strict-audit`).
- Isolated grader (`evaluators/answers.json`, `evaluators/evaluation.yaml`, `evaluators/sql-result.mjs`) that re-executes submitted read-only SQL, verifies reported rows against actual execution, and classifies failure categories.
- Deterministic (`proposers/deterministic.mjs`) and external CLI (`proposers/external.mjs`) Orchestrator proposer adapters.
- Campaign configurations (`campaigns/{offline,minimal,autonomous}.yaml`) enforcing `mutation`, `preflight`, `freezeEvalSpecs`, `admission`, `regression_gate`, and Fresh-Seed `holdout`.
- Unified CLI (`scripts/run.mjs`, `scripts/doctor.mjs`, `scripts/reset.mjs`) supporting `offline`, `minimal`, `autonomous`, `report`, `doctor`, and `reset`, generating `dsh-reader` and XSS-isolated `demo-summary.{html,md}` reports.
- Bilingual documentation (`README.md`, `README.zh-CN.md`), `AGENTS.md`, cross-platform GitHub Actions CI (`ubuntu-latest`, `macos-latest`, `windows-latest`), and `node:test` test suite.
