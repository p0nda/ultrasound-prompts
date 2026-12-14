# 妇科超声语音报告 Prompt 版本工程化管理

## 版本与资产管理规范（SemVer 2.0.0）

本项目遵循语义化版本号 `MAJOR.MINOR.PATCH`，并对 **Prompt / Schema、跑批结果（Results）、问题分析（Analyses）** 实施统一的版本归档与命名规范：

- **Prompt / Schema 迭代规则**：
  - **MAJOR（主版本升级，如 `v1` → `v2`）**：破坏性变更（例如中间结果格式由开放文本 `processed_text` 切换为结构化 JSON `schema_v2.json`）。**新建版本目录与文件**（如 `v2/clean_v2.md`），旧版本文件永久冻结不修改。
  - **MINOR / PATCH（同主版本内迭代，如 `v2.0.0` → `v2.0.1`）**：规则微调、增补正负例、修复边界条件、向后兼容的 Schema 字段新增。**不新建 Prompt 文件，直接在 `v2/*` 原地修改**，同步更新 `.txt` 镜像与 `manifest.json`，并通过 **Git commit + tag**（如 `v2.0.0`、`v2.0.1`）留存不可变历史快照。
- **结果文件命名规范（`results/v<版本>/`）**：
  - 统一格式：`run-<run_id>_v<version>_<purpose>_<N>cases.<ext>`
  - 示例：`run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx`（明确标识批次 ID、产出所用的 Prompt 版本号、结果性质与样本量）。
- **分析报告命名规范（`analyses/v<版本>/`）**：
  - 统一格式：`run-<run_id>_v<version>_<topic>_<N>cases.md`
  - 示例：`run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md`。

## 目录结构

```text
ultrasound-prompts/
├── manifest.json                                                # 全版本清单（Prompt / Results / Analyses 索引与 SHA-256）
├── README.md                                                    # 版本规范、命名约定与版本矩阵
├── v2/                                                          # 当前活跃主版本 Prompt（当前工作树为 v2.0.1，含 .txt 镜像）
│   ├── schema_v2.json / schema_v2.txt                           # 基于 audio/dtt template 13 份模板提炼的 JSON Schema
│   ├── clean_v2.md / clean_v2.txt                               # Stage 1 Clean Prompt（一、规则 / 二、正例 / 三、常见负例）
│   └── generation_v2.md / generation_v2.txt                     # Stage 2 Generation Prompt
├── results/                                                     # 按版本归档的跑批与评测结果
│   ├── v1.0.0/run-91d8a41d_v1.0.0_baseline_14cases.xlsx
│   ├── v2.0.0/run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx
│   ├── v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx
│   └── v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx
└── analyses/                                                    # 按版本归档的独立诊断与对比分析报告
    └── v2.0.1/run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md
```

## 版本资产矩阵

| 版本 | 状态 | Git Tag | Prompt 位置 | 关联结果文件 | 关联分析报告 |
|---|---|---|---|---|---|
| `v1.0.0` | legacy_frozen | — | Drive `audio/primary/`（只读） | [`run-91d8a41d_v1.0.0_baseline_14cases.xlsx`](results/v1.0.0/run-91d8a41d_v1.0.0_baseline_14cases.xlsx)<br>[`run-f4677e31_v1.0.0_prod-batch_356cases.xlsx`](results/v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx) | — |
| `v2.0.0` | superseded | `v2.0.0` | `git checkout v2.0.0 -- v2/` | [`run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx`](results/v2.0.0/run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx) | 内嵌于评测表 Sheet 2 |
| `v2.0.1` | **active** | `v2.0.1` | `v2/`（当前工作树） | [`run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx`](results/v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx)<br>[`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx`](results/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx) | [`run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md`](analyses/v2.0.1/run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md)<br>[`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md`](analyses/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md) |
| `v2.1.0` | eval_archived | — | 待同步（仅评测表已归档） | [`run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx`](results/v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx) | 内嵌于评测表 Sheet 2 |

> 原始文件（`clean.md`、`generation.md`、`语音直跑汇总-run-91d8a41d.xlsx`、`dtt template/`）在 Google Drive 中保持原样、不做任何修改，在 `manifest.json` 中登记为 `v1.0.0`（legacy / immutable）。

## v2.0.0 重构审计：移除的矛盾与副作用补丁

1. **移除“内膜后回声词归子宫”副作用补丁（原 `clean.md` 二.4a）**：改为紧跟内膜的回声词默认归内膜，仅明确指代子宫整体时归子宫。
2. **移除“宫腔病灶自动补结论”与“结论只搬医生说的”直接矛盾（原 `clean.md` 四.12 vs 三.5a / `generation.md` 【42a】）**：统一收口为严格不从所见推论诊断。
3. **移除“卵泡十余个 → 直径10mm + 余数个小”自相矛盾补丁（原 `clean.md` 三.11a vs 三.11b-1）**：明确区分直径区间、单值与个数，逐字保留个数描述。
4. **移除过度拟合的 ASR 硬编码补丁（原 `clean.md` 一.6b `宫颈2期→27mm`）**：（注：在 `v2.0.1` 356 例生产直跑中发现 3 例 `宫颈2期` 100% 为 `27mm`，后续版本建议在“无宫颈癌分期上下文”条件下有条件恢复）。
5. **移除“改幺”重复六遍的冗长补丁及含错示例（原 `clean.md` 一.1b / 示例三）**：简化为中文连读切分规则（注：`v2.0.1` 356 例实跑暴露 `二X十Y` 复用前组末字切分问题，需在下一版强化“逐字消费”正负例）。
6. **移除全部开放文本交接 Hack 与 40+ 段附件解析补丁**：改用 `schema_v2.json` 结构化交接。
