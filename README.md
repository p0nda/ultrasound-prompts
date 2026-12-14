# 妇科超声语音报告 Prompt 版本工程化管理

## 版本与资产管理规范（SemVer 2.0.0）

本项目遵循语义化版本号 `MAJOR.MINOR.PATCH`，并对 **Prompt / Schema、跑批结果（Results）、问题分析（Analyses）** 实施统一的版本归档与命名规范：

- **Prompt / Schema 迭代规则**：
  - **MAJOR（主版本升级，如 `v1` → `v2`）**：破坏性变更（例如中间协议由开放文本切换为结构化 JSON `schema_v2.json`）。**新建版本目录与文件**（如 `v2/clean_v2.md`），旧版本文件永久冻结不修改。
  - **MINOR / PATCH（同主版本内迭代，如 `v2.0.1` → `v2.2.0`）**：规则强化、向后兼容 Schema 扩展、正负例增补。**不新建 Prompt 文件，直接在 `v2/*` 原地编辑**，同步更新 `.txt` 镜像与 `manifest.json`，并通过 **Git commit + tag**（`v2.0.0`、`v2.0.1`、`v2.2.0`）留存不可变历史快照。
- **结果文件命名规范（`results/v<版本>/`）**：
  - 统一格式：`run-<run_id>_v<version>_<purpose>_<N>cases.<ext>`
  - 示例：`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx`
- **分析报告命名规范（`analyses/v<版本>/`）**：
  - 统一格式：`run-<run_id>_v<version>_<topic>_<N>cases.md`
- **评测口径**：[`scripts/evaluate_batch.py`](scripts/evaluate_batch.py) 仅评估真实临床事实、数值完整性、病灶零丢失与规范表述，不计较不影响事实的标点/空格风格差异。

## 目录结构

```text
ultrasound-prompts/
├── manifest.json                                                # 全版本清单（Prompt / Results / Analyses 索引与 SHA-256）
├── README.md                                                    # 版本规范、命名约定与版本矩阵
├── scripts/
│   ├── evaluate_batch.py                                        # 356 例纯事实对比评测与 Excel 生成脚本
│   └── validate_prompts.py                                      # Schema、接口契约、.txt 镜像与向后兼容校验脚本
├── v2/                                                          # 当前活跃主版本 Prompt（工作树为 v2.2.0，含 .txt 镜像）
│   ├── schema_v2.json / schema_v2.txt                           # 结构化 JSON Schema (v2.2.0)
│   ├── clean_v2.md / clean_v2.txt                               # Stage 1 Clean Prompt (v2.2.0)
│   └── generation_v2.md / generation_v2.txt                     # Stage 2 Generation Prompt (v2.2.0)
├── results/                                                     # 按版本归档的跑批与评测结果
│   ├── v1.0.0/run-91d8a41d_v1.0.0_baseline_14cases.xlsx
│   ├── v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx
│   ├── v2.0.0/run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx
│   ├── v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx
│   ├── v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx
│   └── v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx
└── analyses/                                                    # 按版本归档的独立诊断与对比分析报告
    └── v2.0.1/
        ├── run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md
        └── run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md
```

## 版本资产矩阵

| 版本 | 状态 | Git Tag | Prompt 位置 | 关联结果文件 | 关联分析报告 |
|---|---|---|---|---|---|
| `v1.0.0` | legacy_frozen | — | Drive `audio/primary/`（只读） | [`run-91d8a41d_v1.0.0_baseline_14cases.xlsx`](results/v1.0.0/run-91d8a41d_v1.0.0_baseline_14cases.xlsx)<br>[`run-f4677e31_v1.0.0_prod-batch_356cases.xlsx`](results/v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx) | — |
| `v2.0.0` | superseded | `v2.0.0` | `git checkout v2.0.0 -- v2/` | [`run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx`](results/v2.0.0/run-91d8a41d_v2.0.0_vs_v1.0.0_eval_14cases.xlsx) | 内嵌于评测表 Sheet 2 |
| `v2.0.1` | superseded | `v2.0.1` | `git checkout v2.0.1 -- v2/` | [`run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx`](results/v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx)<br>[`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx`](results/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx) | [`run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md`](analyses/v2.0.1/run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md)<br>[`run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md`](analyses/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md) |
| `v2.1.0` | eval_archived | — | Drive `AG-Backend` 仅评测表 | [`run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx`](results/v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx) | 内嵌于评测表 Sheet 2 |
| `v2.2.0` | **active** | `v2.2.0` | `v2/`（当前工作树） | 待用户在 356 例跑批验证 | 本版本纯 Prompt 修复 P0 测值缺失与模板误导问题 |

## 常用校验与对比命令

```bash
# 1. 校验 v2.2.0 Schema、Prompt 契约、.txt 镜像与历史兼容性
python3 scripts/validate_prompts.py

# 2. 对任意跑批结果与 v1.0.0 基线执行纯事实对比并生成差异 Excel
python3 scripts/evaluate_batch.py \
  --baseline results/v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx \
  --candidate <新版本跑批.xlsx> \
  --out-xlsx <输出对比.xlsx> \
  --baseline-label v1.0.0 --candidate-label v2.2.0
```
