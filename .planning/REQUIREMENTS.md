# Requirements: ultrasound-prompts

**Defined:** 2026-12-09 (Updated 2026-12-16 for v3.1.0 + v4.0.0)
**Core Value:** 在不脑补未口述测量值、不擅自推论临床诊断、不依赖外挂 Harness 的前提下，将妇科超声口述高保真、零空槽地转换为符合医院《常规不含卵泡》模板规范的正式报告。

## v2.x Requirements (Archived Milestone)

- [x] **GOV-01**: 完成官方 `@opengsd/gsd-core` `.planning/` 初始化，对齐 `manifest.json` 校验和
- [x] **GOV-02**: 建立私有 GitHub 仓库 `p0nda/ultrasound-prompts` 并纳入全版本 Git tag 管理
- [x] **GOV-03**: 建立 Google Drive `AG-Backend/projects/ultrasound-prompts/{planning,artifacts,sessions}` 单向归档
- [x] **VAL-01**: 提供自动化脚本 `scripts/validate_prompts.py` 校验 `v2/schema_v2.json`、`v3/` 与 `v4/` 契约、`.txt` 镜像及内嵌 JSON 示例
- [x] **EVAL-01**: 构建 356 例纯事实对比评测脚本 `scripts/evaluate_batch.py`（含 `宫颈长度缺失=P0` 与 `ASR 原文缺失` 归因）

## v3.x Requirements (Completed Milestone)

- [x] **V3-01**: 提炼轻量解剖分块中间文档协议 `v3/doc_spec_v3.md`（`thinkOut` + `processed_text`）
- [x] **V3-02**: 在无 Harness 条件下，356 例生产批量纯事实评测综合效果超越初版 `v1.0.0`（`v3.0.1` `run-fac52aad` 已达成：胜率 91 vs 80，P0 131 vs 140）
- [x] **V3-03**: 统一所有报告采用单一《常规不含卵泡》模板，完成 `v3.0.2` 跑批归因并识别 122B 模型刚性规则踩踏成因
- [x] **V3-04**: 完成 Stage 1 去刚性原则化重构（`v3.1.0`，保留全部实战经验与 8 正例，强硬禁令词清零，聚焦数字切分 `thinkOut`）

## v4.x Requirements (Active Milestone)

- [x] **V4-01**: 解析医院 `常规不含卵泡_full.dtt` 全部 25 个下拉/输入域并文本化内嵌至 `v4/generation_v4.md`（`[下拉: ...]` / `[填数]`），解除对外部 `{templateInfo}` 的依赖
- [x] **V4-02**: 同步更新 `.planning/` 文档、推送 GitHub 全部历史提交与 SemVer tags (`v2.0.0` ~ `v4.0.0`)，并将各版本文件与归档同步至 Google Drive `audio/` 与 `AG-Backend`
- [ ] **V4-03**: 使用 `v3/clean_v3.txt` (`v3.1.0`) + `v4/generation_v4.txt` (`v4.0.0`) 运行 356 例生产批量并与 `v1.0.0` 基线对比评测，验证消除 `v3.0.2` 全部 4 类副作用并刷新最佳指标

## Out of Scope

| Feature | Reason |
|---------|--------|
| 上游 ASR 模型训练/微调 | 本仓库专注文本提炼与报告生成 Prompt，ASR 属上游独立系统 |
| 修改 Drive `audio/primary/` 与 `dtt template/` 原始文件 | 永久冻结作为不可变基线，严禁原地覆盖 |
| 多场景模板动态切换（双子宫/窦卵泡等） | 用户明确当前生产报告统一使用《常规不含卵泡》单一模板 |
| 外挂代码 Harness 后处理 | `/goal` 明确要求无 Harness 纯 Prompt 超越初版 |
| 非事实标点/空格风格吹毛求疵 | 评测与迭代严格以临床事实为准 |

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| GOV-01 ~ GOV-03 | Phase 1 | Complete |
| VAL-01, EVAL-01 | Phase 2 | Complete |
| V3-01 ~ V3-04 | Phase 3 | Complete |
| V4-01, V4-02 | Phase 4 | Complete |
| V4-03 | Phase 5 | Pending |

**Coverage:** 12 total requirements — 11 Complete, 1 Pending (awaiting `v4.0.0` batch run).

---
*Last updated: 2026-12-16 after v4.0.0 release and GSD sync*
