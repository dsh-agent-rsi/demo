# DSH Agent RSI Demo — TBENCH-SMOKE Report

- **Run ID**: `p0-smoke-30s`
- **Generated at**: 2026-12-26T11:58:22.539Z
- **Mode**: `tbench-smoke` (live Harbor Docker Fresh-Episode execution)
- **Optimization level**: L1 (preset selection & automated evaluation)
- **Dataset**: Terminal-Bench `v4.1.0` (commit `4070d6cef56a`, preset `smoke`, 2 search / 1 validation / 1 holdout)
- **Execution semantics**: `fresh_episode` (harbor-docker; isolated container per arm, not checkpoint fork)
- **Stop reason**: `completed`
- **Validation passed**: none
- **Final selected**: `seed` (`no_candidate_admitted`)
- **Verdict**: `maintained` (search: `maintained`, validation: `—`, holdout: `skipped`)
- **Outcome**: No candidate beat or passed admission gates over baseline (all candidates rejected, inconclusive, or errored).
- **Benchmark disclosure**: Terminal-Bench v4.1.0 is a public benchmark. Even with strict local Vault/Verifier/Holdout isolation, prior exposure of public tasks during foundation model pretraining cannot be ruled out and must be disclosed alongside results.
- **Models**: evaluate=`deepseek-flash` (fresh_episode)

## Candidates

| Candidate | Status | Stage | Search Pass Rate | Paired Δ | Validation Pass Rate | Hypothesis |
| --- | --- | --- | --- | --- | --- | --- |
| `seed` | `seed` | `full` | 0/2 (0.0%) | — | — | Baseline seed configuration. |
| `candidate-a-repro-first` | `rejected` | `full` | 0/2 (0.0%) | 0.0pp (vs 0.0%) | — | Reproduce the failure and inspect build/test configuration before patching to avoid blind edits. |

## Holdout Verification (Fresh Episode)

- Skipped (`no_candidate_admitted`): No non-seed candidate passed admission gates; Holdout verification was not run.

## Execution & Budget Summary

- **Task executions (arms)**: 4 (billable usage reported: 4/4)
- **Recorded model calls**: 54
- **Estimated total cost**: $0.2361 (https://api-docs.deepseek.com/quick_start/pricing/ (DeepSeek-V4.1-Flash-1214) [peak, 2026-12-23])
- **Telemetry completeness**: partial (missing cacheWriteTokens=4/4, reasoningTokens=4/4; billableUsageComplete=`true`, telemetryComplete=`false`). Unreported optional fields do not imply extra billing.
- **Replay / DSH cost**: $0.2361 (4/4 arms with usage)
- **Proposer cost**: $0.0000 (0 call(s), 0 unmetered)
- **Enforcement distinction**: `maxSteps` / `maxRounds` / `maxCandidates` / `maxReplayCalls` are hard limits; USD caps and `--max-total-model-calls` are soft/estimated checkpoints checked between tasks and candidates.

## Baseline Search Failure Analysis

- `task_failed`: 2

## Generated Artifacts

- [demo-summary.html](demo-summary.html)
- [demo-summary.md](demo-summary.md)
- [../archive/summary.md](../archive/summary.md)

> Real LLM evaluations can show no improvement, maintained ties, regressions, or variance across runs. The workflow guarantees reproducibility of the harness and grader, not guaranteed evolution.
