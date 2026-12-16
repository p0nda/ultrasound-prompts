# 妇科超声语音报告 Prompt 版本工程化管理

## 版本与资产管理规范（SemVer 2.0.0）

本项目遵循语义化版本号 `MAJOR.MINOR.PATCH`，并对 **Prompt / 协议规范、跑批结果（Results）、问题分析（Analyses）** 实施统一的版本归档与命名规范：

- **Prompt / 协议迭代规则**：
  - **MAJOR（主版本升级，如 `v2` → `v3`）**：中间协议变更（例如由重型 JSON `schema_v2.json` 切换为轻量解剖分块文档 `doc_spec_v3.md`）。**新建版本目录 `v3/`**，旧版本 `v2/` 永久冻结不修改。
  - **MINOR / PATCH（同主版本内迭代，如 `v3.0.0` → `v3.0.1`）**：规则强化、正负例增补。**不新建 Prompt 文件，直接在当前主版本目录内原地编辑**，同步更新 `.txt` 镜像与 `manifest.json`，并通过 **Git commit + tag** 留存不可变历史快照。
- **结果文件命名规范（`results/v<版本>/`）**：
  - 统一格式：`run-<run_id>_v<version>_<purpose>_<N>cases.<ext>`
  - 示例：`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx`
- **分析报告命名规范（`analyses/v<版本>/`）**：
  - 统一格式：`run-<run_id>_v<version>_<topic>_<N>cases.md` 或专题命名
- **评测口径**：[`scripts/evaluate_batch.py`](scripts/evaluate_batch.py) 仅评估真实临床事实、数值完整性、病灶零丢失与规范表述，不计较不影响事实的标点/空格风格差异，并区分 `Prompt可控缺陷` 与 `ASR原文缺失`。

## 目录结构

```text
ultrasound-prompts/
├── manifest.json                                                # 全版本清单（Prompt / Results / Analyses 索引与 SHA-256）
├── README.md                                                    # 版本规范、命名约定与版本矩阵
├── scripts/
│   ├── evaluate_batch.py                                        # 356 例纯事实对比评测（含ASR缺失归因）与 Excel 生成脚本
│   └── validate_prompts.py                                      # v2/v3 接口契约、.txt 镜像、示例与兼容性校验脚本
├── v4/                                                          # 当前活跃 Stage 2（v4.0.0：内置医院《常规不含卵泡》25域下拉模板，不依赖 {templateInfo}）
│   └── generation_v4.md / generation_v4.txt                     # Stage 2 Generation Prompt（12.4 KB，文本化下拉模板填空 + 2 示范正例）
├── v3/                                                          # 当前活跃 Stage 1（v3.1.0：去刚性原则化重构 + 聚焦数字切分 thinkOut）
│   ├── doc_spec_v3.md / doc_spec_v3.txt                         # 轻量解剖分块中间文档规范（含 thinkOut + processed_text）
│   ├── clean_v3.md / clean_v3.txt                               # Stage 1 Clean Prompt（19.8 KB，去刚性软顺序先验 + 聚焦数字切分 thinkOut）
│   └── generation_v3.md / generation_v3.txt                     # 历史 Stage 2（v3.1.0，依赖 {templateInfo}）
├── v2/                                                          # 已归档主版本（v2.2.0 冻结快照）
│   ├── schema_v2.json / schema_v2.txt
│   ├── clean_v2.md / clean_v2.txt
│   └── generation_v2.md / generation_v2.txt
├── results/                                                     # 按版本归档的跑批与评测结果
│   ├── v1.0.0/run-91d8a41d_v1.0.0_baseline_14cases.xlsx
│   ├── v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx
│   ├── v2.0.0/run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx
│   ├── v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx
│   ├── v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx
│   ├── v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx
│   ├── v3.0.0/
│   │   ├── run-5fadfea2_v3.0.0_prod-batch_356cases.xlsx
│   │   ├── run-5fadfea2-vs-f4677e31_v3.0.0_vs_v1.0.0_effect_diff_356cases.xlsx
│   │   └── run-5fadfea2-vs-5d4549ae_v3.0.0_vs_v2.0.1_effect_diff_356cases.xlsx
│   ├── v3.0.1/
│   │   ├── run-fac52aad_v3.0.1_prod-batch_356cases.xlsx
│   │   └── run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_effect_diff_356cases.xlsx
│   └── v3.0.2/
│       ├── run-ea7c1b1d_v3.0.2_prod-batch_356cases.xlsx
│       └── run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_effect_diff_356cases.xlsx
└── analyses/                                                    # 按版本归档的诊断、架构分析与对比报告
    ├── v2.0.1/
    │   ├── run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md
    │   └── run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md
    ├── v3.0.0/
    │   ├── dtt_and_356gt_template_strategy_analysis.md
    │   └── run-5fadfea2_v3.0.0_vs_v1.0.0_and_v2.0.1_analysis_356cases.md
    ├── v3.0.1/
    │   └── run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_analysis_356cases.md
    └── v3.0.2/
        └── run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_analysis_356cases.md
```

## 版本资产矩阵

| 版本 | 状态 | Git Tag | Prompt 位置 | 关联结果文件 | 关联分析报告 |
|---|---|---|---|---|---|
| `v1.0.0` | legacy_frozen | — | Drive `audio/primary/`（只读） | [`run-91d8a41d_v1.0.0_baseline_14cases.xlsx`](results/v1.0.0/run-91d8a41d_v1.0.0_baseline_14cases.xlsx)<br>[`run-f4677e31_v1.0.0_prod-batch_356cases.xlsx`](results/v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx) | — |
| `v2.0.0` | superseded | `v2.0.0` | `git checkout v2.0.0 -- v2/` | [`run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx`](results/v2.0.0/run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx) | 内嵌于评测表 Sheet 2 |
| `v2.0.1` | superseded | `v2.0.1` | `git checkout v2.0.1 -- v2/` | [`run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx`](results/v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx)<br>[`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx`](results/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx) | [`run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md`](analyses/v2.0.1/run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md)<br>[`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md`](analyses/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md) |
| `v2.1.0` | eval_archived | — | Drive `AG-Backend` 仅评测表 | [`run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx`](results/v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx) | 内嵌于评测表 Sheet 2 |
| `v2.2.0` | archived | `v2.2.0` | `v2/`（已冻结） | — | — |
| `v3.0.0` | superseded | `v3.0.0` | `git checkout v3.0.0 -- v3/` | [`run-5fadfea2_v3.0.0_prod-batch_356cases.xlsx`](results/v3.0.0/run-5fadfea2_v3.0.0_prod-batch_356cases.xlsx)<br>[`run-5fadfea2-vs-f4677e31_v3.0.0_vs_v1.0.0_effect_diff_356cases.xlsx`](results/v3.0.0/run-5fadfea2-vs-f4677e31_v3.0.0_vs_v1.0.0_effect_diff_356cases.xlsx)<br>[`run-5fadfea2-vs-5d4549ae_v3.0.0_vs_v2.0.1_effect_diff_356cases.xlsx`](results/v3.0.0/run-5fadfea2-vs-5d4549ae_v3.0.0_vs_v2.0.1_effect_diff_356cases.xlsx) | [`dtt_and_356gt_template_strategy_analysis.md`](analyses/v3.0.0/dtt_and_356gt_template_strategy_analysis.md)<br>[`run-5fadfea2_v3.0.0_vs_v1.0.0_and_v2.0.1_analysis_356cases.md`](analyses/v3.0.0/run-5fadfea2_v3.0.0_vs_v1.0.0_and_v2.0.1_analysis_356cases.md) |
| `v3.0.1` | superseded | `v3.0.1` | `git checkout v3.0.1 -- v3/`（无 Harness 首次超越 `v1.0.0`） | [`run-fac52aad_v3.0.1_prod-batch_356cases.xlsx`](results/v3.0.1/run-fac52aad_v3.0.1_prod-batch_356cases.xlsx)<br>[`run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_effect_diff_356cases.xlsx`](results/v3.0.1/run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_effect_diff_356cases.xlsx) | [`run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_analysis_356cases.md`](analyses/v3.0.1/run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_analysis_356cases.md) |
| `v3.0.2` | superseded | `v3.0.2` | `git checkout v3.0.2 -- v3/` | [`run-ea7c1b1d_v3.0.2_prod-batch_356cases.xlsx`](results/v3.0.2/run-ea7c1b1d_v3.0.2_prod-batch_356cases.xlsx)<br>[`run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_effect_diff_356cases.xlsx`](results/v3.0.2/run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_effect_diff_356cases.xlsx) | [`run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_analysis_356cases.md`](analyses/v3.0.2/run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_analysis_356cases.md) |
| `v3.1.0` | active (S1) | `v3.1.0` | `v3/clean_v3.md`（当前活跃 Stage 1：去刚性原则化重构） | 待跑批 | — |
| `v4.0.0` | **active (S2)** | `v4.0.0` | `v4/generation_v4.md`（当前活跃 Stage 2：内置 25 域下拉模板填空） | 待跑批 | — |

## 常用校验与对比命令

```bash
# 1. 校验 v2/、v3/ 与 v4/ 全部 Prompt 契约、.txt 镜像与示例合法性
python3 scripts/validate_prompts.py

# 2. 对跑批结果与 v1.0.0 基线执行纯事实对比（含 ASR 原文缺失归因）并生成差异 Excel
python3 scripts/evaluate_batch.py \
  --baseline results/v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx \
  --candidate <跑批.xlsx> \
  --out-xlsx <输出对比.xlsx> \
  --baseline-label v1.0.0 --candidate-label v4.0.0
```

## 推理评测与 Harness 平台

基于零外部依赖的 Node.js 22 ESM 构建，在生成或迭代 Prompt 与 Harness 后可直接调用推理网关/院内 Copilot/门禁代理并输出结构化评测报告。

### 平台目录扩展

```text
ultrasound-prompts/
├── src/
│   ├── validation/        # JSON Schema (Draft 2020-12)、manifest 校验与临床断言审计
│   ├── harness/           # 可插拔 Harness 流水线与内置实现（passthrough / v2-structured / v2-strict-retry）
│   ├── eval/              # Prompt 加载、Excel/JSON 数据集加载与报告导出（Markdown/Excel/JSON）
│   ├── lab/               # 测试工作台、对比分析与 /api/platform/* 路由
│   └── server.js          # Web 工作台服务端（零依赖 HTTP Server）
├── public/                # Web UI（Prompt / Harness 评测界面）
├── scripts/cli.mjs        # 统一命令行工具入口
├── data/models.example.json # 脱敏模型配置模板（使用 ${ENV_VAR} 占位符）
└── eval-runs/             # 本地评测结果输出目录（gitignored）
```

### 命令行快速开始（CLI）

```bash
# 1. 静态校验（manifest 校验和、Schema Draft 2020-12 及示例校验）与单元测试
npm run validate
npm test

# 2. 查看可用模型与内置 Harness
node scripts/cli.mjs list-models
node scripts/cli.mjs list-harnesses

# 3. 连通性探测与导入院内 .dtt 模板
node scripts/cli.mjs probe --model <id|name>
node scripts/cli.mjs import-dtt <dir-or-file>

# 4. 运行端到端评测流水线（Clean -> Schema -> Generate -> 临床断言）
node scripts/cli.mjs run \
  --version 2.0.0 \
  --harness v2-structured \
  --model <id|name> \
  --max-tokens 16000 \
  --xlsx <cases.xlsx> \
  --template <template-name>

# 5. 评委模型归因分析与跨版本对比
node scripts/cli.mjs analyze <out-dir/result.json>
node scripts/cli.mjs compare <runA.json> <runB.json>
node scripts/cli.mjs compare <runA.json> --vs-baseline
```

> [!TIP]
> 对启用内部推理的模型（如 `qwen3.7-plus`、`glm-5.3-flash`、`deepseek-v4-1-flash`），建议传 `--max-tokens 16000`（或在本地 `data/models.json` 中将 `maxTokens` 设为 `>= 16000`），避免思考内容耗尽输出配额导致正文为空。
>
> **Windows 本机使用说明**：安装 Node.js 22+ 即可直接运行全套 CLI、Web 工作台及 `npm test`；仓库已通过 `.gitattributes` 锁定文本文件为 LF，避免 `npm run validate` 因 CRLF 行尾报错；`node scripts/copilotProbe.mjs --scan` 已同时兼容 Windows（`tasklist`/`netstat`）与 macOS/Linux（`lsof`）。

### Web 工作台

```bash
npm start
```

默认监听 `http://localhost:3456`，提供可视化 Prompt 调试、Harness 评测页签与 `/api/platform/*` 接口。

### 自定义 Harness 插件规范

可通过 `--harness ./path/to/custom-harness.mjs` 传入自定义 ESM 模块，默认导出包含以下生命周期钩子的对象：

```javascript
export default {
  id: 'my-custom-harness',
  name: '自定义 Harness',
  description: '可选描述',
  capabilities: ['schema_validate'],
  async beforeClean(ctx) {},      // 可返回 { voiceText, cleanPromptTemplate }
  async afterClean(ctx) {},       // 可校验或调用 ctx.callClean(retryPrompt) 重试
  async selectTemplate(ctx) {},   // 可按结构化结果动态返回模板对象
  async beforeGenerate(ctx) {},   // 可返回 { genPromptTemplate }
  async afterGenerate(ctx) {}     // 可后处理并覆盖 { findings, conclusion, stage2Parsed }
};
```

### 密钥与患者数据安全规范

- `data/models.json`、`data/hospital-templates.json`、`eval-runs/`、`*.dtt` 均已在 `.gitignore` 中忽略，禁止纳入版本控制或上传公共仓库。
- 仓库仅提交使用 `${ENV_VAR}` 占位符的 `data/models.example.json`；严禁在代码、日志或测试输出中打印 API Key、Token 或原始患者数据。
