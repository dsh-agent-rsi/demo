# DSH Agent RSI Demo

[English](README.md) · [AGENTS.md](AGENTS.md) · [更新日志](CHANGELOG.md)

[`dsh-agent-rsi`](https://github.com/dsh-agent-rsi) 组织的第五个核心仓库：面向新用户与外部 Agent 的**第一次 Agent Harness 自我改进（RSI）交互式实验 Demo**，基于本地确定性生成的 **MiniShop SQLite** 数据集。

通过 JSON v1 协议将四个核心工具完整串接起来：

- [`@dsh-agent-rsi/replay`](https://github.com/dsh-agent-rsi/replay)（`0.2.1`）：项目级 Git 检查点与受控 A/B 分叉重放
- [`@dsh-agent-rsi/eval`](https://github.com/dsh-agent-rsi/eval)（`0.3.0`）：隔离的只读 SQL 结果评分、`readonly-workspace` 写入门禁与统计聚合
- [`@dsh-agent-rsi/reader`](https://github.com/dsh-agent-rsi/reader)（`0.3.0`）：XSS 隔离的单文件 HTML 与 Markdown 报告
- [`@dsh-agent-rsi/orchestrator`](https://github.com/dsh-agent-rsi/orchestrator)（`0.3.2`）：变更信赖域、不可变 Harness 快照、L0 预检、L1 **Canary** 快速失败筛选、Search/Validation 门禁与 Fresh-Seed Holdout 独立验证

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

```bash
git clone https://github.com/dsh-agent-rsi/demo.git
cd demo
npm ci

# 1. 分层环境检查（不触发付费模型调用）
npm run doctor

# 2. 免费完整链路验证（无需 API Key 或 dsh）
npm run offline

# 3. 运行前预估任务执行次数与费用区间（0 调用）
npm run quick -- --dry-run --account
npm run minimal -- --dry-run --model deepseek-flash

# 4. 最低成本真实实验（最多 12 次任务执行）
npm run quick -- --account --max-total-model-calls 60

# 5. 带费用上限的完整真实实验
npm run minimal -- --account --max-cost-usd 0.50

# 6. 接入外部 CLI 优化器的自主实验
# DSH_DEMO_PROPOSER_CMD="claude -p" npm run autonomous -- --account --max-total-model-calls 300

# 7. 查看报告 / 安全重置
npm run report
npm run reset
```

## 客观判定（严禁把平局报告为改进）

报告将**准入状态**（`admitted` / `rejected` / `inconclusive` / `error`）与**实验结果判定**严格分离：

| 判定 | 含义 |
| --- | --- |
| `improved` | 成功率严格提高 |
| `cost_improved` | 成功率持平，且输出 Token 或步数严格下降（> 1%）且另一指标未上升 |
| `maintained` | 成功率持平，无显著成本下降（**绝不**报告为“已验证改进”） |
| `regressed` | 成功率下降或出现配对回归 |
| `inconclusive` | 评测错误、指标缺失或 Holdout 未验证 |

## 只读隔离与安全边界

- **只读权限模式**：真实 `dsh-replay record` 默认传 `--permission-mode read-only`（可通过 `--permission-mode` 覆盖）。
- **多层 SQL 保护**：`harness/tools/readonly-sql.mjs` 结合注释/字面量/引号标识符剥离校验、写关键字拦截、`readOnly: true` 与 `PRAGMA query_only = ON`。
- **工作区与数据库哈希完整性**：`evaluators/evaluation.yaml` 强制启用 `readonly-workspace`（`type: diff`、`max_files: 0`、`required: true`）；每次录制后、每次评分时（`db_tampered`）以及实验结束时均复验 MiniShop SQLite 的 canonical SHA-256。
- **外部优化器隔离**：`proposers/external.mjs` 在独立的临时 `cwd` 中执行外部 CLI，避免通过相对路径读取评分器与答案。
- **诚实边界说明**：
  - `dsh-replay record` 当前不支持 `--max-steps`，步数限制仅作用于 `compare` / `run` 分支。
  - 物理分目录与 `freezeEvalSpecs` 能降低误读与防篡改，但操作系统级强隔离仍需容器或虚拟机。
  - Git 不保证跨检出保留 `0o444` 只读位，因此依赖每次任务后的内容哈希复验。
  - 真实模型实验完全可能出现 `maintained`、`regressed` 或 `inconclusive`。

## 安全的 `reset` 标记保护

Demo 初始化运行目录时会写入 `.dsh-demo-root` 标记文件。执行 `npm run reset`（含自定义 `DSH_DEMO_HOME`）时：
1. 若缺少或损坏 `.dsh-demo-root` 标记，**直接拒绝执行**，绝不误删外部目录。
2. 仅清理白名单内的已知产物（`db`、`agent-workspace`、`runs`、`latest.json`、`mock-branches`、`mock-store`、`.dsh-demo-root`）。
3. 保留目录中与 Demo 无关的其他文件。

## 许可证

[MIT](LICENSE)
