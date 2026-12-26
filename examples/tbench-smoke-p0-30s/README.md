# Real Cloud Reference Example — Terminal-Bench `v4.1.0` P0 Smoke (`p0-smoke-30s`)

This directory contains a **sanitized, real-API execution archive** from running `dsh-agent-rsi/demo` against pinned **Terminal-Bench `v4.1.0`** (commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`) using **`deepseek-flash`** inside isolated Docker containers via **Harbor `0.31.0`** and **`@deepseek-ai/dsh@0.3.0-rc.4`**.

- **Execution date**: 2026-12-26
- **Execution mode**: `fresh_episode` (`harbor-docker`; isolated container per arm, **not** a Checkpoint Replay fork)
- **Preset**: `smoke` (2 Search / 1 Validation / 1 Holdout)
- **Verdict (`outcome.overall`)**: `maintained` (`search: maintained`, `validation: null`, `holdout: skipped` / `no_candidate_admitted`)
- **Selected candidate**: `seed` (`candidate-a-repro-first` was **rejected** with `0/2` pass rate on Search; Validation and Holdout were skipped to avoid wasting API spend)
- **Observed model**: `evaluate=deepseek-flash` (`evaluateSource: "observed"`; `recordSource: "not_applicable"`)
- **Public benchmark disclosure**: Terminal-Bench `v4.1.0` is a public benchmark. Even with strict local Vault/Verifier/Validation/Holdout isolation, prior exposure of public tasks during foundation model pretraining cannot be ruled out.

> **Why keep a `maintained` / rejected run as the reference example?**
> Because real RSI infrastructure must be honest about negative results, partial progress, and admission gates. On these two Search tasks, `baseline` and `candidate-a-repro-first` show a realistic trade-off (`35/37 -> 28/37` on one task, `6/9 -> 7/9` on the other) with `0` tool or infrastructure errors — making it a clean baseline for inspecting reports and testing L2 autonomous research (`tbench:autonomous`).

## Per-Arm Results (Search Split)

| Task | Arm | Steps | Tool Calls | Tool Errors | Duration | CTRF Passed | Reward | Peak USD | Off-Peak USD |
| --- | --- | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: |
| `bun-sourcemap-leak` | `baseline` | 12 | 22 | 0 | 367.7s (cold cache build: 268 MB) | **35 / 37** | 0 | \$0.0302 | \$0.0151 |
| `bun-sourcemap-leak` | `candidate-a-repro-first` | 12 | 11 | 0 | **198.4s** (cache HIT) | **28 / 37** | 0 | \$0.0293 | \$0.0147 |
| `session-window-debug` | `baseline` | 12 | 18 | 0 | 424.1s | **6 / 9** | 0 | \$0.0834 | \$0.0417 |
| `session-window-debug` | `candidate-a-repro-first` | 18 | 24 | 0 | 415.9s | **7 / 9** | 0 | \$0.0931 | \$0.0466 |

All 4 arms ran with `systemInjected: true`, `rootLimited: false`, `maxSteps: 30`, and `runtimeCacheEnabled: true`.

## Cost, Token Usage & Cache Summary

- **Total arms executed**: 4 / 8 max (Validation & Holdout skipped after `0/2` Search rejection)
- **Model calls**: 54 (guard ceiling: 240)
- **Token totals**: `inputTokens: 45,640` · `cacheReadTokens: 2,020,352` · `outputTokens: 175,205`
- **Unreported optional telemetry**: `cacheWriteTokens: null`, `reasoningTokens: null` across all 4 arms (preserved as `null`, never coerced to `0`; `billableUsageComplete: true`, `telemetryComplete: false`)
- **Estimated cost** (DeepSeek-V4.1-Flash-1214 rates as of 2026-12-23):
  - **Peak**: **\$0.2361** (`$0.23606`)
  - **Off-peak**: **\$0.1180** (`$0.11803`)
- **DSH runtime cache impact**: Arm 1 packed and cached `dsh-0.3.0-rc.4-x86_64-glibc.tar.gz` (268 MB); arm 2 hit the cache and reduced total wall time on `bun-sourcemap-leak` from `367.7s` to `198.4s` (standalone `--install-only` benchmark dropped `agent_setup` from `160.8s` to `15.9s`, ~10.1× faster).

## Inspect the Reports

- Summary HTML report: [reports/demo-summary.html](reports/demo-summary.html)
- Summary Markdown report: [reports/demo-summary.md](reports/demo-summary.md)
- Detailed paired aggregate HTML (Reader): [archive/candidates/candidate-a-repro-first/reports/aggregate.html](archive/candidates/candidate-a-repro-first/reports/aggregate.html)
- Detailed paired aggregate Markdown: [archive/candidates/candidate-a-repro-first/reports/aggregate.md](archive/candidates/candidate-a-repro-first/reports/aggregate.md)
- Campaign summary: [archive/summary.md](archive/summary.md)
- Machine-readable summary: [summary.json](summary.json)
- Live progress log: [tbench-progress.log](tbench-progress.log)

Online hosted views:
- <https://dsh-agent-rsi.github.io/demos/tbench-smoke-p0-30s/reports/demo-summary.html>
- <https://dsh-agent-rsi.github.io/demos/tbench-smoke-p0-30s/archive/candidates/candidate-a-repro-first/reports/aggregate.html>

## How to Reproduce

No Terminal-Bench task files, solutions, or tests are committed here. To re-run from scratch on your own machine:

```bash
# 1. Verify Docker + Harbor CLI/uvx + API key policy (zero API cost)
npm run tbench:doctor -- --json

# 2. Fetch pinned Terminal-Bench v4.1.0 tasks into isolated Host Vault
npm run tbench:fetch

# 3. Run the same 30-step Smoke experiment (budget cap: 240 calls / $1.00)
DEEPSEEK_API_KEY="sk-..." npm run tbench:smoke -- \
  --live \
  --model deepseek-flash \
  --max-steps 30 \
  --max-total-model-calls 240 \
  --max-cost-usd 1.00 \
  --json
```
