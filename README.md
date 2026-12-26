# DSH Agent RSI Demo

[简体中文](README.zh-CN.md) · [AGENTS.md](AGENTS.md) · [Changelog](CHANGELOG.md)

The fifth core repository of [`dsh-agent-rsi`](https://github.com/dsh-agent-rsi) (an AI-first, agent-native experimental infrastructure for recursive self-improvement — [Design Philosophy](https://dsh-agent-rsi.github.io/introduction/design-philosophy.html) · [Autonomous Researcher Guide](https://dsh-agent-rsi.github.io/agent-integration/autonomous-researcher-guide.html)): a runnable, cross-platform experiment suite offering **two complementary datasets**:

1. **MiniShop SQLite** (default, zero-external-download) — deterministic local SQLite dataset for free CI, protocol verification, and fast Checkpoint-Replay RSI loops.
2. **Terminal-Bench `v4.1.0`** (opt-in, real engineering benchmark via Harbor CLI + local Docker) — real-world systems/software debugging tasks evaluated in **Fresh-Episode** (`executionMode: "fresh_episode"`) containers with official `separate`-mode verifiers.

> **Scope note**: `demo`'s built-in presets, simulated model, and starter splits exist for teaching, reproducibility, and verified P0 onboarding. They do **not** represent the capability ceiling or final research paradigm of DSH Agent RSI.

Unlike the [static offline demo](https://github.com/dsh-agent-rsi/dsh-agent-rsi.github.io/tree/main/examples/offline-rsi-demo) (which replays pre-recorded JSON fixtures through `eval` and `reader`), this repository wires together all four core tools over JSON v1:

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay) (`0.4.0`) — project-scoped Git checkpoints, graded diagnostic inspection & controlled A/B forks (and bridged via `scripts/lib/harbor-replay.mjs` for Fresh-Episode Harbor trials)
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval) (`0.4.1`) — isolated deterministic grading (`sql-result.mjs` / `tbench-reward.mjs`), `readonly-workspace` diff gate, cost accounting & statistical aggregation
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader) (`0.3.0`) — XSS-isolated HTML & Markdown reports
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator) (`0.4.1`) — trust-region mutation budgets, immutable harness snapshots, L0 preflight, L1 **Canary** fast-fail screening, Search/Validation gating, v2 append-only ledger & independent Holdout verification

Requires **Node.js >= 22** (built-in `node:sqlite`, zero native C++ build steps) and **Git**. Works on **Linux, macOS, and Windows**. Terminal-Bench modes additionally require **Docker** and optional **Harbor CLI** (`>=0.31.0`, via `uv tool install harbor` or `uvx --from harbor harbor`).

## Run Modes

### MiniShop SQLite (Checkpoint Replay)

| Mode | Model calls | Worst-case arms | Cost | Goal |
| --- | --- | --- | --- | --- |
| `offline` | Simulated model executing real SQL against MiniShop SQLite | — | Free | Verify the entire `orchestrator → eval → reader` loop with zero API keys |
| `quick` | Real `dsh` model + built-in **Preset Selection** proposer (`2/1/1` split, 1 candidate) | **12** | Lowest (~78% fewer runs) | First low-cost end-to-end live RSI experiment |
| `minimal` | Real `dsh` model + built-in **Preset Selection** proposer (`6/3/3` split, 2 candidates, **Canary**) | **54** | Low | Full MiniShop live RSI experiment |
| `autonomous` | Real `dsh` model + external CLI **Dynamic Prompt Synthesis** optimizer (`6/3/3` split, **Canary**) | **126** | Controlled | Autonomous dynamic prompt optimization loop |

### Terminal-Bench `v4.1.0` (Fresh-Episode Docker via Harbor)

| Mode | Preset / Split | Execution Mode | Worst-case arms | Goal |
| --- | --- | --- | --- | --- |
| `tbench-smoke` | `smoke` (`2/1/1`: `bun-sourcemap-leak`, `session-window-debug` / `risk-scorer-replay` / `mvcc-lsm-compaction`) | `fresh_episode` (`harbor-docker`) | **8** (`0` record arms) | P0 end-to-end real-task verification with built-in **Preset Selection** (`repro-first`, `verify-artifacts`) |
| `tbench-quick` | `quick` (`6/3/3`: 12 stratified single-service CPU tasks across Software, ML, and Operations) | `fresh_episode` (`harbor-docker`) | **24** (`0` record arms) | P1 mixed-difficulty real RSI demo (triggers both improvement & regression gates) |
| `tbench-autonomous` | `smoke` (`2/1/1`) or `--preset quick` (`6/3/3`) | `fresh_episode` (`harbor-docker`) | **14** (`smoke`) | External CLI **Dynamic Prompt Synthesis** on isolated Search-only instructions |

> **Fresh Episode vs. Checkpoint Replay**: Terminal-Bench executes each arm from a fresh Docker container (`executionMode: "fresh_episode"`, `validity: "fresh_episode"`, `replay: "fresh_episode"`, `0` record arms) rather than forking a recorded Git checkpoint. All reports and artifacts explicitly disclose this distinction instead of disguising Fresh-Episode runs as checkpoint forks.

### Recommended 3-Tier Demo Experience Roadmap

| Tier | Command | Est. Cost | What You Verify |
| --- | --- | --- | --- |
| **1. Zero-Cost Gate Suite** | `npm run offline` + `--scenario overfit / maintained / regression` | **\$0** | All 4 core RSI outcomes (`improved`, `overfit` blocked at Validation, `maintained` Occam tie-break `seed_preferred_over_admitted`, `regression` blocked by `maxRegressions: 0`) |
| **2. Live Checkpoint Replay** | `npm run quick -- --live ...` (and `--no-early-stop`) | ~\$0.02 | Real same-checkpoint fork, `models.aligned` check, honest tie / efficiency Pareto optimization |
| **3. Real Docker Engineering** | `npm run tbench:smoke -- --live ...` → `tbench:quick` / `tbench:autonomous` | \$0.24–\$2.00 | Fresh-Episode Harbor containers, DSH runtime caching (160.8s → 15.9s setup), live progress stream, zero-pass rejection, and autonomous Dynamic Prompt Synthesis |

## Demo Operation Surfaces vs. Canonical RSI Levels

To avoid conflating `demo` starter presets with the ecosystem's canonical [RSI Research Levels](https://dsh-agent-rsi.github.io/introduction/design-philosophy.html#_5-open-ended-self-improvement) (`L1` Harness Optimization, `L2` Autonomous Agent Architecture Design, `L3` Recursive Meta-Improvement), `demo` distinguishes concrete **Operation Surfaces**:

| Operation Surface | What Changes | Canonical RSI Level | Status in `demo` |
| --- | --- | --- | --- |
| **Preset Selection** | Automated evaluation & selection over built-in prompt presets | **L1** (Harness Optimization — starter subset) | Implemented (`offline`, `quick`, `minimal`, `tbench-smoke`, `tbench-quick`) |
| **Dynamic Prompt Synthesis** | Dynamic prompt generation from failure feedback via external CLI agent | **L1** (Harness Optimization — prompt synthesis) | Supported via `autonomous` and `tbench-autonomous` (`--proposer-cmd` / `DSH_DEMO_PROPOSER_CMD`) |
| **Structural Cordis Patch** | Editing Harness structure, tools, and multi-agent policies (`patch` + `files`) | **L1 → L2** (Architecture Design surface) | Injection supported in `DshRsiHarborAgent` (protected ID deny list); autonomous structural search remains outside starter demo presets |

*(Canonical **L3 — Recursive Meta-Improvement**, where a research policy modifies and improves its own successor research policy, is outside `demo` starter presets.)*

## Quick Start (MiniShop)

> **Safe preview by default**: `npm run quick`, `npm run minimal`, `npm run autonomous`, `npm run tbench:smoke`, `npm run tbench:quick`, and `npm run tbench:autonomous` **never** call paid models unless you explicitly pass `--live`.
>
> **Windows PowerShell tip**: `npm.ps1` can drop forwarded arguments after `--`. On PowerShell, use `npm.cmd run quick -- --live --account` or invoke Node directly (`node --disable-warning=ExperimentalWarning scripts/run.mjs quick --live --account`).

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. Layered environment check (does NOT make paid API calls)
npm run doctor

# 2. Free end-to-end verification across all 4 RSI verdict & gate scenarios (no API key or dsh needed)
npm run offline                         # improved: Search ↑ -> Validation ✓ -> Holdout ✓
npm run offline -- --scenario overfit   # Search ↑ -> Validation ✗ (Holdout skipped)
npm run offline -- --scenario maintained # Tie with higher complexity -> seed_preferred_over_admitted
npm run offline -- --scenario regression # Fixes 2, breaks 1 -> maxRegressions: 0 rejection

# 3. Preview exact execution counts and estimated cost (safe default, 0 paid calls)
npm run quick
npm run minimal
# Windows PowerShell: npm.cmd run quick -- --account

# 4. Lowest-cost live experiment (12 max task executions — requires explicit --live)
npm run quick -- --live --account --max-total-model-calls 60

# 5. Full MiniShop live experiment with explicit soft USD cost guard
npm run minimal -- --live --account --max-cost-usd 0.50

# 6. Dynamic Prompt Synthesis with an external CLI proposer (canonical L1)
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous -- --live --account --max-total-model-calls 300

# 7. Inspect latest report (per-run under .demo/runs/<mode>/<runId>/), export portable copy, or safely reset .demo/
npm run report
npm run export -- --out ./saved-run
npm run reset
```

## Quick Start (Terminal-Bench `v4.1.0` via Harbor)

Terminal-Bench `v4.1.0` tasks (Apache-2.0, pinned to commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`) are fetched on demand via Git sparse-checkout into the Host Vault (`.demo/vault/benchmarks/terminal-bench-4.1/`, mode `0700`) and are never committed to this repo.

```bash
# 1. Sparse-checkout the pinned v4.1.0 P0 smoke split (4 single-service 2-CPU/4GB tasks)
npm run tbench:fetch
# Or fetch the P1 stratified quick split (6/3/3 = 12 tasks):
npm run tbench:fetch -- --preset quick

# 2. Check Docker, Harbor CLI (or uvx), Vault integrity, and API key hints (zero API cost)
npm run tbench:doctor

# 3. Zero-API-cost Oracle + NOP Docker self-check (validates separate verifier & reward.json)
npm run tbench:doctor -- --verify-oracle --task bun-sourcemap-leak

# 4. Safe preview of Fresh-Episode arms & upper-bound call/cost estimates (0 paid calls)
npm run tbench:smoke -- --model deepseek-flash
npm run tbench:quick -- --model deepseek-flash

# 5. Live Terminal-Bench P0 smoke run (API key or --base-url trusted proxy ONLY; --account is refused)
DEEPSEEK_API_KEY="sk-..." npm run tbench:smoke -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 240 --max-cost-usd 1.00
# Optional flags: --dsh-version 0.3.0-rc.4, --skip-install (pre-baked image), --base-url http://..., --api-key-name CUSTOM_KEY

# 6. Live Dynamic Prompt Synthesis on Terminal-Bench (canonical L1; Research Agent only sees public-search-tasks/)
DEEPSEEK_API_KEY="sk-..." DSH_DEMO_PROPOSER_CMD="<cmd>" npm run tbench:autonomous -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 450 --max-cost-usd 2.00
```

### Real Cloud Reference Example (`p0-smoke-30s`)

Before spending your own API budget, inspect the sanitized archive from a real cloud execution on 2026-12-26 (`deepseek-flash`, Terminal-Bench `v4.1.0`, Harbor `0.31.0`, `@deepseek-ai/dsh@0.3.0-rc.4`, `maxSteps=30`, `fresh_episode`):

- **Browse / download archive**: [`examples/tbench-smoke-p0-30s/`](examples/tbench-smoke-p0-30s/README.md)
- **View HTML reports online**: [Summary report](https://dsh-agent-rsi.github.io/demos/tbench-smoke-p0-30s/reports/demo-summary.html) · [Paired aggregate report](https://dsh-agent-rsi.github.io/demos/tbench-smoke-p0-30s/archive/candidates/candidate-a-repro-first/reports/aggregate.html)
- **Outcome**: `maintained` (`candidate-a-repro-first` rejected at `0/2` Search pass rate; Validation/Holdout skipped):
  - `bun-sourcemap-leak`: `baseline` **35/37** (367.7s cold cache build) vs `candidate-a-repro-first` **28/37** (198.4s cache HIT)
  - `session-window-debug`: `baseline` **6/9** (424.1s) vs `candidate-a-repro-first` **7/9** (415.9s)
- **Measured cost**: **54 model calls**, `45,640` miss / `2,020,352` cache hit / `175,205` output tokens (**\$0.2361** peak / **\$0.1180** off-peak; `cacheWriteTokens: null`, `reasoningTokens: null`).

### Terminal-Bench Architecture, Isolation & Provenance

- **Node.js Adapter + Optional Harbor CLI**: Keeps all 4 core `@dsh-agent-rsi/*` packages pure Node.js while delegating container lifecycle, multi-service compose environments, and official `separate`-mode verification to Harbor (`>=0.31.0`).
- **Thin Harbor `DeepSeekHarness` subclass**: `integrations/harbor/dsh_rsi_agent.py` extends Harbor's official `DeepSeekHarness` (`--profile headless --patch <patch.yml> --json`) with `integrations/harbor/dsh_rsi_cordis_plugin.mjs` to inject candidate `system` prompts, merge safe Cordis `patch` lists (blocking protected IDs `llm-pi-ai`, `agent-default-model`, `dsh-rsi-harness-injector`), and enforce hard `maxSteps` / `maxTreeSteps` limits.
- **API-Key-Only / Proxy Auth Policy**: Terminal-Bench **refuses `--account`** so host `~/.dsh` login directories are never mounted into containers. Authenticate via provider API key env vars (e.g. `DEEPSEEK_API_KEY`, or `--api-key-name <VAR>`) or a trusted local inference proxy (`--base-url`).
- **Host Vault & Research Agent Isolation**: Full tasks (including `solution/`, `tests/`, Validation, and Holdout) live in `.demo/vault/benchmarks/terminal-bench-4.1/` (`0700`). Only Search-split `instruction.md` files are projected into `<runDir>/public-search-tasks/`. `proposers/external.mjs` scrubs `DSH_TBENCH_*`, `DSH_DEMO_HOME`, `DSH_REPLAY_BIN`, `DSH_EVAL_BIN`, and `DSH_READER_BIN` from child environments, and `harbor-replay.mjs` strips `thinking` streams and redacts secrets from diagnostic logs and `finalText`.
- **Verifier Precedence & Failure Taxonomy**: Enforces Harbor's `reward.json > reward.txt` precedence (supporting multi-metric dicts and `ctrf.json` summaries) and classifies every arm into 8 bounded categories: `none`, `task_failed`, `verifier_error`, `environment_error`, `agent_setup_error`, `api_error`, `timeout`, `step_limit`.
- **Disclosures**:
  - **Public benchmark contamination**: Terminal-Bench `v4.1.0` is a public Apache-2.0 benchmark; local Vault isolation prevents agent-time leakage but cannot guarantee absence from model pretraining data.
  - **Small-sample splits**: `smoke` (`2/1/1`) is for P0 feasibility verification; `quick` (`6/3/3`) adds cross-domain mixed tasks for P1 RSI demos without claiming formal statistical significance.
  - **Multi-service exclusions in P0**: Tasks with multi-service `docker-compose` / `[[verifier.collect]]` dependencies (`payments-pipeline-fix`, `nextjs-performance`, `legacy-utility-triage`) or high resource ceilings (`distributed-dedup`, `data-anonymization`) are explicitly excluded from the lightweight P0 `smoke` split in `datasets/terminal-bench/manifest.json`.
  - **Container TLS / pre-baked images**: In corporate or sandboxed networks with intercepting proxies where `npm install -g @deepseek-ai/dsh` hits container TLS errors, pre-bake `@deepseek-ai/dsh` into your container image and pass `--skip-install` alongside pinned `--dsh-version`.

## Outcome Verdicts (No False "Improvement" on Ties)

Every report separates **admission status** (`admitted`, `rejected`, `inconclusive`, `error`) from **candidate selection** (`validationPassedCandidates`, `admittedCandidates`, `selectedCandidateId`, `selectionReason`, `holdoutSkipReason`) and the **scientific outcome verdict** (reporting `search`, `validation`, `holdout`, and `overall` separately):

| Verdict | Meaning |
| --- | --- |
| `improved` | Pass rate increased over baseline |
| `cost_improved` | Pass rate tied within `epsilon`, with strictly lower steps or output tokens (> 1% reduction) and no regression on either axis |
| `maintained` | Pass rate tied with no meaningful cost improvement (never reported as "verified improvement"). When a validation-passing candidate ties `seed` and `seed` wins Occam tie-breaking, reports `selectionReason: "seed_preferred_over_admitted"` and `holdoutSkipReason: "seed_preferred"` instead of "no candidate passed". |
| `regressed` | Pass rate dropped or a paired regression occurred |
| `inconclusive` | Error, incomplete metrics, or unverified holdout |

## Read-Only Isolation, Budgets & Honest Boundaries

- **Permission mode**: Live `dsh-replay record` runs pass `--permission-mode read-only` (configurable via `--permission-mode`).
- **Multi-layer DB guard**: `harness/tools/readonly-sql.mjs` enforces comment/literal/quoted-identifier SQL validation, write-keyword blocking, `readOnly: true`, and `PRAGMA query_only = ON`.
- **Workspace & DB integrity**: `evaluators/evaluation.yaml` enforces `readonly-workspace` (`type: diff`, `max_files: 0`, `required: true`). Canonical SHA-256 hashes of MiniShop SQLite are verified after each recorded task, inside `evaluators/sql-result.mjs` (failing with `db_tampered`), and after campaign completion.
- **External proposer isolation**: `proposers/external.mjs` runs external CLI optimizers in a disposable temporary `cwd` (or opt-in persistent research workspace), strips `DSH_TBENCH_*`, `DSH_DEMO_HOME`, `MINISHOP_DB*`, and core tool env vars, and logs per-invocation telemetry separately to `proposer-usage.jsonl`.
- **Layered `doctor` readiness**: `npm run doctor` separates `commandAvailability` (`dsh` CLI availability), `credentialHints` (existence-only check — never reading or printing secrets), and `authCheck` (`--verify-auth` performs a `dsh --help` CLI probe only, reported as `cli_probe_only`). `npm run tbench:doctor` additionally checks Docker, Harbor CLI/`uvx`, Host Vault checksums, API-key-only provider readiness (honoring `--api-key-name`), and optional `--verify-oracle` self-checks.
- **Hard limits vs. estimated/soft budget guards**:
  - **Hard execution limits**: `dsh-replay --max-steps` (on MiniShop `compare`/`run` branches), `dsh_rsi_cordis_plugin` `maxSteps`/`maxTreeSteps` (on Terminal-Bench Fresh-Episode arms), and `dsh-orchestrator` `budget.maxRounds` / `maxCandidates` / `maxReplayCalls`.
  - **Per-candidate budget recalculation**: Between rounds, `demo` recomputes remaining replay requirements (`computeCandidateReplayRequirements`) from actual consumed calls and checks `orchestrator`'s `budgetExhaustedDimension === "maxReplayCalls"`.
  - **Estimated/soft guards & early stop**: `--max-total-model-calls` and `--max-cost-usd` are checked between tasks, candidates, and before Holdout. Pass `--no-early-stop` (`DSH_DEMO_STOP_ON_PERFECT=0`) to keep optimizing for efficiency after a 100% Search pass rate.
- **Honest token telemetry & model provenance**:
  - Usage accounting tracks missing counts per field (`usageMissingCounts`), keeping all-`null` optional fields (such as unreported `reasoningTokens: null`) as `null` — never coerced to `0`. `billableUsageComplete` is separated from `telemetryComplete` / `usageComplete`. Missing billable usage or unmetered external proposer calls fail closed to `costKnown: false` (`estimatedCostUsd: null`), never `$0`.
  - `models` separates runtime-observed `arm.model` from config-inferred `arm.variant.model` (`recordSource` / `evaluateSource`: `"observed" | "inferred" | "unknown"`), never fabricates runtime observations when Harbor omits `model_info.name`, and reports `aligned: null` unless both sides are runtime-observed.
- **Per-run isolation & portable export**: Each run writes to `.demo/runs/<mode>/<runId>/` (override with `--run-id <ID>`). Generated HTML/Markdown reports use relative POSIX links, and `npm run export -- --out <DIR> [--mode <MODE>] [--run-id <ID>] [--force]` copies `reports/`, `archive/` (excluding `wt/`), and metadata with portable relative links.
- **Known limits**:
  - `dsh-replay record` does **not** accept `--max-steps`; `--max-steps` is enforced on all `compare` / `run` branches.
  - Passing `--provider` / `--model` / `--reasoning-effort` forwards overrides natively to `dsh-replay record` (`replay >= 0.4.0`) and Harbor `DshRsiHarborAgent`.
  - Separating `evaluators/` from `.demo/agent-workspace/` reduces accidental leakage on MiniShop, while Terminal-Bench adds Docker container isolation for candidate execution and separate verifier environments.
  - Real LLM runs may show `maintained`, `regressed`, or `inconclusive` outcomes — the harness and grader are reproducible, not guaranteed to evolve.

## Safe Initialization & `reset` Protection

Runtime directories initialized by `@dsh-agent-rsi/demo` contain a `.dsh-demo-root` marker. Both initialization (e.g. `DSH_DEMO_HOME`) and `npm run reset`:
1. **Refuse** any non-empty directory lacking a valid `.dsh-demo-root` marker (or containing an invalid/symlink marker).
2. On reset, only remove allowlisted demo entries (`db`, `agent-workspace`, `runs`, `latest.json`, `mock-branches`, `mock-store`, `vault`, `.dsh-demo-root`).
3. Preserve unrelated files in the directory.

## Commands

| Command | Description |
| --- | --- |
| `npm run doctor` | Layered MiniShop check: `Runtime`, `CredHint`, `Auth`, `Proposer`, `Ready` |
| `npm run offline` | Free end-to-end MiniShop RSI verification (real SQLite + real `eval`/`reader`/`orchestrator`) |
| `npm run quick` | Preview 12-execution MiniShop `quick` plan; add `-- --live` to run |
| `npm run minimal` | Preview full `6/3/3` MiniShop plan with Canary screening; add `-- --live` to run |
| `npm run autonomous` | Preview external CLI Dynamic Prompt Synthesis MiniShop plan; add `-- --live` (`DSH_DEMO_PROPOSER_CMD`) to run |
| `npm run tbench:fetch` | Sparse-checkout pinned Terminal-Bench `v4.1.0` tasks into Host Vault (`0700`) and verify SHA-256 |
| `npm run tbench:doctor` | Check Docker, Harbor CLI/`uvx`, Vault integrity, API key policy; add `-- --verify-oracle [--task <ID>]` for zero-API-cost Oracle/NOP check |
| `npm run tbench:smoke` | Preview Fresh-Episode Terminal-Bench `2/1/1` plan; add `-- --live` with API key or `--base-url` to run |
| `npm run tbench:autonomous` | Preview external CLI Dynamic Prompt Synthesis Terminal-Bench plan; add `-- --live` (`DSH_DEMO_PROPOSER_CMD`) to run |
| `npm run report` | Display `Run ID`, verdict (`search`/`validation`/`holdout`), selection/skip reasons, models, telemetry, integrity, and relative report paths |
| `npm run export -- --out <DIR>` | Copy a run's `reports/`, `archive/` (excluding `wt/`), and metadata with portable relative links (`--mode`, `--run-id`, `--force`) |
| `npm run reset` | Marker-verified safe cleanup of known demo artifacts |
| `npm test` | Run the full `node:test` suite (`tests/*.test.mjs`; run Python agent tests via `uv run --with harbor python -m unittest -v tests/test_dsh_rsi_agent.py`) |

Key optional flags: `--dataset <minishop|terminal-bench>`, `--preset <smoke>`, `--tasks-dir <DIR>`, `--harbor-bin <BIN>`, `--dsh-version <VER>`, `--skip-install`, `--base-url <URL>`, `--api-key-name <ENV>`, `--agent-timeout-sec <SEC>`, `--verify-oracle`, `--task <ID>`, `--run-id <ID>`, `--no-early-stop`, `--mode <MODE>`, `--out <DIR>`, `--force`.

## License

[MIT](LICENSE)
