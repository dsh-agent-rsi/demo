# DSH Agent RSI Demo

[English](README.md) · [AGENTS.md](AGENTS.md) · [更新日志](CHANGELOG.md)

[`dsh-agent-rsi`](https://github.com/dsh-agent-rsi) 组织的第五个核心仓库：面向新用户与外部 Agent 的**第一次 Agent Harness 自我改进（RSI）交互式实验 Demo**，基于本地确定性生成的 **MiniShop SQLite** 数据集。

与仅回放合成 JSON 的[官网离线 Demo](https://github.com/dsh-agent-rsi/dsh-agent-rsi.github.io/tree/main/examples/offline-rsi-demo) 不同，本仓库通过 JSON v1 协议将四个核心工具完整串接起来：

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay)（`0.2.1`）：项目级 Git 检查点与受控 A/B 分叉重放
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval)（`0.3.0`）：隔离的只读 SQL 结果评分与统计聚合
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader)（`0.3.0`）：XSS 隔离的单文件 HTML 与 Markdown 报告
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator)（`0.3.2`）：变更信赖域、不可变 Harness 快照、L0 预检、Search/Validation 门禁与 Fresh-Seed Holdout 独立验证

环境要求：**Node.js >= 22**（内置 `node:sqlite`，无 C++ 原生编译依赖）和 **Git**，支持 **Linux / macOS / Windows**。

## 三种运行模式

| 模式 | 模型调用 | 成本 | 目标 |
| --- | --- | --- | --- |
| `offline` | 模拟模型（对真实 SQLite 执行查询） | 免费 | 无 API Key 验证完整 `orchestrator → eval → reader` 工具链 |
| `minimal` | 真实 `dsh` 模型 + 内置优化策略 | 极低 | 完成第一次真实 Harness 改进实验 |
| `autonomous` | 真实 `dsh` 模型 + 外部 CLI 优化 Agent | 可控 | 完成第一次自主 RSI 实验 |

## 快速开始

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. 环境检查
npm run doctor

# 2. 免费完整链路验证（无需 API Key 或 dsh）
npm run offline

# 3. 查看最新生成的报告路径
npm run report

# 4. 第一次真实 Harness RSI 实验（需要安装 dsh 并配置模型/账号）
npm run minimal
# 使用已保存的 DSH 账号示例：
# node --disable-warning=ExperimentalWarning scripts/run.mjs minimal --account --repeats 1

# 5. 接入外部 CLI 优化器的自主实验
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous

# 6. 安全重置实验产物（.demo/）
npm run reset
```

## MiniShop SQLite 数据集

使用固定随机种子 `20260401`（`datasets/minishop/generate.mjs`）在本地确定性生成，无需下载外部数据库，不涉及真实隐私数据：

- **7 张业务表**：`customers`、`products`、`inventory`、`orders`、`order_items`、`payments`、`refunds`
- **12 道任务**：**Easy 3 / Medium 5 / Hard 4**
  - **Search（6）**：用于失败分析与候选优化
  - **Validation（3）**：循环内泛化检查（仅向优化器暴露脱敏聚合指标）
  - **Holdout（3）**：搜索结束后的 Fresh-Seed 独立验证（`dsh-orchestrator verify`），永不回流给优化器

Agent 仅通过 `harness/tools/readonly-sql.mjs` 访问数据库：结合注释/字面量剥离后的语句校验、写关键字拦截、SQLite `readOnly: true` 模式与 `PRAGMA query_only = ON` 多层只读保护。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run doctor` | 检查 Node.js >= 22、`node:sqlite`、Git、`@dsh-agent-rsi/*` CLI、可选 `dsh` 与外部优化器 |
| `npm run offline` | 免费完整验证（真实 SQLite + 真实 `eval`/`reader`/`orchestrator`） |
| `npm run minimal` | 最小真实实验（`dsh` + 内置确定性优化器） |
| `npm run autonomous` | 自主优化实验（`dsh` + 外部 CLI 优化器） |
| `npm run report` | 查看最近一次实验的摘要与报告路径 |
| `npm run reset` | 自动恢复只读文件权限并安全删除 `.demo/` |
| `npm test` | 运行 `node:test` 测试套件 |

## 客观说明与安全边界

- **真实模型不保证必然进化**：`offline` 模式用于确定性验证流程；在 `minimal` / `autonomous` 真实实验中，完全可能出现没有改进、所有候选被拒绝或跨次波动。本仓库保证的是实验流程与评分器可复现，而不是预设优化必然成功。
- **评分器物理与哈希隔离**：`evaluators/answers.json` 与 `evaluators/sql-result.mjs` 不会被复制到 `.demo/agent-workspace/`，并由 `dsh-orchestrator` 的 `freezeEvalSpecs` 与 `mutation.extraFrozenFiles` 全程校验哈希。
- **严格成本控制**：所有 campaign 均限制 `maxRounds`、`maxCandidates`、`maxReplayCalls`、`maxConsecutiveErrors` 和单任务 `maxSteps`；真实模式下仅当存在被准入的候选时才会录制 Holdout 会话。
- **小样本统计说明**：MiniShop 为控制耗时采用 6 / 3 / 3 切分，因此精确单侧 McNemar 设置为 `required: false`（`alpha = 0.05` 需要至少 5 个不一致任务）。BIRD、SpreadsheetBench、ALE 等正式研究基准请放在独立的 `experiments` 仓库中开展。

## 许可证

[MIT](LICENSE)
