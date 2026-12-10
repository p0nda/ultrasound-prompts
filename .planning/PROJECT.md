# ultrasound-prompts

## What This Is

`ultrasound-prompts`（`gynecological-ultrasound-voice-pipeline`）是面向妇科超声语音直报场景的提示词与结构化中间协议工程化项目。项目通过两阶段流水线（`v2/clean_v2.md` 结构化提取 → `v2/schema_v2.json` 强约束中间表示 → `v2/generation_v2.md` 院内报告渲染），将超声医生口述经 ASR 转写的文本高保真转换为符合院内 13 份 DTT 模板规范的超声所见（`findings`）与超声提示（`conclusion`）。

## Core Value

在不脑补未口述测量值与不擅自推论临床诊断的前提下，将妇科超声口述高保真、零空槽地转换为符合院内 13 份 DTT 模板规范的结构化报告。

## Requirements

### Validated

- ✓ **结构化中间协议 (`v2/schema_v2.json`)** — 基于 `audio/dtt template/` 13 份院内模板提炼 JSON Schema Draft 2020-12（13 顶层域 + 3 `$defs`）— v2.0.0
- ✓ **两阶段提示词重构 (`v2/clean_v2.md`, `v2/generation_v2.md`)** — Clean 缩减 76%（三段式：规则/正例/负例），Generation 缩减 92%，移除 v1 中 6 类历史矛盾补丁 — v2.0.0
- ✓ **SemVer 2.0.0 版本清单 (`manifest.json`, `README.md`)** — 冻结 v1.0.0 原始资产，登记 v2.0.0 SHA-256 校验和与 Drive 映射 — v2.0.0
- ✓ **GitHub 私有仓库与 `AG-Backend` 归档基座** — 建库 `p0nda/ultrasound-prompts` 并建立 Google Drive `AG-Backend/projects/ultrasound-prompts/` 单向归档 — Phase 1

### Active

- [ ] **自动化 Schema 与 Manifest 校验工具** — 本地一键验证 `v2/schema_v2.json` 语法合法性与 `manifest.json` 校验和一致性
- [ ] **基于 `run-91d8a41d` 的端到端回归评测流水线** — 批量运行 v2 Clean + Generation，对比 v1 输出量化准确率、空槽率与结论忠实度
- [ ] **长尾 DTT 模板回归与 v2.x 边界迭代** — 覆盖双子宫、宫颈癌、输卵管积水、多普勒等 13 份模板并原地迭代 `v2/*`
- [ ] **自动化发布与 Drive 同步** — 一键更新 `manifest.json`、打 Git tag 并通过 `gdrive mutate update` 同步至 `audio/v2/`

### Out of Scope

- **上游 ASR 声学/语言模型训练** — 本项目仅在 Clean 阶段做有界语义同音容错，不修改 ASR 引擎。
- **修改 v1.0.0 历史原始文件** — Google Drive `audio/` 中的 `clean.md`、`generation.md`、`dtt template/` 与 `语音直跑汇总-run-91d8a41d.xlsx` 永久冻结只读，保障基线可追溯。
- **从超声所见自动推断临床诊断** — 严格遵守院内医疗安全约束，结论仅忠实输出医生口述内容。
- **非妇科超声（产科/腹部/心脏/浅表等）** — 暂不纳入当前 v2.x 里程碑。

## Context

- **代码与资产现状**：仓库共 5 个核心受控文件（`v2/schema_v2.json` 421 行、`v2/clean_v2.md` 424 行、`v2/generation_v2.md` 99 行、`manifest.json` 86 行、`README.md` 31 行），全部 SHA-256 已与 `manifest.json` 校验一致。
- **历史 `.gsd/` 文档保留**：仓库保留了此前接入生成的 `.gsd/` 文档，自本次起以官方 `@opengsd/gsd-core` 的 `.planning/` 作为唯一活跃规划与状态目录。
- **已知技术债**：
  1. 尚无可执行脚本批量验证 v2 在 `语音直跑汇总-run-91d8a41d.xlsx` 上的实际表现；
  2. `manifest.json` 的 `sha256` / `bytes` / `chars` 需手工维护，易出错；
  3. Google Drive `audio/dtt template/` 存在疑似重复文件 `常规不含卵泡_2026-09-20 (1).dtt` 与 `常规不含卵泡_2026-09-20.dtt`。

## Constraints

- **临床安全（零幻觉）**: 未口述字段必须填 `null` 或省略，严禁脑补数值与诊断；渲染阶段仅允许 7 个明确定义的科室默认域 — 医疗报告容错率为零。
- **数据隐私**: 真实病例评测表（`*.xlsx`）、音频与原始 `.dtt` 禁止提交到 Git，仅存于 Google Drive `audio/` 及 `AG-Backend/projects/ultrasound-prompts/artifacts/` — 避免敏感数据进入 Git 历史。
- **版本冻结规范**: 仅 MAJOR 破坏性升级新建版本目录（如 `v3/`），同主版本内原地修改 `v2/*` 并同步 `manifest.json` 与 Git tag — 保持 diff 清晰。

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| 采用 `v2/schema_v2.json` 替代开放文本 `processed_text` | 解耦提取与渲染，消除 6 类矛盾补丁并将 Prompt 体积缩减 76%–92% | ✓ Good |
| 遵循 SemVer 2.0.0 与 v1 原始文件永久冻结 | 防止碎片副本堆积，保证历史基线可对比 | ✓ Good |
| Git（代码 + `.planning/`）为单一真相源，Drive `AG-Backend` 为单向归档 | 跨端 `git pull` 零合并恢复上下文，大文件独立归档 | ✓ Good |
| 升级为官方 `@opengsd/gsd-core` `.planning/` 规范 | 对齐最新 72-skill 生态与标准 Phase Loop（discuss/plan/execute/verify/ship） | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition:**
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

---
*Last updated: 2026-12-09 after @opengsd/gsd-core onboarding*
