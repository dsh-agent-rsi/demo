# AGENTS.md

Instructions for AI coding agents operating `dsh-agent-rsi/demo`.

## Objective

Run reproducible Agent Harness RSI experiments on either:
- **MiniShop SQLite** (default, Checkpoint Replay) or
- **Terminal-Bench `v4.1.0`** (opt-in, Fresh-Episode Docker via optional Harbor CLI)

using the four core `@dsh-agent-rsi/*` CLIs (`replay`, `eval`, `reader`, `orchestrator`) over JSON v1.

> **Positioning**: `demo` is a minimal teaching/verification entry into the AI-first `dsh-agent-rsi` infrastructure ([Design Philosophy](https://dsh-agent-rsi.github.io/introduction/design-philosophy.html) · [Autonomous Researcher Guide](https://dsh-agent-rsi.github.io/agent-integration/autonomous-researcher-guide.html)). Its presets, simulated model, and starter splits do not limit how frontier agents may use the core tools for open-ended research (Mode A or Mode B).

## Safe Workflow (Execute in Order)

1. **Check layered readiness (read-only, zero API cost)**:
   ```bash
   npm run doctor -- --json
   # For Terminal-Bench v4.1.0 (Docker + Harbor CLI/uvx + Host Vault + API key policy):
   npm run tbench:doctor -- --json
   ```
   Check `commandAvailability`, `credentialHints` (existence-only; never reads secrets), `authCheck` (`"not_checked"` by default; `--verify-auth` is `cli_probe_only` / `dsh --help` only), and `modes.<mode>.{runtimeAvailable,providerConfigured,authenticationVerified,proposerConfigured,readyToExecute}` (or `terminalBench.modes.<mode>`).

2. **Preview execution count and cost (safe default, zero API cost)**:
   ```bash
   npm run quick -- --account --json
   npm run minimal -- --model deepseek-flash --json
   npm run tbench:smoke -- --model deepseek-flash --json
   npm run tbench:quick -- --model deepseek-flash --json
   ```
   *(On Windows PowerShell, use `npm.cmd run ... -- ...` or `node --disable-warning=ExperimentalWarning scripts/run.mjs ...` because `npm.ps1` can drop forwarded `--` flags.)*

3. **Verify toolchain with zero API cost**:
   - MiniShop offline loop (all 4 RSI outcomes/gates: `improved`, `overfit`, `maintained`, `regression`):
     ```bash
     npm run offline -- --json
     npm run offline -- --scenario overfit --json
     npm run offline -- --scenario maintained --json
     npm run offline -- --scenario regression --json
     ```
   - Terminal-Bench v4.1.0 fetch + Docker Oracle/NOP self-check:
     ```bash
     npm run tbench:fetch -- --json
     # Or P1 stratified quick split (6/3/3 = 12 tasks):
     npm run tbench:fetch -- --preset quick --json
     npm run tbench:doctor -- --verify-oracle --task bun-sourcemap-leak --json
     ```
   - Reference cloud execution archive (no API cost to inspect): `examples/tbench-smoke-p0-30s/` (`p0-smoke-30s`, `fresh_episode`, `maintained`, `$0.2361` peak / `$0.1180` off-peak).
   Inspect `runId`, `executionMode` (`"checkpoint_fork"` vs `"fresh_episode"`), `outcome` (`search`, `validation`, `holdout`, `overall`, `validationPassedCandidates`, `selectedCandidateId`, `selectionReason`, `holdoutSkipReason`), `models` (`recordSource`, `evaluateSource`, `aligned`), `dbIntegrity.verified`, `budgetSummary` (`costKnown`, `knownCostUsd`, `billableUsageComplete`, `telemetryComplete`, `usageMissingCounts`, `replay`, `proposer`), `candidates`, and `reportFiles` (relative links).

4. **Run live RSI only when explicitly requested and budgeted (requires `--live`)**:
   *(Optional flags: `--run-id <ID>` to label a run under `.demo/runs/<mode>/<runId>/`, and `--no-early-stop` to keep optimizing for efficiency after a 100% Search pass rate.)*
   - MiniShop Quick mode (12 max executions, Preset Selection — canonical L1 starter):
     ```bash
     npm run quick -- --live --account --max-total-model-calls 60 --json
     ```
   - MiniShop Minimal mode (54 max executions, Canary enabled, Preset Selection — canonical L1 starter):
     ```bash
     npm run minimal -- --live --account --max-cost-usd 0.50 --json
     ```
   - MiniShop Autonomous mode (Dynamic Prompt Synthesis via external CLI in isolated temp cwd — canonical L1):
     ```bash
     DSH_DEMO_PROPOSER_CMD="<cmd>" npm run autonomous -- --live --account --max-total-model-calls 300 --json
     ```
   - Terminal-Bench P0 Smoke mode (8 max Fresh-Episode arms, API key or `--base-url` ONLY — `--account` is refused):
     ```bash
     DEEPSEEK_API_KEY="sk-..." npm run tbench:smoke -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 240 --max-cost-usd 1.00 --json
     ```
   - Terminal-Bench P1 Quick mode (24 max Fresh-Episode arms, 6/3/3 stratified split):
     ```bash
     DEEPSEEK_API_KEY="sk-..." npm run tbench:quick -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 720 --max-cost-usd 2.00 --json
     ```
   - Terminal-Bench Autonomous mode (Dynamic Prompt Synthesis external CLI seeing only `<runDir>/public-search-tasks/` — canonical L1):
     ```bash
     DEEPSEEK_API_KEY="sk-..." DSH_DEMO_PROPOSER_CMD="<cmd>" npm run tbench:autonomous -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 450 --max-cost-usd 2.00 --json
     ```

5. **Export a portable copy before resetting (if you need to keep reports)**:
   ```bash
   npm run export -- --out ./saved-run
   ```
   Copies `reports/`, `archive/` (excluding `wt/`), and metadata with portable relative links.

6. **Reset generated state safely when done**:
   ```bash
   npm run reset
   ```
   Both initialization (e.g. `DSH_DEMO_HOME`) and `reset` refuse non-empty directories lacking a valid `.dsh-demo-root` marker, and `reset` skips unrelated files.

## Hard Boundaries (Never Violate)

- **Never report a `maintained` tie as an improvement.** Always read `outcome.overall` / `outcome.search` / `outcome.validation` / `outcome.holdout`.
- **Never conflate `validationPassedCandidates` with `selectedCandidateId`.** When `seed` wins an Occam tie-break, check `outcome.selectionReason` (`"seed_preferred_over_admitted"`) and `outcome.holdoutSkipReason` (`"seed_preferred"`).
- **Never treat missing token usage or unmetered proposer calls as `$0`.** Check `budgetSummary.costKnown`, `budgetSummary.billableUsageComplete`, `budgetSummary.telemetryComplete`, `budgetSummary.usageMissingCounts`, and `budgetSummary.proposer.unmeteredCalls`. Never coerce missing optional telemetry (e.g. `reasoningTokens: null`) to `0` or claim it implies extra billing.
- **Never treat config-inferred model names as runtime-observed.** Inspect `models.recordSource` / `models.evaluateSource` and `models.aligned` (`null` when runtime observations are absent).
- **Never present Terminal-Bench `fresh_episode` runs as Checkpoint Replay forks.** Always preserve and report `executionMode: "fresh_episode"`, `environmentBackend: "harbor-docker"`, and public benchmark contamination disclosures.
- **Never use `--account` or mount host `~/.dsh` into Terminal-Bench containers.** Use an API key env var (or `--api-key-name <VAR>`) or a trusted `--base-url` proxy.
- **Do NOT read or leak `evaluators/answers.json`, `.demo/vault/**`, `solution/`, `tests/`, Validation tasks, or Holdout tasks** when acting as a proposer/Research Agent. On Terminal-Bench, only read `<runDir>/public-search-tasks/` and Search-only diagnostics.
- **Do NOT modify `evaluators/*`, `datasets/minishop/*`, `datasets/terminal-bench/*`, or `.demo/runs/*/*/archive/candidates/*/harness/*`** during an active campaign — `freezeEvalSpecs` and `verifyHarnessSnapshot` fail closed.
- **Do NOT bypass `harness/tools/readonly-sql.mjs`**, `--permission-mode read-only`, `readonly-workspace`, or `DshRsiHarborAgent` protected Cordis patch IDs (`llm-pi-ai`, `agent-default-model`, `dsh-rsi-harness-injector`).
- **Note**: `dsh-replay record` ignores `--max-steps`; `--max-steps` applies to MiniShop `compare`/`run` branches and Terminal-Bench `dsh_rsi_cordis_plugin` arms.
- **Note on operation surfaces vs. canonical RSI levels**: `offline`/`quick`/`minimal`/`tbench-smoke`/`tbench-quick` use **Preset Selection** (canonical **L1** starter). `autonomous`/`tbench-autonomous` use **Dynamic Prompt Synthesis** (canonical **L1**). `DshRsiHarborAgent` also supports safe **Structural Cordis Patch** (`patch`/`files` injection — canonical **L1 → L2** surface), though autonomous structural search and canonical **L3** (recursive meta-improvement) remain outside starter demo presets.
