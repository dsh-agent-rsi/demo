# DSH Agent RSI Demo

[English](README.md) · [AGENTS.md](AGENTS.md) · [更新日志](CHANGELOG.md)

[`dsh-agent-rsi`](https://github.com/dsh-agent-rsi)（AI-first、Agent-native 递归自我改进实验基础设施 — [设计理念](https://dsh-agent-rsi.github.io/zh-CN/introduction/design-philosophy.html) · [自主研究智能体指南](https://dsh-agent-rsi.github.io/zh-CN/agent-integration/autonomous-researcher-guide.html)）的跨平台可运行实验套件，内置**两套互补数据集**：

1. **MiniShop SQLite**（默认，零外部下载）——确定性本地 SQLite 数据集，适合免费 CI、协议回归与低成本 Checkpoint Replay 闭环。
2. **Terminal-Bench `v4.1.0`**（按需拉取，基于 Harbor CLI + 本地 Docker）——真实软件/系统工程排错基准，以 **Fresh-Episode**（`executionMode: "fresh_episode"`）独立容器和官方 `separate` Verifier 评测。

> **定位说明**：`demo` 中的预置策略、模拟模型与入门切分用于教学、可复现性与 P0 验证，**不**代表整个框架的能力上限或最终研究范式。

通过 JSON v1 协议将四个核心工具完整串接起来：

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay)（`0.4.0`）：项目级 Git 检查点、分级诊断轨迹与受控 A/B 分叉重放（Terminal-Bench 下通过 `scripts/lib/harbor-replay.mjs` 桥接 Fresh-Episode 试验）
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval)（`0.4.1`）：隔离确定性评分（`sql-result.mjs` / `tbench-reward.mjs`）、`readonly-workspace` 写入门禁、成本核算与统计聚合
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader)（`0.3.0`）：XSS 隔离的单文件 HTML 与 Markdown 报告
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator)（`0.4.1`）：变更信赖域、不可变 Harness 快照、L0 预检、L1 **Canary** 快速失败筛选、Search/Validation 门禁、v2 追加式账本与独立 Holdout 验证

环境要求：**Node.js >= 22**（内置 `node:sqlite`，零原生编译依赖）和 **Git**，支持 **Linux / macOS / Windows**。Terminal-Bench 模式额外需要 **Docker** 与可选 **Harbor CLI**（`>=0.31.0`，可通过 `uv tool install harbor` 或 `uvx --from harbor harbor` 调用）。

## 运行模式

### MiniShop SQLite（Checkpoint Replay）

| 模式 | 模型调用 | 最大执行臂数 | 成本 | 目标 |
| --- | --- | --- | --- | --- |
| `offline` | 模拟模型（对真实 SQLite 执行查询） | — | 免费 | 无 API Key 验证完整 `orchestrator → eval → reader` 工具链 |
| `quick` | 真实 `dsh` 模型 + 内置**预设选择（Preset Selection）**（`2/1/1`，1 候选） | **12** | 最低（减少约 78% 任务） | 第一次低成本真实闭环体验 |
| `minimal` | 真实 `dsh` 模型 + 内置**预设选择（Preset Selection）**（`6/3/3`，2 候选，**Canary**） | **54** | 较低 | 完整 MiniShop 真实实验 |
| `autonomous` | 真实 `dsh` 模型 + 外部 CLI **动态 Prompt 合成（Dynamic Prompt Synthesis）**（`6/3/3`，**Canary**） | **126** | 可控 | 自主动态优化 Prompt 实验 |

### Terminal-Bench `v4.1.0`（Harbor Fresh-Episode Docker）

| 模式 | 预设与切分 | 执行语义 | 最大执行臂数 | 目标 |
| --- | --- | --- | --- | --- |
| `tbench-smoke` | `smoke`（`2/1/1`：`bun-sourcemap-leak`、`session-window-debug` / `risk-scorer-replay` / `mvcc-lsm-compaction`） | `fresh_episode`（`harbor-docker`） | **8**（`0` 录制臂） | P0 真实工程任务闭环验证（内置**预设选择**：`repro-first` / `verify-artifacts`） |
| `tbench-quick` | `quick`（`6/3/3`：覆盖 Software / ML / Operations 的 12 道单服务轻量 CPU 题） | `fresh_episode`（`harbor-docker`） | **24**（`0` 录制臂） | P1 混合难度真实 RSI 演示（兼顾提升空间与回归门禁） |
| `tbench-autonomous` | `smoke`（`2/1/1`）或 `--preset quick`（`6/3/3`） | `fresh_episode`（`harbor-docker`） | **14**（`smoke`） | 基于隔离 `public-search-tasks/` 的外部 CLI **动态 Prompt 合成** |

> **Fresh Episode 与 Checkpoint Replay 语义区分**：Terminal-Bench 每次执行均在全新 Docker 容器中从头运行（`executionMode: "fresh_episode"`、`validity: "fresh_episode"`、`replay: "fresh_episode"`、`0` 录制臂），不伪造 Checkpoint 分叉复现能力。所有产物与报告均明确标注该差异。

### 推荐的三层 Demo 体验路线

| 层级 | 命令 | 估算费用 | 主要测出什么情况 |
| --- | --- | --- | --- |
| **1. 零成本全门禁体验** | `npm run offline` + `--scenario overfit / maintained / regression` | **\$0** | 全部 4 种核心 RSI 判定（`improved`、`overfit` 验证拦截、`maintained` 奥卡姆平局 `seed_preferred_over_admitted`、`regression` 回归门禁 `maxRegressions: 0`） |
| **2. 真实 Checkpoint Replay** | `npm run quick -- --live ...`（及 `--no-early-stop`） | ~\$0.02 | 同起点分叉、`models.aligned` 模型对齐校验、诚实平局 / 效率帕累托优化 |
| **3. 真实 Docker 工程任务** | `npm run tbench:smoke -- --live ...` → `tbench:quick` / `tbench:autonomous` | \$0.24–\$2.00 | Fresh-Episode 容器、运行时缓存加速（160.8s → 15.9s）、实时进度流、零通过率拒绝与自主动态 Prompt 合成 |

## Demo 操作面与标准 RSI 等级的对应关系

为避免将入门 `demo` 的预置操作面与官网标准 [RSI 研究能力等级](https://dsh-agent-rsi.github.io/zh-CN/introduction/design-philosophy.html)（`L1` Harness 优化、`L2` 自主设计 Agent 架构、`L3` 递归改进研究方法）混为一谈，`demo` 使用具体的**操作面（Operation Surfaces）**命名：

| 操作面（Operation Surface） | 变更对象 | 对应标准 RSI 等级 | 当前状态 |
| --- | --- | --- | --- |
| **Preset Selection（预设选择）** | 内置预置 Prompt 策略的自动评估与筛选 | **L1**（Harness 优化入门子集） | 已实现（`offline` / `quick` / `minimal` / `tbench-smoke` / `tbench-quick`） |
| **Dynamic Prompt Synthesis（动态 Prompt 合成）** | 基于失败反馈通过外部 CLI 动态生成新 Prompt | **L1**（Harness 优化 — Prompt 合成） | 已支持 `autonomous` 与 `tbench-autonomous`（`--proposer-cmd` / `DSH_DEMO_PROPOSER_CMD`） |
| **Structural Cordis Patch（结构化 Cordis 补丁）** | 修改 Harness 结构、工具与多代理协作策略（`patch` + `files`） | **L1 → L2**（架构设计能力面） | `DshRsiHarborAgent` 已支持受保护 ID 校验下的注入；自主结构搜索暂不在入门预设范围内 |

*（标准 **L3 — 递归改进研究方法**，即研究策略修改并产生更强的后继研究策略，不属于 `demo` 入门预设范围。）*

## 快速开始（MiniShop）

> **默认安全预览**：`npm run quick`、`npm run minimal`、`npm run autonomous`、`npm run tbench:smoke`、`npm run tbench:quick` 与 `npm run tbench:autonomous` 默认**不会**调用付费模型，必须显式传入 `--live` 才会执行真实实验。
>
> **Windows PowerShell 提示**：`npm.ps1` 包装器可能会吞掉 `--` 后的参数。在 PowerShell 下请使用 `npm.cmd run quick -- --live --account`，或直接调用 Node：`node --disable-warning=ExperimentalWarning scripts/run.mjs quick --live --account`。

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. 分层环境检查（不触发付费模型调用）
npm run doctor

# 2. 免费完整链路验证（覆盖全部 4 种 RSI 判定与门禁，无需 API Key 或 dsh）
npm run offline                          # improved：Search ↑ → Validation ✓ → Holdout ✓
npm run offline -- --scenario overfit    # Search ↑ → Validation ✗（跳过 Holdout）
npm run offline -- --scenario maintained # 与基线平局且更复杂 → seed_preferred_over_admitted
npm run offline -- --scenario regression # 修好 2 题破坏 1 题 → 触发 maxRegressions: 0 拒绝

# 3. 预览任务执行次数与费用区间（默认安全预览，0 调用）
npm run quick
npm run minimal
# Windows PowerShell: npm.cmd run quick -- --account

# 4. 最低成本真实实验（最多 12 次任务执行，需显式 --live）
npm run quick -- --live --account --max-total-model-calls 60

# 5. 带费用软上限的完整真实实验
npm run minimal -- --live --account --max-cost-usd 0.50

# 6. 接入外部 CLI 优化器的自主实验
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous -- --live --account --max-total-model-calls 300

# 7. 查看最新报告（按 .demo/runs/<mode>/<runId>/ 隔离）、导出便携副本或安全重置
npm run report
npm run export -- --out ./saved-run
npm run reset
```

## 快速开始（Terminal-Bench `v4.1.0` + Harbor）

Terminal-Bench `v4.1.0` 题目（Apache-2.0，固定 commit `4070d6cef56a7d20cb5dc98d5e10ada88a6b9440`）通过 Git sparse-checkout 按需下载到宿主机隔离目录（`.demo/vault/benchmarks/terminal-bench-4.1/`，权限 `0700`），不会提交进本仓库。

```bash
# 1. 按需拉取固定版本 v4.1.0 的 P0 smoke 4 道单服务轻量题（2 CPU / 4 GB）
npm run tbench:fetch
# 或拉取 P1 分层 quick 切分（6/3/3 = 12 题）：
npm run tbench:fetch -- --preset quick

# 2. 检查 Docker、Harbor CLI（或 uvx）、Vault 校验和与 API Key 线索（零费用）
npm run tbench:doctor

# 3. 零 API 费用的 Oracle + NOP Docker 自检（验证独立 Verifier 与 reward.json）
npm run tbench:doctor -- --verify-oracle --task bun-sourcemap-leak

# 4. 预览 Fresh-Episode 执行次数与预算区间（默认安全预览，0 付费调用）
npm run tbench:smoke -- --model deepseek-flash
npm run tbench:quick -- --model deepseek-flash

# 5. 运行真实 Terminal-Bench P0 smoke 实验（仅允许 API Key 或 --base-url 可信代理，拒绝 --account）
DEEPSEEK_API_KEY="sk-..." npm run tbench:smoke -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 240 --max-cost-usd 1.00
# 可选参数：--dsh-version 0.3.0-rc.4、--skip-install（预烘焙镜像）、--base-url http://...、--api-key-name CUSTOM_KEY

# 6. Terminal-Bench 外部 CLI 动态 Prompt 合成（canonical L1；Research Agent 仅能读取 public-search-tasks/）
DEEPSEEK_API_KEY="sk-..." DSH_DEMO_PROPOSER_CMD="<cmd>" npm run tbench:autonomous -- --live --model deepseek-flash --max-steps 30 --max-total-model-calls 450 --max-cost-usd 2.00
```

### 真实云端参考示例（`p0-smoke-30s`）

在消耗你自己的 API 额度之前，可以先查看、下载并复现我们于 2026-12-26 在云端实跑完成的脱敏归档（`deepseek-flash`、Terminal-Bench `v4.1.0`、Harbor `0.31.0`、`@deepseek-ai/dsh@0.3.0-rc.4`、`maxSteps=30`、`fresh_episode`）：

- **下载 / 浏览完整示例目录**：[`examples/tbench-smoke-p0-30s/`](examples/tbench-smoke-p0-30s/README.md)
- **在线查看 HTML 报告**：[总览报告](https://dsh-agent-rsi.github.io/demos/tbench-smoke-p0-30s/reports/demo-summary.html) · [配对聚合报告](https://dsh-agent-rsi.github.io/demos/tbench-smoke-p0-30s/archive/candidates/candidate-a-repro-first/reports/aggregate.html)
- **真实结论**：`maintained`（`candidate-a-repro-first` 在 Search 为 `0/2` 被拒绝，自动跳过 Validation / Holdout）：
  - `bun-sourcemap-leak`：`baseline` **35/37**（367.7s，首次打包 268 MB 缓存）vs `candidate-a-repro-first` **28/37**（198.4s，命中缓存）
  - `session-window-debug`：`baseline` **6/9**（424.1s）vs `candidate-a-repro-first` **7/9**（415.9s）
- **实测消耗**：**54 次模型调用**，未命中 `45,640` / 缓存命中 `2,020,352` / 输出 `175,205` tokens（高峰 **\$0.2361** / 错峰 **\$0.1180**；`cacheWriteTokens: null`、`reasoningTokens: null`）。

### Terminal-Bench 混合架构、隔离与披露

- **Node.js Adapter + 可选 Harbor CLI**：四个核心 `@dsh-agent-rsi/*` 包保持纯 Node.js 独立性；容器编排、多服务环境与官方 `separate` 模式 Verifier 由可选 Harbor CLI（`>=0.31.0`）承担。
- **薄封装官方 `DeepSeekHarness`**：`integrations/harbor/dsh_rsi_agent.py` 继承 Harbor 官方 `DeepSeekHarness`（`--profile headless --patch <patch.yml> --json`），通过 `integrations/harbor/dsh_rsi_cordis_plugin.mjs` 注入候选 `system` 提示词、合并受保护 ID 校验后的 Cordis `patch`（禁止覆写 `llm-pi-ai`、`agent-default-model`、`dsh-rsi-harness-injector`）并硬限制 `maxSteps` / `maxTreeSteps`。
- **仅 API Key / 可信推理代理鉴权**：Terminal-Bench **拒绝 `--account`**，避免把宿主机 `~/.dsh` 登录凭据挂载进容器；支持独立 API Key 环境变量（默认按 provider 检测，也支持 `--api-key-name <VAR>`）或 `--base-url` 本地代理。
- **Host Vault 与 Research Agent 隔离**：完整任务目录（含 `solution/`、`tests/`、Validation 与 Holdout）存放在 `0700` 权限的 `.demo/vault/benchmarks/terminal-bench-4.1/`，仅将 Search 切分的 `instruction.md` 投影到 `<runDir>/public-search-tasks/`。`proposers/external.mjs` 会剥离 `DSH_TBENCH_*`、`DSH_DEMO_HOME`、`DSH_REPLAY_BIN`、`DSH_EVAL_BIN` 与 `DSH_READER_BIN` 环境变量；`harbor-replay.mjs` 剥离 `thinking` 思维链并对诊断日志和 `finalText` 进行密钥脱敏。
- **评分优先级与 8 类故障分类**：严格遵循 Harbor `reward.json > reward.txt` 优先级（支持多指标字典与 `ctrf.json` 汇总），将每次执行归入 8 类有界状态：`none`、`task_failed`、`verifier_error`、`environment_error`、`agent_setup_error`、`api_error`、`timeout`、`step_limit`。
- **实验局限披露**：
  - **公开基准污染说明**：Terminal-Bench `v4.1.0` 为公开 Apache-2.0 数据集；本地隔离能防止实验期泄漏，但无法保证基础模型预训练未接触过公开题目。
  - **切分规模说明**：`smoke`（`2/1/1`）仅用于 P0 端到端可行性验证；`quick`（`6/3/3`）提供跨领域混合题集用于 P1 演示，同样不宣称具备正式统计显著性。
  - **多服务/高资源题目排除**：`payments-pipeline-fix`、`nextjs-performance`、`legacy-utility-triage`（多服务 compose / `[[verifier.collect]]`）以及 `distributed-dedup`、`data-anonymization`（高 CPU/内存/超时上限）已在 `datasets/terminal-bench/manifest.json` 中显式排除在 P0 轻量 `smoke` 之外。
  - **容器 TLS 与预烘焙镜像**：若宿主机代理导致容器内 `npm install -g @deepseek-ai/dsh` 出现 TLS 校验错误，请使用预烘焙镜像并配合 `--skip-install` 与固定 `--dsh-version`。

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
- **外部优化器隔离**：`proposers/external.mjs` 在独立的临时 `cwd`（或可选持久化研究工作区）中执行外部 CLI，剥离 `DSH_TBENCH_*`、`DSH_DEMO_HOME`、`MINISHOP_DB*` 及核心工具环境变量，并将优化器调用遥测单独记录到 `proposer-usage.jsonl`。
- **分层 `doctor` 就绪检测**：`npm run doctor` 将 `commandAvailability`、`credentialHints`（仅查文件存在，**绝不读取或打印密钥**）与 `authCheck`（`--verify-auth` 为 `cli_probe_only`）明确分开。`npm run tbench:doctor` 额外检查 Docker、Harbor CLI/`uvx`、Host Vault 完整性、API Key 策略（支持 `--api-key-name`）与可选 `--verify-oracle` 自检。
- **硬上限与估算预算护栏分离**：
  - **硬执行上限**：`dsh-replay --max-steps`（MiniShop `compare`/`run` 分支）、`dsh_rsi_cordis_plugin` `maxSteps`/`maxTreeSteps`（Terminal-Bench Fresh-Episode 臂）与 `dsh-orchestrator` `budget.maxRounds` / `maxCandidates` / `maxReplayCalls`。
  - **逐候选预算重算**：轮次之间 `demo` 调用 `computeCandidateReplayRequirements` 重算剩余配额，并检查 `orchestrator` 返回的 `budgetExhaustedDimension === "maxReplayCalls"`。
  - **估算/软预算护栏与早停控制**：`--max-total-model-calls` 与 `--max-cost-usd` 在任务间、候选间及 Holdout 前检查；如需面向效率继续优化，可传入 `--no-early-stop`（或 `DSH_DEMO_STOP_ON_PERFECT=0`）。
- **诚实遥测与模型来源**：
  - 用量汇总分字段记录缺失次数（`usageMissingCounts`），全为 `null` 的可选字段（如 `reasoningTokens: null`）保持为 `null`，**绝不**强转为 `0`；区分 `billableUsageComplete` 与 `telemetryComplete` / `usageComplete`；缺失计费必需用量或存在未计量外部优化器调用时严格标记 `costKnown: false`（`estimatedCostUsd: null`），绝不伪造 `$0`。
  - `models` 严格区分运行时实测的 `arm.model` 与配置推断的 `arm.variant.model`（`recordSource` / `evaluateSource`：`"observed" | "inferred" | "unknown"`），Harbor 缺失 `model_info.name` 时不伪造实测值，仅当两侧均为实测值时计算 `aligned`。
- **按运行隔离与便携导出**：每次运行独立写入 `.demo/runs/<mode>/<runId>/`（支持 `--run-id <ID>`），使用相对 POSIX 链接，可通过 `npm run export -- --out <DIR> [--mode <MODE>] [--run-id <ID>] [--force]` 导出持久副本。
- **诚实边界说明**：
  - `dsh-replay record` 当前不支持 `--max-steps`，步数限制仅作用于 `compare` / `run` 分支。
  - `--provider` / `--model` / `--reasoning-effort` 原生转发至 `dsh-replay record`（`replay >= 0.4.0`）与 Harbor `DshRsiHarborAgent`。
  - MiniShop 通过物理分目录与 `freezeEvalSpecs` 降低误读，Terminal-Bench 则进一步提供容器级执行隔离与独立 Verifier 环境。
  - 真实模型实验完全可能出现 `maintained`、`regressed` 或 `inconclusive`。

## 安全初始化与 `reset` 标记保护

Demo 初始化运行目录时会写入 `.dsh-demo-root` 标记文件。初始化（含自定义 `DSH_DEMO_HOME`）与 `npm run reset` 均遵循：
1. 若目录非空且缺少或损坏 `.dsh-demo-root` 标记（或标记为符号链接），**直接拒绝执行**，绝不污染或误删外部目录。
2. 重置时仅清理白名单内的已知产物（`db`、`agent-workspace`、`runs`、`latest.json`、`mock-branches`、`mock-store`、`vault`、`.dsh-demo-root`）。
3. 保留目录中与 Demo 无关的其他文件。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run doctor` | MiniShop 分层检测：`Runtime`、`CredHint`、`Auth`、`Proposer`、`Ready` |
| `npm run offline` | 免费 MiniShop 完整链路验证（真实 SQLite + 真实 `eval`/`reader`/`orchestrator`） |
| `npm run quick` | 预览 12 次执行的 MiniShop `quick` 计划；加 `-- --live` 运行 |
| `npm run minimal` | 预览含 Canary 预筛的完整 `6/3/3` 计划；加 `-- --live` 运行 |
| `npm run autonomous` | 预览外部 CLI 动态 Prompt 合成计划；加 `-- --live`（配置 `DSH_DEMO_PROPOSER_CMD`）运行 |
| `npm run tbench:fetch` | 按需 sparse-checkout 固定版 Terminal-Bench `v4.1.0` 至 Host Vault（`0700`）并校验 SHA-256 |
| `npm run tbench:doctor` | 检查 Docker、Harbor CLI/`uvx`、Vault 完整性与 API Key 策略；加 `-- --verify-oracle [--task <ID>]` 执行零费用 Oracle/NOP 自检 |
| `npm run tbench:smoke` | 预览 Terminal-Bench Fresh-Episode `2/1/1` 计划；加 `-- --live` 与 API Key 或 `--base-url` 运行 |
| `npm run tbench:autonomous` | 预览 Terminal-Bench 外部 CLI 动态 Prompt 合成计划；加 `-- --live`（配置 `DSH_DEMO_PROPOSER_CMD`）运行 |
| `npm run report` | 展示 `Run ID`、分层判定（`search`/`validation`/`holdout`）、选择/跳过原因、模型来源、遥测完整度与相对报告路径 |
| `npm run export -- --out <DIR>` | 导出 `reports/`、`archive/`（排除 `wt/`）及便携相对链接元数据（支持 `--mode`、`--run-id`、`--force`） |
| `npm run reset` | 基于 `.dsh-demo-root` 标记安全清理已知 Demo 产物 |
| `npm test` | 运行完整 `node:test` 测试套件（Python 适配器测试请运行 `uv run --with harbor python -m unittest -v tests/test_dsh_rsi_agent.py`） |

常用可选参数：`--dataset <minishop|terminal-bench>`、`--preset <smoke>`、`--tasks-dir <DIR>`、`--harbor-bin <BIN>`、`--dsh-version <VER>`、`--skip-install`、`--base-url <URL>`、`--api-key-name <ENV>`、`--agent-timeout-sec <SEC>`、`--verify-oracle`、`--task <ID>`、`--run-id <ID>`、`--no-early-stop`、`--mode <MODE>`、`--out <DIR>`、`--force`。

## 许可证

[MIT](LICENSE)
