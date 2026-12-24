# DSH Agent RSI Demo

[English](README.md) · [AGENTS.md](AGENTS.md) · [更新日志](CHANGELOG.md)

[`dsh-agent-rsi`](https://github.com/dsh-agent-rsi)（AI-first、Agent-native 递归自我改进实验基础设施 — [设计理念](https://dsh-agent-rsi.github.io/zh-CN/introduction/design-philosophy.html) · [自主研究智能体指南](https://dsh-agent-rsi.github.io/zh-CN/agent-integration/autonomous-researcher-guide.html)）的最小可运行入门示例，基于本地确定性生成的 **MiniShop SQLite** 数据集。

> **定位说明**：`demo` 中的预置策略、模拟模型与 12 任务 MiniShop 切分仅用于教学、可复现性与低成本验证，**不**代表整个框架的能力上限或最终研究范式。

通过 JSON v1 协议将四个核心工具完整串接起来：

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay)（`0.4.0`）：项目级 Git 检查点、分级诊断轨迹与受控 A/B 分叉重放
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval)（`0.4.0`）：隔离的只读 SQL 结果评分、`readonly-workspace` 写入门禁、成本核算与统计聚合
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader)（`0.3.0`）：XSS 隔离的单文件 HTML 与 Markdown 报告
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator)（`0.4.0`）：变更信赖域、不可变 Harness 快照、L0 预检、L1 **Canary** 快速失败筛选、Search/Validation 门禁、v2 追加式账本与 Fresh-Seed Holdout 独立验证

环境要求：**Node.js >= 22**（内置 `node:sqlite`，零原生编译依赖）和 **Git**，支持 **Linux / macOS / Windows**。

## 四种运行模式

| 模式 | 模型调用 | 最大执行臂数 | 成本 | 目标 |
| --- | --- | --- | --- | --- |
| `offline` | 模拟模型（对真实 SQLite 执行查询） | — | 免费 | 无 API Key 验证完整 `orchestrator → eval → reader` 工具链 |
| `quick` | 真实 `dsh` 模型 + 内置 L1 优化器（`2/1/1`，1 候选） | **12** | 最低（减少约 78% 任务） | 第一次低成本真实闭环体验 |
| `minimal` | 真实 `dsh` 模型 + 内置 L1 优化器（`6/3/3`，2 候选，**Canary**） | **54** | 较低 | 完整 MiniShop 真实实验 |
| `autonomous` | 真实 `dsh` 模型 + 外部 CLI L2 优化器（`6/3/3`，**Canary**） | **126** | 可控 | 自主动态优化 Prompt 实验 |

## 研究能力分层（L1 / L2 / L3）

| 层次 | 能力 | 当前状态 |
| --- | --- | --- |
| **L1** | 预设策略的自动评估与筛选（`schema-first` / `semantic-verify` / `strict-audit`） | 已实现（`offline` / `quick` / `minimal`） |
| **L2** | 基于失败反馈动态生成新 Prompt | `autonomous` 已支持接口（需外部 CLI），待真实验证 |
| **L3** | 自主修改 Harness 结构、工具与多代理协作策略 | 超出本入门 Demo 范围 |

## 快速开始

> **默认安全预览**：`npm run quick`、`npm run minimal` 和 `npm run autonomous` 默认**不会**调用付费模型，必须显式传入 `--live` 才会执行真实实验。
>
> **Windows PowerShell 提示**：`npm.ps1` 包装器可能会吞掉 `--` 后的参数。在 PowerShell 下请使用 `npm.cmd run quick -- --live --account`，或直接调用 Node：`node --disable-warning=ExperimentalWarning scripts/run.mjs quick --live --account`。

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. 分层环境检查（不触发付费模型调用）
npm run doctor

# 2. 免费完整链路验证（无需 API Key 或 dsh）
npm run offline

# 3. 预览任务执行次数与费用区间（默认安全预览，0 调用）
npm run quick
npm run minimal
# Windows PowerShell: npm.cmd run quick -- --account

# 4. 最低成本真实实验（最多 12 次任务执行，需显式 --live）
npm run quick -- --live --account --max-total-model-calls 60
# Windows PowerShell:
# npm.cmd run quick -- --live --account --max-total-model-calls 60

# 5. 带费用软上限的完整真实实验
npm run minimal -- --live --account --max-cost-usd 0.50

# 6. 接入外部 CLI 优化器的自主实验
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous -- --live --account --max-total-model-calls 300

# 7. 查看最新报告（按 .demo/runs/<mode>/<runId>/ 隔离）、导出便携副本或安全重置
npm run report
npm run export -- --out ./saved-run
npm run reset
```

## 客观判定（严禁把平局报告为改进）

报告将**准入状态**（`admitted` / `rejected` / `inconclusive` / `error`）、**候选选择明细**（`validationPassedCandidates`、`admittedCandidates`、`selectedCandidateId`、`selectionReason`、`holdoutSkipReason`）与**实验结果判定**严格分离，并独立展示 `search`、`validation`、`holdout` 与 `overall`：

| 判定 | 含义 |
| --- | --- |
| `improved` | 成功率严格提高 |
| `cost_improved` | 成功率持平，且输出 Token 或步数严格下降（> 1%）且另一指标未上升 |
| `maintained` | 成功率持平，无显著成本下降（**绝不**报告为“已验证改进”）。当有候选通过验证但与 `seed` 同分并被奥卡姆平局规则保留 `seed` 时，明确报告 `selectionReason: "seed_preferred_over_admitted"` 与 `holdoutSkipReason: "seed_preferred"`，而不再误报“无候选通过”。 |
| `regressed` | 成功率下降或出现配对回归 |
| `inconclusive` | 评测错误、指标缺失或 Holdout 未验证 |

## 只读隔离、预算与安全边界

- **只读权限模式**：真实 `dsh-replay record` 默认传 `--permission-mode read-only`（可通过 `--permission-mode` 覆盖）。
- **多层 SQL 保护**：`harness/tools/readonly-sql.mjs` 结合注释/字面量/引号标识符剥离校验、写关键字拦截、`readOnly: true` 与 `PRAGMA query_only = ON`。
- **工作区与数据库哈希完整性**：`evaluators/evaluation.yaml` 强制启用 `readonly-workspace`（`type: diff`、`max_files: 0`、`required: true`）；每次录制后、每次评分时（`db_tampered`）以及实验结束时均复验 MiniShop SQLite 的 canonical SHA-256。
- **外部优化器隔离**：`proposers/external.mjs` 在独立的临时 `cwd` 中执行外部 CLI，并将优化器调用遥测单独记录到 `proposer-usage.jsonl`。
- **分层 `doctor` 就绪检测**：`npm run doctor` 将 `commandAvailability`（`dsh` CLI 可用性）、`credentialHints`（仅检测 `.credentials.yaml`、`.credentials.yml`、`credentials.*`、`auth.json`、`account.json`、`settings.yaml` 等本地线索是否存在，**绝不读取或打印密钥**）与 `authCheck`（`--verify-auth` 仅执行 `dsh --help` 探测，标记为 `cli_probe_only`，不代表在线账号已鉴权）明确分开，表格列名为 `CredHint`。
- **硬上限与估算预算护栏分离**：
  - **硬执行上限**：`dsh-replay --max-steps`（作用于 `compare`/`run` 分支）与 `dsh-orchestrator` `budget.maxRounds` / `maxCandidates` / `maxReplayCalls`。
  - **逐候选预算重算**：轮次之间 `demo` 基于实际已用量、剩余任务、重复数、Canary 能否复用以及 Holdout 预留调用 `computeCandidateReplayRequirements` 重新计算，并检查 `orchestrator` 返回的 `budgetExhaustedDimension === "maxReplayCalls"`（兼容旧版 `orchestrator@0.4.0` 回退），避免多候选在预算充足时误停，同时在低预算时安全止损。
  - **估算/软预算护栏与早停控制**：`--max-total-model-calls` 与 `--max-cost-usd` 在每次录制任务前、每个候选前后及 Holdout 前检查（注意：调用数上界估算按 `maxSteps` 计算录制臂，但 `dsh-replay record` 忽略 `--max-steps`）。内置确定性提案器仅允许具备资格且通过验证的候选触发 100% 搜索满分早停；如需面向效率继续优化，可传入 `--no-early-stop`（或设置 `DSH_DEMO_STOP_ON_PERFECT=0`）。
- **诚实遥测与模型来源**：
  - 用量汇总分字段记录缺失次数（`usageMissingCounts`），全为 `null` 的可选字段（如未上报的 `reasoningTokens: null`）保持为 `null`，**绝不**强转为 `0`。同时区分 `billableUsageComplete`（计费必需字段完整性）与 `telemetryComplete` / `usageComplete`（全部 5 字段完整性），明确提示缺失可选遥测不代表额外计费；缺失计费必需用量或外部优化器未上报用量时严格标记 `costKnown: false`（`estimatedCostUsd: null`），绝不伪造 `$0`。
  - `models` 严格区分运行时实测的 `arm.model` 与配置推断的 `arm.variant.model`（`recordSource` / `evaluateSource`：`"observed" | "inferred" | "unknown"`），并纳入 Holdout `replay-compare.json` 产物；仅当两侧均为实测值时才计算 `aligned`，否则返回 `aligned: null` 并在报告中标注 `(inferred)`。
- **按运行隔离与便携导出**：每次运行独立写入 `.demo/runs/<mode>/<runId>/`（支持 `--run-id <ID>` 自定义）。生成的 HTML/Markdown 报告使用相对 POSIX 链接；在执行 `npm run reset` 前，可运行 `npm run export -- --out <DIR> [--mode <MODE>] [--run-id <ID>] [--force]` 将 `reports/`、`archive/`（排除 `wt/`）及元数据导出到持久目录。
- **诚实边界说明**：
  - `dsh-replay record` 当前不支持 `--max-steps`，步数限制仅作用于 `compare` / `run` 分支。
  - 传入 `--provider` / `--model` / `--reasoning-effort` 时在 `replay >= 0.4.0` 上原生转发给 `dsh-replay record`（兼容旧版 `0.2.1` 自动回退），报告中会同时展示 `models.record` 与 `models.evaluate` 是否一致。
  - 物理分目录与 `freezeEvalSpecs` 能降低误读与防篡改，但操作系统级强隔离仍需容器或虚拟机。
  - Git 不保证跨检出保留 `0o444` 只读位，因此依赖每次任务后的内容哈希复验。
  - 真实模型实验完全可能出现 `maintained`、`regressed` 或 `inconclusive`。

## 安全初始化与 `reset` 标记保护

Demo 初始化运行目录时会写入 `.dsh-demo-root` 标记文件。初始化（含自定义 `DSH_DEMO_HOME`）与 `npm run reset` 均遵循：
1. 若目录非空且缺少或损坏 `.dsh-demo-root` 标记（或标记为符号链接），**直接拒绝执行**，绝不污染或误删外部目录。
2. 重置时仅清理白名单内的已知产物（`db`、`agent-workspace`、`runs`、`latest.json`、`mock-branches`、`mock-store`、`.dsh-demo-root`）。
3. 保留目录中与 Demo 无关的其他文件。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run doctor` | 分层检测：`Runtime`、`CredHint`（仅查文件存在）、`Auth`（默认 `not_checked`；`--verify-auth` 为 `cli_probe_only`）、`Proposer`、`Ready` |
| `npm run offline` | 免费完整链路验证（真实 SQLite + 真实 `eval`/`reader`/`orchestrator`） |
| `npm run quick` | 预览 12 次执行的 `quick` 计划；加 `-- --live`（PowerShell 用 `npm.cmd run quick -- --live`）运行 |
| `npm run minimal` | 预览含 Canary 预筛的完整 `6/3/3` 计划；加 `-- --live` 运行（效率实验可加 `--no-early-stop`） |
| `npm run autonomous` | 预览外部 CLI L2 计划；加 `-- --live`（配置 `DSH_DEMO_PROPOSER_CMD`）运行 |
| `npm run report` | 展示 `Run ID`、分层判定（`search`/`validation`/`holdout`）、选择/跳过原因、模型来源、遥测完整度、DB 完整性与相对报告路径 |
| `npm run export -- --out <DIR>` | 导出 `reports/`、`archive/`（排除 `wt/`）及便携相对链接元数据（支持 `--mode`、`--run-id`、`--force`） |
| `npm run reset` | 基于 `.dsh-demo-root` 标记安全清理已知 Demo 产物 |
| `npm test` | 运行完整 `node:test` 测试套件 |

常用可选参数：`--run-id <ID>`、`--no-early-stop`、`--mode <MODE>`（用于 `export`）、`--out <DIR>`、`--force`。

## 许可证

[MIT](LICENSE)
