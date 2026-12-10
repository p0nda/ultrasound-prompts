# SPEC.md — Project Specification

> **Status**: `DRAFT`
>
> ⚠️ **Planning Lock**: No implementation code may be written until this spec is marked `FINALIZED`.

## Vision
`ultrasound-prompts`（`gynecological-ultrasound-voice-pipeline`）是面向妇科超声语音直报场景的提示词与结构化协议工程化项目。项目通过 **两阶段流水线（Clean 结构化提取 → Generation 报告渲染）**，将超声医生口述经 ASR 转写的非结构化文本高保真转换为符合院内 13 份 DTT 模板规范的超声所见（`findings`）与超声提示（`conclusion`），消除 v1 开放文本交接导致的上下文膨胀、补丁冲突与幻觉风险，并建立基于 SemVer 2.0.0、GitHub 与 Google Drive `AG-Backend` 的可追溯迭代体系。

## Goals
1. **结构化中间协议与高质量双阶段 Prompt（v2.x）** — 维护严格对齐院内 13 份 DTT 模板的 `v2/schema_v2.json`、三段式提取提示词 `v2/clean_v2.md` 与轻量渲染提示词 `v2/generation_v2.md`，确保数值零幻觉、空槽零容忍、不从所见擅自推论诊断。
2. **可复现的自动化评测与回归验证体系** — 基于历史直跑评测集（`语音直跑汇总-run-91d8a41d.xlsx`）与 13 份 DTT 模板构建 Schema 校验、关键字段准确率与端到端报告回归评测流水线，量化评估 v2 相对 v1 的收益并防止补丁回归。
3. **规范化版本管理与多端同步** — 遵循 SemVer 2.0.0 与 `manifest.json` 校验和机制：v1 原始文件永久冻结只读；v2 内部迭代原地更新并通过 Git commit/tag + `gdrive mutate update` + `AG-Backend` 双向留痕。

## Non-Goals (Out of Scope)
- 不负责上游语音识别（ASR）声学/语言模型训练（仅在 Clean 阶段做有界语义同音容错）。
- 不修改或覆盖 Google Drive `audio/` 中标记为 `v1.0.0`（legacy / immutable）的原始文件（`clean.md`、`generation.md`、`dtt template/`、`语音直跑汇总-run-91d8a41d.xlsx`）。
- 不从超声所见自动推断或编造医生未口述的临床诊断结论。
- 暂不涵盖非妇科超声（如产科、腹部、心脏、浅表器官）模板，除非后续版本明确扩 scope。

## Constraints
- **临床零幻觉约束**：未口述字段必须填 `null` 或省略，严禁脑补默认值；渲染阶段仅允许使用明确定义的 7 个科室默认域。
- **院内模板对齐约束**：所有结构化字段与枚举必须严格对齐 `audio/dtt template/` 下的 13 份院内 DTT 模板。
- **数据隐私与 Git 规范约束**：真实病例评测数据（如 `.xlsx`、音频、患者信息）禁止提交至 Git 仓库，统一存放在 Google Drive（`audio/` 或 `AG-Backend/projects/ultrasound-prompts/artifacts/`）。
- **版本冻结约束**：MAJOR 升级才新建目录（如 `v3/`）；同主版本内 MINOR/PATCH 原地修改 `v2/*` 并同步 `manifest.json` 的 `sha256`、`bytes`、`chars` 与 `changelog`。

## Success Criteria
- [ ] `v2/schema_v2.json` 通过 JSON Schema Draft 2020-12 语法校验，且覆盖全部 13 份院内 DTT 模板核心字段。
- [ ] 在基线评测集（`语音直跑汇总-run-91d8a41d.xlsx`）上完成 v2 Clean + Generation 端到端回归评测，关键数值/侧别/内膜回声/结论忠实度指标达到预期目标（待确认具体阈值）。
- [ ] v2 迭代流程实现自动化校验（Schema 校验 + `manifest.json` SHA-256 校验 + Git tag + Drive 同步）。
- [ ] `.gsd/` 文档体系、GitHub 私有仓库与 Google Drive `AG-Backend` 保持同步可追溯。

## Technical Requirements

| Requirement | Priority | Notes |
|-------------|----------|-------|
| JSON Schema Draft 2020-12 强约束中间协议 (`v2/schema_v2.json`) | Must-have | 已交付 v2.0.0，13 个顶层域 + 3 个 `$defs` |
| 两阶段 Prompt (`v2/clean_v2.md` & `v2/generation_v2.md`) | Must-have | 已交付 v2.0.0，体积较 v1 分别缩减 76% / 92% |
| 端到端评测脚本与回归指标报告（对比 v1 vs v2） | Must-have | 下一阶段核心建设目标（需确认目标 LLM API 与评测口径） |
| `manifest.json` 校验和自动校验与 Drive 同步脚本 | Should-have | 避免手动维护 `sha256` / `bytes` / `chars` 出错 |
| 覆盖 13 份 DTT 模板的合成/脱敏单元测试用例集 | Should-have | 覆盖双子宫、宫颈癌、输卵管积水、多普勒等长尾模板 |

---

*Last updated: 2026-12-09*
