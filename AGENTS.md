# AGENTS.md

Instructions for AI coding agents operating `dsh-agent-rsi/demo`.

## Objective

Run reproducible Agent Harness RSI experiments on the local MiniShop SQLite dataset using the four core `@dsh-agent-rsi/*` CLIs (`replay`, `eval`, `reader`, `orchestrator`) over JSON v1.

## Safe Workflow (Execute in Order)

1. **Check environment (read-only)**:
   ```bash
   npm run doctor -- --json
   ```
   Confirm `readiness.offline === true` before running any experiment. For `minimal` or `autonomous`, confirm `readiness.minimal === true` (`dsh` installed and authenticated).

2. **Verify toolchain offline (zero model cost)**:
   ```bash
   npm run offline -- --json
   ```
   Inspect the JSON summary (`headline`, `bestCandidateId`, `candidates`, `holdout`, `reportFiles`).

3. **Run live RSI only when explicitly requested and budgeted**:
   - Minimal mode (built-in deterministic proposer):
     ```bash
     node --disable-warning=ExperimentalWarning scripts/run.mjs minimal --max-rounds 2 --max-candidates 2 --json
     ```
   - Autonomous mode (external CLI proposer):
     ```bash
     DSH_DEMO_PROPOSER_CMD="<cmd>" node --disable-warning=ExperimentalWarning scripts/run.mjs autonomous --max-rounds 3 --max-candidates 6 --json
     ```
   - Respect `--repeats`, `--max-steps`, `--max-rounds`, `--max-candidates`, and `--max-replay-calls`.

4. **Reset generated state cleanly when done**:
   ```bash
   npm run reset
   ```

## Hard Boundaries (Never Violate)

- **Do NOT read or leak `evaluators/answers.json` or Holdout tasks into candidate prompts** when acting as a proposer or optimizing a harness.
- **Do NOT modify `evaluators/*`, `datasets/minishop/*`, or `.demo/runs/*/archive/candidates/*/harness/*`** during an active campaign — `dsh-orchestrator` enforces `freezeEvalSpecs` and SHA-256 `verifyHarnessSnapshot` and will halt with `eval_tampered` / `harness_tampered`.
- **Do NOT bypass `harness/tools/readonly-sql.mjs`** or disable `PRAGMA query_only = ON` / `readOnly: true`.
- **Do NOT fabricate improvements**: report `rejected`, `inconclusive`, or `error` outcomes honestly when real models do not improve.
- **Do NOT claim statistical significance** on MiniShop's 6/3/3 splits when `mcnemar.underpowered === true`.

## Key Files

- `datasets/minishop/tasks.json` — 12 task prompts (6 search / 3 validation / 3 holdout), zero ground-truth answers
- `harness/tools/readonly-sql.mjs` — enforced read-only SQLite CLI
- `campaigns/{offline,minimal,autonomous}.yaml` — orchestrator campaign configs and defaults
- `proposers/{deterministic,external}.mjs` — Orchestrator External Proposer Contract adapters
- `evaluators/evaluation.yaml` & `evaluators/sql-result.mjs` — isolated grader (frozen during campaigns)
