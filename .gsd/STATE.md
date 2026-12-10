---
updated: 2026-12-09T22:01:00-08:00
---

# Project State

## Current Position

**Milestone:** v2.x Prompt Engineering & Evaluation
**Phase:** 1 - GSD Onboarding, GitHub & AG-Backend Infrastructure
**Status:** planning (awaiting `SPEC.md` confirmation)
**Plan:** Plan 1.3 - Confirm `SPEC.md` and mark `Status: FINALIZED`

## Last Action

完成了存量项目 `ultrasound-prompts`（`gynecological-ultrasound-voice-pipeline`）的规范化接入：
- 从 Google Drive `audio/` 拉取 v2.0.0 活跃资产并验证了 SHA-256 与 `manifest.json` 完全一致；
- 按 GSD 规范生成 `.gsd/` 全部 7 份核心文档（`SPEC.md` 暂标 `DRAFT`）；
- 初始化本地 Git 仓库、配置 `.gitignore`、创建私有 GitHub 仓库 `p0nda/ultrasound-prompts` 并推送；
- 在 Google Drive `AG-Backend/projects/ultrasound-prompts/` 下建立 `gsd/`、`artifacts/`、`sessions/` 目录并完成 `.gsd/` 快照与评测大文件归档。

## Next Steps

1. 由用户确认 `.gsd/SPEC.md` 中的关键待定项（评测目标模型/API、核心准确率验收阈值、是否纳入长尾 DTT 模板回归、以及 Drive 同步策略）。
2. 将 `.gsd/SPEC.md` 更新为 `Status: FINALIZED` 并提交（解除 Planning Lock）。
3. 进入 Phase 2：执行 `/plan` 规划自动化 Schema 校验与 `run-91d8a41d` 评测脚本。

## Active Decisions

| Decision | Choice | Made | Affects |
|----------|--------|------|---------|
| 仓库与项目命名 | 统一使用 `ultrasound-prompts`（与 `manifest.json` `git_repo_path` 和 `README.md` 对齐） | 2026-12-09 | GitHub Repo, `AG-Backend` |
| v1 原始文件处理 | 永久保留在 Google Drive `audio/` 只读，不纳入 Git 仓库 | 2026-12-09 | `.gitignore`, `manifest.json` |
| 中间协议形态 | `v2/schema_v2.json`（JSON Schema Draft 2020-12）替代开放文本 `processed_text` | 2026-12-09 | Phase 2, Phase 3 |

## Blockers

- [ ] **`SPEC.md` 尚未定稿（Planning Lock）**：需用户确认关键规格问题后标记 `Status: FINALIZED`，方可进入 Phase 2 编写代码。

## Concerns

- Google Drive `audio/dtt template/` 中存在疑似重复文件 `常规不含卵泡_2026-09-20 (1).dtt` 与 `常规不含卵泡_2026-09-20.dtt`，后续做模板覆盖度校验时需注意去重。
- 评测数据 `语音直跑汇总-run-91d8a41d.xlsx` 可能包含敏感病例文本，切勿提交到 Git 仓库（已在 `.gitignore` 中排除 `*.xlsx`）。

## Session Context

- **Local Workspace:** `/home/antigravity/ultrasound-prompts`
- **GitHub Repo (Private):** `https://github.com/p0nda/ultrasound-prompts`
- **Google Drive Source (`audio/`):** `https://drive.google.com/drive/folders/1luAgHAWtzXXD3HnFsx3x6pwZ41U5eWp3`
- **Google Drive `AG-Backend`:** `https://drive.google.com/drive/folders/1eFK_jn6Yqrfhd3I_L3-kjy_P7_tPeJa4`
  - `gsd/`: `1IZK5I8vNWbDbNFiNrGLkCBFkLPO_iT8p`
  - `artifacts/`: `1QCLfveaEklbf8ZMKtcAoB3ht1Zx-hNjC`
  - `sessions/`: `1jvRxpiCJ8i57AXGG5Oqqw5o3jX8zBohT`
