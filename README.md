# DSH Agent RSI Demo

[简体中文](README.zh-CN.md) · [AGENTS.md](AGENTS.md) · [Changelog](CHANGELOG.md)

The fifth core repository of [`dsh-agent-rsi`](https://github.com/dsh-agent-rsi) (an AI-first, agent-native experimental infrastructure for recursive self-improvement — [Design Philosophy](https://dsh-agent-rsi.github.io/introduction/design-philosophy.html) · [Autonomous Researcher Guide](https://dsh-agent-rsi.github.io/agent-integration/autonomous-researcher-guide.html)): a minimal runnable, cross-platform demo built on a deterministic local **MiniShop SQLite** dataset.

> **Scope note**: `demo`'s preset strategies, simulated model, and 12-task MiniShop split exist for teaching, reproducibility, and low-cost verification. They do **not** represent the capability ceiling or final research paradigm of DSH Agent RSI.

Unlike the [static offline demo](https://github.com/dsh-agent-rsi/dsh-agent-rsi.github.io/tree/main/examples/offline-rsi-demo) (which replays pre-recorded JSON fixtures through `eval` and `reader`), this repository wires together all four core tools over JSON v1:

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay) (`0.4.0`) — project-scoped Git checkpoints, graded diagnostic inspection & controlled A/B forks
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval) (`0.4.0`) — isolated deterministic SQL result grading, `readonly-workspace` diff gate, cost accounting & statistical aggregation
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader) (`0.3.0`) — XSS-isolated HTML & Markdown reports
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator) (`0.4.0`) — trust-region mutation budgets, immutable harness snapshots, L0 preflight, L1 **Canary** fast-fail screening, Search/Validation gating, v2 append-only ledger & Fresh-Seed Holdout verification

Requires **Node.js >= 22** (built-in `node:sqlite`, zero native C++ build steps) and **Git**. Works on **Linux, macOS, and Windows**.

## Four Run Modes

| Mode | Model calls | Worst-case arms | Cost | Goal |
| --- | --- | --- | --- | --- |
| `offline` | Simulated model executing real SQL against MiniShop SQLite | — | Free | Verify the entire `orchestrator → eval → reader` loop with zero API keys |
| `quick` | Real `dsh` model + built-in L1 proposer (`2/1/1` split, 1 candidate) | **12** | Lowest (~78% fewer runs) | First low-cost end-to-end live RSI experiment |
| `minimal` | Real `dsh` model + built-in L1 proposer (`6/3/3` split, 2 candidates, **Canary**) | **54** | Low | Full MiniShop live RSI experiment |
| `autonomous` | Real `dsh` model + external CLI L2 optimizer (`6/3/3` split, **Canary**) | **126** | Controlled | Autonomous dynamic prompt optimization loop |

## Research Capability Levels (L1 / L2 / L3)

| Level | Capability | Status in `demo` |
| --- | --- | --- |
| **L1** | Automated evaluation & selection over built-in preset strategies (`schema-first`, `semantic-verify`, `strict-audit`) | Implemented (`offline`, `quick`, `minimal`) |
| **L2** | Dynamic prompt generation from failure feedback via external CLI agent | Supported via `autonomous` (`--proposer-cmd` / `DSH_DEMO_PROPOSER_CMD`); live validation pending |
| **L3** | Autonomous editing of Harness structure, tools, and multi-agent policies | Out of scope for this starter demo |

## Quick Start

> **Safe preview by default**: `npm run quick`, `npm run minimal`, and `npm run autonomous` **never** call paid models unless you explicitly pass `--live`.
>
> **Windows PowerShell tip**: `npm.ps1` can drop forwarded arguments after `--`. On PowerShell, use `npm.cmd run quick -- --live --account` or invoke Node directly (`node --disable-warning=ExperimentalWarning scripts/run.mjs quick --live --account`).

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. Layered environment check (does NOT make paid API calls)
npm run doctor

# 2. Free end-to-end verification (no API key or dsh needed)
npm run offline

# 3. Preview exact execution counts and estimated cost (safe default, 0 paid calls)
npm run quick
npm run minimal
# Windows PowerShell: npm.cmd run quick -- --account

# 4. Lowest-cost live experiment (12 max task executions — requires explicit --live)
npm run quick -- --live --account --max-total-model-calls 60
# Windows PowerShell:
# npm.cmd run quick -- --live --account --max-total-model-calls 60

# 5. Full MiniShop live experiment with explicit soft USD cost guard
npm run minimal -- --live --account --max-cost-usd 0.50

# 6. Autonomous L2 optimization with an external CLI proposer
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous -- --live --account --max-total-model-calls 300

# 7. Inspect latest report or safely reset .demo/
npm run report
npm run reset
```

## Outcome Verdicts (No False "Improvement" on Ties)

Every report separates **admission status** (`admitted`, `rejected`, `inconclusive`, `error`) from the **scientific outcome verdict** (reporting `search`, `validation`, `holdout`, and `overall` separately):

| Verdict | Meaning |
| --- | --- |
| `improved` | Pass rate increased over baseline |
| `cost_improved` | Pass rate tied within `epsilon`, with strictly lower steps or output tokens (> 1% reduction) and no regression on either axis |
| `maintained` | Pass rate tied with no meaningful cost improvement (never reported as "verified improvement") |
| `regressed` | Pass rate dropped or a paired regression occurred |
| `inconclusive` | Error, incomplete metrics, or unverified holdout |

## Read-Only Isolation, Budgets & Honest Boundaries

- **Permission mode**: Live `dsh-replay record` runs pass `--permission-mode read-only` (configurable via `--permission-mode`).
- **Multi-layer DB guard**: `harness/tools/readonly-sql.mjs` enforces comment/literal/quoted-identifier SQL validation, write-keyword blocking, `readOnly: true`, and `PRAGMA query_only = ON`.
- **Workspace & DB integrity**: `evaluators/evaluation.yaml` enforces `readonly-workspace` (`type: diff`, `max_files: 0`, `required: true`). Canonical SHA-256 hashes of MiniShop SQLite are verified after each recorded task, inside `evaluators/sql-result.mjs` (failing with `db_tampered`), and after campaign completion.
- **External proposer isolation**: `proposers/external.mjs` runs external CLI optimizers in a disposable temporary `cwd`, not the repo root, and logs per-invocation telemetry separately to `proposer-usage.jsonl`.
- **Hard limits vs. estimated/soft budget guards**:
  - **Hard execution limits**: `dsh-replay --max-steps` (on `compare`/`run` branches) and `dsh-orchestrator` `budget.maxRounds` / `maxCandidates` / `maxReplayCalls`.
  - **Estimated/soft guards**: `--max-total-model-calls` and `--max-cost-usd` are checked before each record task, before/after each candidate (stepping `maxCandidates` one at a time), and before Holdout. Missing token usage or unmetered external proposer calls fail closed to `costKnown: false` (`estimatedCostUsd: null`), never `$0`.
- **Known limits**:
  - `dsh-replay record` does **not** accept `--max-steps`; `--max-steps` is enforced on all `compare` / `run` branches.
  - Passing `--provider` / `--model` / `--reasoning-effort` forwards overrides natively to `dsh-replay record` (`replay >= 0.4.0`, with graceful fallback on older `0.2.1` installs) while reporting both `models.record` and `models.evaluate` in the report.
  - Separating `evaluators/` from `.demo/agent-workspace/` reduces accidental leakage, and `freezeEvalSpecs` catches tampering, but full OS-level isolation (preventing a shell agent from reading arbitrary host paths) requires running inside a container/VM.
  - Git does not guarantee restoring POSIX `0o444` read-only file bits across checkouts (which is why DB integrity is verified by canonical content hash after every task).
  - Real LLM runs may show `maintained`, `regressed`, or `inconclusive` outcomes — the harness and grader are reproducible, not guaranteed to evolve.

## Safe Initialization & `reset` Protection

Runtime directories initialized by `@dsh-agent-rsi/demo` contain a `.dsh-demo-root` marker. Both initialization (e.g. `DSH_DEMO_HOME`) and `npm run reset`:
1. **Refuse** any non-empty directory lacking a valid `.dsh-demo-root` marker (or containing an invalid/symlink marker).
2. On reset, only remove allowlisted demo entries (`db`, `agent-workspace`, `runs`, `latest.json`, `mock-branches`, `mock-store`, `.dsh-demo-root`).
3. Preserve unrelated files in the directory.

## Commands

| Command | Description |
| --- | --- |
| `npm run doctor` | Layered check: `Runtime`, `Provider`, `Auth` (`not_checked` by default), `Proposer`, `Ready` |
| `npm run offline` | Free end-to-end RSI verification (real SQLite + real `eval`/`reader`/`orchestrator`) |
| `npm run quick` | Preview 12-execution `quick` plan; add `-- --live` (PowerShell: `npm.cmd run quick -- --live`) to run |
| `npm run minimal` | Preview full `6/3/3` plan with Canary screening; add `-- --live` to run |
| `npm run autonomous` | Preview external CLI L2 plan; add `-- --live` (`DSH_DEMO_PROPOSER_CMD`) to run |
| `npm run report` | Display verdict (`search`/`validation`/`holdout`), models, DB integrity, and report paths |
| `npm run reset` | Marker-verified safe cleanup of known demo artifacts |
| `npm test` | Run the full `node:test` suite |

## License

[MIT](LICENSE)
