# Requirements: ultrasound-prompts

**Defined:** 2026-12-09
**Core Value:** 在不脑补未口述测量值与不擅自推论临床诊断的前提下，将妇科超声口述高保真、零空槽地转换为符合院内 13 份 DTT 模板规范的结构化报告。

## v2.x Requirements

Requirements for the current `v2.x Prompt Engineering & Evaluation` milestone. Each maps to roadmap phases.

### Governance & Onboarding

- [x] **GOV-01**: 完成官方 `@opengsd/gsd-core` `.planning/` 初始化，保留存量资产并对齐 `manifest.json` 校验和
- [x] **GOV-02**: 建立私有 GitHub 仓库 `p0nda/ultrasound-prompts`，代码与 `.planning/` 共用 Git 单一真相源，排除敏感/大文件
- [x] **GOV-03**: 建立 Google Drive `AG-Backend/projects/ultrasound-prompts/{planning,artifacts,sessions}` 单向归档

### Validation & Tooling

- [ ] **VAL-01**: 提供本地脚本校验 `v2/schema_v2.json` 符合 JSON Schema Draft 2020-12 规范且所有正例 JSON 均通过 Schema 校验
- [ ] **VAL-02**: 提供本地脚本自动校验并更新 `manifest.json` 中的 `sha256`、`bytes`、`chars` 字段

### Evaluation & Regression

- [ ] **EVAL-01**: 构建基于 `语音直跑汇总-run-91d8a41d.xlsx` 的端到端评测脚本（Stage 1 Clean → Schema 校验 → Stage 2 Generation）
- [ ] **EVAL-02**: 输出 v2.0.0 vs v1.0.0 量化对比报告（Schema 合法率、关键数值/侧别/内膜回声准确率、空槽率、结论忠实度）并归档至 `AG-Backend/.../artifacts/`
- [ ] **EVAL-03**: 构建覆盖全部 13 份院内 DTT 模板（含双子宫、宫颈癌、输卵管积水、多普勒等长尾场景）的脱敏回归用例集

### Iteration & Release

- [ ] **ITER-01**: 基于评测坏例原地优化 `v2/clean_v2.md`、`v2/generation_v2.md` 与 `v2/schema_v2.json` 并验证零退化
- [ ] **REL-01**: 完成 `v2.0.x` / `v2.1.0` 发布：更新 `manifest.json` changelog、打 Git tag、并通过 `gdrive mutate update` 原地同步至 Google Drive `audio/v2/`

## Future Requirements (v3+)

Deferred to future milestones. Tracked but not in current roadmap.

### Scope Expansion

- **EXP-01**: 扩展至产科、腹部或其他超声专科模板
- **EXP-02**: 接入 CI/CD 自动在 PR 中执行 Schema 校验与脱敏回归测试

## Out of Scope

| Feature | Reason |
|---------|--------|
| 上游 ASR 模型训练/微调 | 本仓库专注文本提取与报告生成 Prompt，ASR 属上游独立系统 |
| 修改 Drive `audio/` 下 v1.0.0 原始文件 | 永久冻结作为不可变基线，严禁原地覆盖 |
| 自动从超声所见推论临床诊断 | 违反院内医疗合规要求，严禁脑补结论 |
| 将真实病例 `.xlsx` / `.dtt` 纳入 Git | 涉及敏感病例与非文本二进制资产，统一归档于 Google Drive |

## Traceability

| Requirement | Phase | Status |
|-------------|-------|--------|
| GOV-01 | Phase 1 | Complete |
| GOV-02 | Phase 1 | Complete |
| GOV-03 | Phase 1 | Complete |
| VAL-01 | Phase 2 | Pending |
| VAL-02 | Phase 2 | Pending |
| EVAL-01 | Phase 2 | Pending |
| EVAL-02 | Phase 2 | Pending |
| EVAL-03 | Phase 3 | Pending |
| ITER-01 | Phase 3 | Pending |
| REL-01 | Phase 4 | Pending |

**Coverage:**
- v2.x requirements: 10 total
- Mapped to phases: 10
- Unmapped: 0 ✓

---
*Requirements defined: 2026-12-09*
*Last updated: 2026-12-09 after @opengsd/gsd-core onboarding*
