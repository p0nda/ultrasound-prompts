# DECISIONS.md — Architecture Decision Records

> **Purpose**: Log significant technical decisions and their rationale.

## Decisions

## [DECISION-001] 采用结构化 JSON Schema (`schema_v2.json`) 替代开放文本交接

**Date**: 2026-12-09
**Status**: Accepted

### Context
v1.0.0 流水线在 Clean 与 Generation 之间使用开放文本 `{"processed_text": "..."}` 交接，导致 `clean.md`（90.6 KB）与 `generation.md`（91.9 KB）堆积了大量文本锚点、空槽正则扫描、附件三档/甲乙分支解析补丁，且出现多处前后矛盾与副作用（如内膜回声错归子宫、宫腔病灶擅自补结论、卵泡个数改写为直径等）。

### Decision
设计严格对齐 `audio/dtt template/` 13 份院内模板的 `v2/schema_v2.json`（JSON Schema Draft 2020-12）作为两阶段唯一契约，重构 `v2/clean_v2.md` 与 `v2/generation_v2.md`。

### Rationale
- 解耦“ASR 口述结构化提取”与“院内报告文本渲染”；
- 提示词体积大幅缩减（Clean -76%，Generation -92%），降低推理成本与注意力稀释；
- 为下游 Schema 自动校验与字段级回归评测奠定基础。

### Consequences
- 属于 MAJOR 破坏性变更（`1.0.0` → `2.0.0`），调用方需升级中间协议解析逻辑；
- 新增模板字段时需同步维护 `schema_v2.json` 与两阶段提示词。

### Alternatives Considered
- 在 v1 开放文本提示词上继续打补丁（已证实会导致补丁冲突与上下文膨胀，否决）。

---

## [DECISION-002] SemVer 2.0.0 与 v1 原始文件永久冻结策略

**Date**: 2026-12-09
**Status**: Accepted

### Context
需要保证医疗超声提示词迭代可回溯、可对比，同时避免目录中出现大量 `clean_v2_final_fix2.md` 式碎片文件。

### Decision
- 原始 `v1.0.0` 文件（`clean.md`, `generation.md`, `dtt template/`, `语音直跑汇总-run-91d8a41d.xlsx`）在 Google Drive 中永久冻结只读，仅在 `manifest.json` 登记引用，不纳入 Git 仓库；
- 仅在 MAJOR 破坏性变更时新建版本目录（如 `v3/`）；同主版本内 MINOR/PATCH 原地修改 `v2/*`，更新 `manifest.json` 校验和并通过 Git commit + tag 留痕。

### Rationale
清晰的 Git diff 历史、无冗余副本、且保证历史基线不可篡改。

### Consequences
- 每次修改 `v2/*` 均需更新 `manifest.json` 的 `sha256`、`bytes`、`chars` 并同步 Drive，后续应通过脚本自动化。

---

## [DECISION-003] GitHub 私有仓库 + Google Drive `AG-Backend` 双轨持久化

**Date**: 2026-12-09
**Status**: Accepted

### Context
项目同时包含轻量的文本资产（Prompt、Schema、`.gsd/` 文档）与不适合进 Git 的评测表格、院内 `.dtt` 模板及后续评测报告。

### Decision
- 将代码、Prompt、Schema 与 `.gsd/` 托管于个人私有 GitHub 仓库 `p0nda/ultrasound-prompts`；
- 将 `.gsd/` 快照、评测大文件/报告与会话归档同步至 Google Drive `AG-Backend/projects/ultrasound-prompts/{gsd,artifacts,sessions}`。

### Rationale
既满足 Git 精细版本控制与跨环境协作，又避免大文件与潜在敏感病例表格污染 Git 历史，同时实现云端与本地跨设备上下文无缝衔接。

### Consequences
- 需在里程碑节点或 `/pause` 时同步更新 `.gsd/` 快照到 `AG-Backend`。

---

*Last updated: 2026-12-09*
