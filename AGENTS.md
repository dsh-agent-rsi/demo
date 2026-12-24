# AGENTS.md

Instructions for AI coding agents operating `dsh-agent-rsi/demo`.

## Objective

Run reproducible Agent Harness RSI experiments on the local MiniShop SQLite dataset using the four core `@dsh-agent-rsi/*` CLIs (`replay`, `eval`, `reader`, `orchestrator`) over JSON v1.

> **Positioning**: `demo` is a minimal teaching/verification entry into the AI-first `dsh-agent-rsi` infrastructure ([Design Philosophy](https://dsh-agent-rsi.github.io/introduction/design-philosophy.html) · [Autonomous Researcher Guide](https://dsh-agent-rsi.github.io/agent-integration/autonomous-researcher-guide.html)). Its presets, simulated model, and 12-task split do not limit how frontier agents may use the core tools for open-ended research (Mode A or Mode B).

## Safe Workflow (Execute in Order)

1. **Check layered readiness (read-only, zero API cost)**:
   ```bash
   npm run doctor -- --json
   ```
   Check `commandAvailability`, `credentialHints` (existence-only; never reads secrets), `authCheck` (`"not_checked"` by default; `--verify-auth` is `cli_probe_only` / `dsh --help` only), and `modes.<mode>.{runtimeAvailable,providerConfigured,authenticationVerified,proposerConfigured,readyToExecute}`.

2. **Preview execution count and cost (safe default, zero API cost)**:
   ```bash
   npm run quick -- --account --json
   npm run minimal -- --model deepseek-flash --json
   ```
   *(On Windows PowerShell, use `npm.cmd run ... -- ...` or `node --disable-warning=ExperimentalWarning scripts/run.mjs ...` because `npm.ps1` can drop forwarded `--` flags.)*

3. **Verify toolchain offline (zero API cost)**:
   ```bash
   npm run offline -- --json
   ```
   Inspect `runId`, `outcome` (`search`, `validation`, `holdout`, `overall`, `validationPassedCandidates`, `selectedCandidateId`, `selectionReason`, `holdoutSkipReason`), `models` (`recordSource`, `evaluateSource`, `aligned`), `dbIntegrity.verified`, `budgetSummary` (`costKnown`, `knownCostUsd`, `billableUsageComplete`, `telemetryComplete`, `usageMissingCounts`, `replay`, `proposer`), `candidates`, and `reportFiles` (relative links).

4. **Run live RSI only when explicitly requested and budgeted (requires `--live`)**:
   *(Optional flags: `--run-id <ID>` to label a run under `.demo/runs/<mode>/<runId>/`, and `--no-early-stop` to keep optimizing for efficiency after a 100% Search pass rate.)*
   - Quick mode (12 max executions, L1 preset selection):
     ```bash
     npm run quick -- --live --account --max-total-model-calls 60 --json
     ```
   - Minimal mode (54 max executions, Canary enabled, L1 preset selection):
     ```bash
     npm run minimal -- --live --account --max-cost-usd 0.50 --json
     ```
   - Autonomous mode (L2 dynamic prompt generation via external CLI in isolated temp cwd):
     ```bash
     DSH_DEMO_PROPOSER_CMD="<cmd>" npm run autonomous -- --live --account --max-total-model-calls 300 --json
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
- **Do NOT read or leak `evaluators/answers.json` or Holdout tasks** when acting as a proposer.
- **Do NOT modify `evaluators/*`, `datasets/minishop/*`, or `.demo/runs/*/*/archive/candidates/*/harness/*`** during an active campaign — `freezeEvalSpecs` and `verifyHarnessSnapshot` fail closed.
- **Do NOT bypass `harness/tools/readonly-sql.mjs`**, `--permission-mode read-only`, or the `readonly-workspace` diff gate.
- **Note**: `dsh-replay record` ignores `--max-steps`; `--max-steps` applies to `compare`/`run` branches only.
- **Note on optimization tiers**: `offline`/`quick`/`minimal` are **L1** (preset selection). `autonomous` targets **L2** (dynamic prompt generation). **L3** (structural/tool/multi-agent harness rewriting) is out of scope for this starter demo.
