# Roadmap: ultrasound-prompts

## Overview

本项目已完成从开放文本（v1.0.0）到结构化 JSON Schema（v2.0.0）的提示词重构基线。当前 `v2.x` 里程碑分 4 个阶段推进：完成 `@opengsd/gsd-core` + GitHub + `AG-Backend` 规范化接入 → 构建自动化 Schema/Manifest 校验与 `run-91d8a41d` 端到端回归评测 → 针对评测坏例与 13 份长尾 DTT 模板迭代优化 `v2/*` → 完成 `v2.0.x`/`v2.1.0` 发布与 Google Drive 原地同步。

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3, 4): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

- [x] **Phase 1: GSD Onboarding, GitHub & AG-Backend Foundation** - 完成存量资产盘点、官方 `.planning/` 初始化、GitHub 私有仓库与 Drive 单向归档
- [ ] **Phase 2: Automated Validation & Evaluation Harness** - 搭建 Schema/Manifest 校验脚本与 `run-91d8a41d` 端到端回归评测流水线
- [ ] **Phase 3: v2.x Prompt & Schema Refinement** - 针对评测坏例与 13 份长尾 DTT 模板原地迭代优化 `v2/*` 并验证零退化
- [ ] **Phase 4: Release & Drive Sync** - 更新 `manifest.json`、打 Git tag 并将验证通过的 `v2/*` 同步回 Drive `audio/v2/`

## Phase Details

### Phase 1: GSD Onboarding, GitHub & AG-Backend Foundation
**Goal**: 将 Google Drive `audio/` 存量 v2.0.0 提示词工程纳入 `@opengsd/gsd-core`、GitHub 私有仓库与 `AG-Backend` 规范化管理。
**Depends on**: Nothing (baseline v2.0.0 already shipped)
**Requirements**: [GOV-01, GOV-02, GOV-03]
**Success Criteria** (what must be TRUE):
  1. `.planning/` 完整包含 `PROJECT.md`、`REQUIREMENTS.md`、`ROADMAP.md`、`STATE.md`、`config.json` 并纳入 Git 跟踪。
  2. 私有仓库 `p0nda/ultrasound-prompts` 包含全部 `v2/*` 核心资产且 SHA-256 与 `manifest.json` 一致，敏感/大文件被 `.gitignore` 排除。
  3. Google Drive `AG-Backend/projects/ultrasound-prompts/` 已建立 `planning/`、`artifacts/`、`sessions/` 并完成快照与评测大文件归档。
**Plans**: 1 plan

Plans:
- [x] 01-01: 扫描存量资产、初始化 `.planning/`、推送 GitHub 私有仓库并建立 `AG-Backend` 单向归档

### Phase 2: Automated Validation & Evaluation Harness
**Goal**: 建立可复现的本地校验脚本与基于 `语音直跑汇总-run-91d8a41d.xlsx` 的 v2 端到端回归评测流水线。
**Depends on**: Phase 1
**Requirements**: [VAL-01, VAL-02, EVAL-01, EVAL-02]
**Success Criteria** (what must be TRUE):
  1. 一条命令即可验证 `v2/schema_v2.json` 合法性、`v2/clean_v2.md` 内嵌正例 JSON 全部通过 Schema 校验，且 `manifest.json` 校验和零偏差。
  2. 评测脚本可读取 Drive 下载的 `语音直跑汇总-run-91d8a41d.xlsx`，批量执行 v2 Clean + Generation 并生成 v2 vs v1 对比报告。
  3. 评测报告归档至 `AG-Backend/projects/ultrasound-prompts/artifacts/`，不污染 Git 仓库。
**Plans**: TBD (run `/gsd-discuss-phase 2` → `/gsd-plan-phase 2`)

Plans:
- [ ] 02-01: Schema 静态校验 + 正例自测 + `manifest.json` 校验和脚本
- [ ] 02-02: `run-91d8a41d` 批量直跑评测与 v2 vs v1 指标对比报告

### Phase 3: v2.x Prompt & Schema Refinement
**Goal**: 针对 Phase 2 暴露的坏例与 13 份院内 DTT 长尾模板，原地打磨 `v2/*` 并确保无回归退化。
**Depends on**: Phase 2
**Requirements**: [EVAL-03, ITER-01]
**Success Criteria** (what must be TRUE):
  1. 13 份院内 DTT 模板（双子宫、宫颈癌、输卵管积水、多普勒等）均有对应脱敏回归用例并通过验证。
  2. 坏例修复后在 `run-91d8a41d` 上关键指标达到确认阈值且零空槽/零诊断幻觉。
**Plans**: TBD

Plans:
- [ ] 03-01: 补齐 13 份 DTT 模板脱敏回归用例集
- [ ] 03-02: 坏例归因分析与 `v2/*` 定向迭代及回归验证

### Phase 4: Release & Drive Sync
**Goal**: 完成 `v2.0.x`/`v2.1.0` 规范发布、Git tag 留痕与 Google Drive `audio/v2/` 原地同步。
**Depends on**: Phase 3
**Requirements**: [REL-01]
**Success Criteria** (what must be TRUE):
  1. `manifest.json` 版本号、SHA-256、字节/字符数与 changelog 与仓库文件完全一致。
  2. GitHub 已推送对应 SemVer tag，且 Google Drive `audio/v2/` 与 `AG-Backend/projects/ultrasound-prompts/planning/` 已同步更新。
**Plans**: TBD

Plans:
- [ ] 04-01: 发布检查、打 SemVer tag 与 `gdrive mutate update` 同步

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3 → 4

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. GSD Onboarding, GitHub & AG-Backend Foundation | 1/1 | Complete | 2026-12-09 |
| 2. Automated Validation & Evaluation Harness | 0/2 | Not started | - |
| 3. v2.x Prompt & Schema Refinement | 0/2 | Not started | - |
| 4. Release & Drive Sync | 0/1 | Not started | - |
