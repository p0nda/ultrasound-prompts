# Roadmap: ultrasound-prompts

## Milestones

- ✅ **v2.x Schema Exploration & Evaluation Harness** — Phases 1–2 (shipped 2026-12-14, frozen at `v2.2.0`)
- ✅ **v3.x Lightweight Block Protocol & De-Rigidification** — Phase 3 (shipped 2026-12-16, `v3.0.1` achieved `/goal`, refined to `v3.1.0`)
- 🚧 **v4.x Self-Contained Dropdown Template Generation** — Phases 4–5 (in progress, `v4.0.0` released, awaiting 356-case batch run)

## Phases

<details>
<summary>✅ v2.x & v3.x Completed Phases (Phases 1–3)</summary>

### Phase 1: GSD Onboarding, GitHub & AG-Backend Foundation
**Goal**: 建立官方 `.planning/`、私有 GitHub 仓库与 Drive `AG-Backend` 归档基座。
**Plans**: 1/1 Complete (`2026-12-09`)

### Phase 2: Automated Validation, 356-Case Evaluator & v2.x Archive
**Goal**: 构建 `scripts/validate_prompts.py` 与 `scripts/evaluate_batch.py`（纯事实口径、`宫颈长度缺失=P0`、ASR 缺失归因），完成 `v2.0.1`（`run-5d4549ae`）356 例评测与 `v2.2.0` 归档冻结。
**Plans**: 2/2 Complete (`2026-12-14`)

### Phase 3: v3 Lightweight Protocol, `/goal` Achievement & De-Rigidification
**Goal**: 建立 `v3/doc_spec_v3.md` 轻量解剖分块协议；通过 `v3.0.0` → `v3.0.1`（`run-fac52aad`）在无 Harness 下首次超越 `v1.0.0`；经 `v3.0.2`（`run-ea7c1b1d`）深挖 122B 刚性规则踩踏成因并完成 `v3.1.0` 去刚性原则化重构。
**Plans**: 4/4 Complete (`2026-12-16`)
- [x] 03-01: `v3.0.0` 轻量分块协议与 356 例评测 (`run-5fadfea2`)
- [x] 03-02: `v3.0.1` 高召回 + `thinkOut` 切分，达成 `/goal` (`run-fac52aad`)
- [x] 03-03: `v3.0.2` 单一常规模板 + 顺序流生理校验与副作用深挖 (`run-ea7c1b1d`)
- [x] 03-04: `v3.1.0` 去刚性原则化重构（强约束词清零、职责解耦）

</details>

### 🚧 v4.x Self-Contained Dropdown Template Generation (In Progress)

#### Phase 4: Embedded Dropdown Template (`v4.0.0`) & Full GSD Cloud Sync
**Goal**: 将《常规不含卵泡》25 域下拉模板文本化内嵌进 `v4/generation_v4.md`，解除对 `{templateInfo}` 与原始 `.dtt` 的外部依赖，并将全版本代码、标签、分析与评测表按 GSD 规范同步至 GitHub 与 Google Drive。
**Depends on**: Phase 3
**Requirements**: [V4-01, V4-02]
**Plans**: 2/2 Complete (`2026-12-16`)
- [x] 04-01: 解析 `常规不含卵泡_full.dtt` 25 域并发布 `v4/generation_v4.md/.txt` (`v4.0.0`) + 更新校验脚本
- [x] 04-02: 更新 `.planning/` 文档、推送 GitHub 全部提交与 tags、同步 Drive `audio/` 与 `AG-Backend`

#### Phase 5: `v3.1.0` + `v4.0.0` 356-Case Production Verification
**Goal**: 运行 `v3.1.0` (`clean_v3.txt`) + `v4.0.0` (`generation_v4.txt`) 356 例生产跑批，仅与 `v1.0.0` 基线做纯事实对比，验证消除 `v3.0.2` 4 类副作用并刷新全项最佳记录。
**Depends on**: Phase 4
**Requirements**: [V4-03]
**Plans**: 0/1 Pending
- [ ] 05-01: 归档 `v4.0.0` 356 例跑批结果、生成 `v4.0.0 vs v1.0.0` 差异 Excel 与分析报告

## Progress

| Phase | Milestone | Plans Complete | Status | Completed |
|-------|-----------|----------------|--------|-----------|
| 1. GSD Onboarding & Foundation | v2.x | 1/1 | Complete | 2026-12-09 |
| 2. Validation, Evaluator & v2.2.0 Freeze | v2.x | 2/2 | Complete | 2026-12-14 |
| 3. v3 Protocol, `/goal` & De-Rigidification | v3.x | 4/4 | Complete | 2026-12-16 |
| 4. v4 Embedded Dropdown Template & Cloud Sync | v4.x | 2/2 | Complete | 2026-12-16 |
| 5. v3.1.0 + v4.0.0 356-Case Verification | v4.x | 0/1 | Pending | - |
