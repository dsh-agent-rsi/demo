# Changelog

All notable changes to `@dsh-agent-rsi/demo` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
