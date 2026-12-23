# DSH Agent RSI Demo

[简体中文](README.zh-CN.md) · [AGENTS.md](AGENTS.md) · [Changelog](CHANGELOG.md)

The fifth core repository of [`dsh-agent-rsi`](https://github.com/dsh-agent-rsi): a self-contained, cross-platform first-run **Agent Harness Recursive Self-Improvement (RSI)** demo built on a deterministic local **MiniShop SQLite** dataset.

Unlike the [static offline demo](https://github.com/dsh-agent-rsi/dsh-agent-rsi.github.io/tree/main/examples/offline-rsi-demo) (which replays pre-recorded JSON fixtures through `eval` and `reader`), this repository wires together all four core tools over JSON v1:

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay) (`0.2.1`) — project-scoped Git checkpoints & controlled A/B forks
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval) (`0.3.0`) — isolated deterministic SQL result grading & statistical aggregation
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader) (`0.3.0`) — XSS-isolated HTML & Markdown reports
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator) (`0.3.2`) — trust-region mutation budgets, immutable harness snapshots, L0 preflight, Search/Validation gating, and Fresh-Seed Holdout verification

Requires **Node.js >= 22** (uses built-in `node:sqlite`, zero native C++ build steps) and **Git**. Works on **Linux, macOS, and Windows**.

## Three Run Modes

| Mode | Model calls | Cost | Goal |
| --- | --- | --- | --- |
| `offline` | Simulated model executing real SQL against MiniShop SQLite | Free | Verify the entire `orchestrator → eval → reader` loop with zero API keys |
| `minimal` | Real `dsh` model + built-in deterministic proposer | Very low | Run your first real Harness RSI experiment |
| `autonomous` | Real `dsh` model + external CLI optimizer agent | Controlled | Run your first autonomous RSI loop |

## Quick Start

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. Check local prerequisites
npm run doctor

# 2. Free end-to-end verification (no API key or dsh needed)
npm run offline

# 3. Inspect generated report paths
npm run report

# 4. First real Harness RSI experiment (requires dsh + model auth / --account)
npm run minimal
# or specify provider/model/account:
# node --disable-warning=ExperimentalWarning scripts/run.mjs minimal --account --repeats 1

# 5. Autonomous optimization with an external CLI proposer
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous

# 6. Clean up generated .demo/ artifacts safely
npm run reset
```

Once published to npm, the CLI entry also works via:

```bash
npx @dsh-agent-rsi/demo offline
```

## MiniShop SQLite Dataset

Generated deterministically from fixed seed `20260401` (`datasets/minishop/generate.mjs`) with zero external downloads or sensitive data:

- **Tables (7)**: `customers`, `products`, `inventory`, `orders`, `order_items`, `payments`, `refunds`
- **Tasks (12)**: **3 Easy / 5 Medium / 4 Hard**
  - **Search (6)** — visible to failure analysis and candidate selection
  - **Validation (3)** — in-loop generalization check (sanitized aggregate metrics only)
  - **Holdout (3)** — post-search Fresh-Seed verification (`dsh-orchestrator verify`), never fed back to proposers

Every task queries `data/minishop.sqlite` strictly through `harness/tools/readonly-sql.mjs`, which combines comment/literal-aware statement validation, forbidden write-keyword blocking, SQLite `readOnly: true` mode, and `PRAGMA query_only = ON`.

## Repository Layout

```text
demo/
├── datasets/minishop/     # schema.sql, deterministic generate.mjs, 12 tasks.json (no answers)
├── harness/
│   ├── baseline/          # minimal starting system prompt
│   ├── presets/           # schema-first, semantic-verify, strict-audit
│   └── tools/             # readonly-sql.mjs cross-platform SQLite guard
├── evaluators/            # isolated answers.json, evaluation.yaml, sql-result.mjs
├── proposers/             # deterministic.mjs (minimal/offline), external.mjs (autonomous)
├── campaigns/             # offline.yaml, minimal.yaml, autonomous.yaml
├── scripts/               # doctor.mjs, run.mjs, reset.mjs, lib/*
├── tests/                 # dataset, read-only security, evaluator, proposer & E2E tests
└── AGENTS.md              # instructions for autonomous coding agents
```

## Commands

| Command | Description |
| --- | --- |
| `npm run doctor` | Check Node.js >= 22, `node:sqlite`, Git, `@dsh-agent-rsi/*` CLIs, optional `dsh`, and proposer CLIs |
| `npm run offline` | Free end-to-end RSI verification using real SQLite queries + real `eval`/`reader`/`orchestrator` |
| `npm run minimal` | Live RSI run with `dsh` and built-in deterministic proposer |
| `npm run autonomous` | Live RSI run with `dsh` and external CLI proposer (`--proposer-cmd` / `DSH_DEMO_PROPOSER_CMD`) |
| `npm run report` | Display summary and report file paths from the latest run |
| `npm run reset` | Safely reset read-only file modes and delete `.demo/` |
| `npm test` | Run the full `node:test` suite |

## Honest Expectations & Safety

- **No guaranteed evolution on real models**: Offline mode demonstrates the pipeline deterministically. On live models (`minimal` / `autonomous`), runs may show no improvement, reject every candidate, or exhibit variance across repeats — the harness and grader are reproducible, not the outcome.
- **Grader isolation**: `evaluators/answers.json` and `evaluators/sql-result.mjs` are never copied into `.demo/agent-workspace/` and are hashed by `dsh-orchestrator`'s `freezeEvalSpecs` alongside `mutation.extraFrozenFiles`.
- **Budget caps**: Every campaign enforces `maxRounds`, `maxCandidates`, `maxReplayCalls`, `maxConsecutiveErrors`, and per-task `maxSteps`. On live runs, Holdout sessions are only recorded if a non-seed candidate is admitted.
- **Small-split statistics**: Because MiniShop keeps runtime fast (6 Search / 3 Validation / 3 Holdout), exact one-sided McNemar is reported with `required: false` (reaching `alpha = 0.05` requires at least 5 discordant tasks). For rigorous scientific benchmarking (e.g., BIRD, SpreadsheetBench, ALE), use a separate dedicated experiments repository.

## Organization Map

- [`replay`](https://github.com/dsh-agent-rsi/replay) — execution & replay
- [`eval`](https://github.com/dsh-agent-rsi/eval) — quantitative evaluation
- [`reader`](https://github.com/dsh-agent-rsi/reader) — visualization & review
- [`orchestrator`](https://github.com/dsh-agent-rsi/orchestrator) — evolutionary scheduling & archive
- [`demo`](https://github.com/dsh-agent-rsi/demo) — your first RSI experiment (this repo)
- [`dsh-agent-rsi.github.io`](https://dsh-agent-rsi.github.io/) — website, bilingual docs & `llms.txt`

## License

[MIT](LICENSE)
