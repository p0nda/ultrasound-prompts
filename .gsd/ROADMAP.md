---
milestone: v2.x Prompt Engineering & Evaluation
version: 2.0.0
updated: 2026-12-09T22:01:00-08:00
---

# Roadmap

> **Current Phase:** 1 - GSD Onboarding, Repo Setup & SPEC Finalization
> **Status:** planning

## Must-Haves (from SPEC)

- [x] 基于 13 份院内 DTT 模板提炼 `v2/schema_v2.json` 并完成 `clean_v2.md` / `generation_v2.md` 重构（v2.0.0 基线）
- [ ] 完成 `.gsd/` 规范化接入、GitHub 私有仓库建库与 Google Drive `AG-Backend` 备份，并由用户确认 `SPEC.md` 标记为 `FINALIZED`
- [ ] 建立自动化 Schema 校验与基于 `语音直跑汇总-run-91d8a41d.xlsx` 的端到端回归评测流水线
- [ ] 基于评测结果迭代优化 `v2/*` 边界条件并完成 `v2.0.x` / `v2.1.0` 发布与 Drive 同步

---

## Phases

### Phase 0: v1 → v2 Structural Refactoring (Baseline)
**Status:** ✅ Complete
**Objective:** 将开放文本交接的 v1 提示词重构为基于 JSON Schema 的 v2.0.0 双阶段流水线，移除 6 类历史矛盾补丁。

**Deliverables:**
- [x] `v2/schema_v2.json` (19.3 KB, Draft 2020-12)
- [x] `v2/clean_v2.md` (21.4 KB, 缩减 76%)
- [x] `v2/generation_v2.md` (7.5 KB, 缩减 92%)
- [x] `manifest.json` & `README.md` (SemVer 2.0.0 规范与审计说明)

---

### Phase 1: GSD Onboarding, GitHub & AG-Backend Infrastructure
**Status:** 🔄 In Progress
**Objective:** 完成存量项目 GSD 规范化接入、GitHub 私有仓库初始化、Google Drive `AG-Backend` 备份以及 `SPEC.md` 确认定稿。

**Plans:**
- [x] Plan 1.1: 扫描存量资产（`/map`）并生成 `.gsd/` 核心文档
- [x] Plan 1.2: 初始化 Git 仓库、创建私有仓库 `p0nda/ultrasound-prompts` 并推送，同时建立 `AG-Backend` 备份
- [ ] Plan 1.3: 用户审阅并确认 `.gsd/SPEC.md` 关键问题，将状态更新为 `FINALIZED`

---

### Phase 2: Automated Validation & Evaluation Harness
**Status:** ⬜ Not Started
**Objective:** 构建本地可执行脚本，实现 JSON Schema 校验、`manifest.json` 校验和检查，以及基于 `语音直跑汇总-run-91d8a41d.xlsx` 的 v2 批量评测与 v1 对比报告。
**Depends on:** Phase 1 (`SPEC.md` FINALIZED)

**Plans:**
- [ ] Plan 2.1: 编写 Schema 静态校验与 `manifest.json` SHA-256 校验脚本
- [ ] Plan 2.2: 搭建 `run-91d8a41d` 评测流水线并产出 v2.0.0 基线评测报告（归档至 `AG-Backend/.../artifacts/`）

---

### Phase 3: v2.x Prompt & Schema Refinement
**Status:** ⬜ Not Started
**Objective:** 针对 Phase 2 评测暴露的坏例与长尾 DTT 模板（双子宫、宫颈癌、输卵管积水、多普勒等）原地迭代 `v2/*`。
**Depends on:** Phase 2

**Plans:**
- [ ] Plan 3.1: 坏例归因分析与 `clean_v2.md` / `generation_v2.md` 规则/正负例定向修补
- [ ] Plan 3.2: 回归验证零退化

---

### Phase 4: Release & Production Sync
**Status:** ⬜ Not Started
**Objective:** 更新 `manifest.json` 版本号/校验和/changelog，打 Git tag，并通过 `gdrive mutate update` 原地同步 Drive `audio/v2/` 与 `AG-Backend`。
**Depends on:** Phase 3

---

## Progress Summary

| Phase | Status | Plans | Complete |
|-------|--------|-------|----------|
| 0 (Baseline) | ✅ | 4/4 | 100% |
| 1 (Onboarding) | 🔄 | 2/3 | 67% |
| 2 (Eval Harness) | ⬜ | 0/2 | 0% |
| 3 (v2.x Refinement) | ⬜ | 0/2 | 0% |
| 4 (Release & Sync) | ⬜ | 0/1 | 0% |

---

## Timeline

| Phase | Started | Completed | Duration |
|-------|---------|-----------|----------|
| 0 | Legacy | 2026-12-09 | — |
| 1 | 2026-12-09 | — | In Progress |
| 2 | — | — | — |
| 3 | — | — | — |
| 4 | — | — | — |
