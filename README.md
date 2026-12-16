# 妇科超声语音报告 Prompt 版本工程化管理

## 版本管理规范（SemVer 2.0.0）

本项目遵循语义化版本号 `MAJOR.MINOR.PATCH`：

- **MAJOR（主版本升级，如 `v1` → `v2`）**：破坏性变更（例如中间结果格式由开放文本 `processed_text` 切换为结构化 JSON `schema_v2.json`）。**新建版本目录与文件**（如 `v2/clean_v2.md`），旧版本文件永久冻结不修改。
- **MINOR / PATCH（同主版本内迭代，如 `v2.0.0` → `v2.0.1` 或 `v2.1.0`）**：规则微调、增补正负例、修复边界条件、向后兼容的 Schema 字段新增。**不新建文件，直接在当前版本文件（`v2/*`）原地修改**，同步更新 `manifest.json` 中的版本号、校验和与变更记录，并通过 **Git commit + tag** 留痕。

## 目录结构

```text
ultrasound-prompts/
├── manifest.json          # 版本清单（含 v1 原始文件只读引用与 v2 活跃版本元数据）
├── README.md              # 版本规范与重构审计说明
└── v2/
    ├── schema_v2.json     # 基于 audio/dtt template 13 份模板提炼的 JSON Schema (2.0.0)
    ├── clean_v2.md        # Clean 阶段 Prompt（结构：一、规则 / 二、正例 / 三、常见负例）
    └── generation_v2.md   # Generation 阶段 Prompt（基于结构化 JSON 大幅瘦身）
```

> 原始文件（`clean.md`、`generation.md`、`语音直跑汇总-run-91d8a41d.xlsx`、`dtt template/`）在 Google Drive 中保持原样、不做任何修改，在 `manifest.json` 中登记为 `v1.0.0`（legacy / immutable）。

## v2.0.0 重构审计：移除的矛盾与副作用补丁

1. **移除“内膜后回声词归子宫”副作用补丁（原 `clean.md` 二.4a）**：原补丁规定“内膜与回声之间隔着数值时归子宫回声”，导致真实病例（如 run-91d8a41d Case 14 `内膜13。回声欠均。`）丢失内膜回声。v2 改为紧跟内膜的回声词默认归内膜，仅明确指代子宫整体时归子宫。
2. **移除“宫腔病灶自动补结论”与“结论只搬医生说的”直接矛盾（原 `clean.md` 四.12 vs 三.5a / `generation.md` 【42a】）**：统一收口为严格不从所见推论诊断。
3. **移除“卵泡十余个 → 直径10mm + 余数个小”自相矛盾补丁（原 `clean.md` 三.11a vs 三.11b-1）**：明确区分直径区间、单值与个数，逐字保留个数描述。
4. **移除过度拟合的 ASR 硬编码补丁（原 `clean.md` 一.6b `宫颈2期→27mm`）**：避免将宫颈癌分期（如 FIGO 2期）误判为 27mm；无法确认数字时填 `null` 而不填 `0`。
5. **移除“改幺”重复六遍的冗长补丁及含错示例（原 `clean.md` 一.1b / 示例三）**：简化为清晰的中文连读切分规则，修正原示例三中 `17→18` 和擅自添加 `经阴道` 的自相矛盾。
6. **移除全部开放文本交接 Hack 与 40+ 段附件解析补丁**：改用 `schema_v2.json` 后，彻底删除 `宫颈长度：Xmm。宫颈长度数值：Xmm。` 双锚点、`结论规范值：`、行首剪“提示”、全篇 `mm` 空槽正则扫描，以及 `generation.md` 中庞大的附件三档/甲乙分支/AB堆解析规则。

## 推理评测与 Harness 平台

基于零外部依赖的 Node.js 22 ESM 构建，在生成或迭代 Prompt 与 Harness 后可直接调用推理网关/院内 Copilot/门禁代理并输出结构化评测报告。

### 平台目录扩展

```text
ultrasound-prompts/
├── src/
│   ├── validation/        # JSON Schema (Draft 2020-12)、manifest 校验与临床断言审计
│   ├── harness/           # 可插拔 Harness 流水线与内置实现（passthrough / v2-structured / v2-strict-retry）
│   ├── eval/              # Prompt 加载、Excel/JSON 数据集加载与报告导出（Markdown/Excel/JSON）
│   ├── lab/               # 测试工作台、对比分析与 /api/platform/* 路由
│   └── server.js          # Web 工作台服务端（零依赖 HTTP Server）
├── public/                # Web UI（Prompt / Harness 评测界面）
├── scripts/cli.mjs        # 统一命令行工具入口
├── data/models.example.json # 脱敏模型配置模板（使用 ${ENV_VAR} 占位符）
└── eval-runs/             # 本地评测结果输出目录（gitignored）
```

### 命令行快速开始（CLI）

```bash
# 1. 静态校验（manifest 校验和、Schema Draft 2020-12 及示例校验）与单元测试
npm run validate
npm test

# 2. 查看可用模型与内置 Harness
node scripts/cli.mjs list-models
node scripts/cli.mjs list-harnesses

# 3. 连通性探测与导入院内 .dtt 模板
node scripts/cli.mjs probe --model <id|name>
node scripts/cli.mjs import-dtt <dir-or-file>

# 4. 运行端到端评测流水线（Clean -> Schema -> Generate -> 临床断言）
node scripts/cli.mjs run \
  --version 2.0.0 \
  --harness v2-structured \
  --model <id|name> \
  --max-tokens 16000 \
  --xlsx <cases.xlsx> \
  --template <template-name>

# 5. 评委模型归因分析与跨版本对比
node scripts/cli.mjs analyze <out-dir/result.json>
node scripts/cli.mjs compare <runA.json> <runB.json>
node scripts/cli.mjs compare <runA.json> --vs-baseline
```

> [!TIP]
> 对启用内部推理的模型（如 `qwen3.7-plus`、`glm-5.3-flash`、`deepseek-v4-1-flash`），建议传 `--max-tokens 16000`（或在本地 `data/models.json` 中将 `maxTokens` 设为 `>= 16000`），避免思考内容耗尽输出配额导致正文为空。
>
> **Windows 本机使用说明**：安装 Node.js 22+ 即可直接运行全套 CLI、Web 工作台及 `npm test`；仓库已通过 `.gitattributes` 锁定文本文件为 LF，避免 `npm run validate` 因 CRLF 行尾报错；`node scripts/copilotProbe.mjs --scan` 已同时兼容 Windows（`tasklist`/`netstat`）与 macOS/Linux（`lsof`）。

### Web 工作台

```bash
npm start
```

默认监听 `http://localhost:3456`，提供可视化 Prompt 调试、Harness 评测页签与 `/api/platform/*` 接口。

### 自定义 Harness 插件规范

可通过 `--harness ./path/to/custom-harness.mjs` 传入自定义 ESM 模块，默认导出包含以下生命周期钩子的对象：

```javascript
export default {
  id: 'my-custom-harness',
  name: '自定义 Harness',
  description: '可选描述',
  capabilities: ['schema_validate'],
  async beforeClean(ctx) {},      // 可返回 { voiceText, cleanPromptTemplate }
  async afterClean(ctx) {},       // 可校验或调用 ctx.callClean(retryPrompt) 重试
  async selectTemplate(ctx) {},   // 可按结构化结果动态返回模板对象
  async beforeGenerate(ctx) {},   // 可返回 { genPromptTemplate }
  async afterGenerate(ctx) {}     // 可后处理并覆盖 { findings, conclusion, stage2Parsed }
};
```

### 密钥与患者数据安全规范

- `data/models.json`、`data/hospital-templates.json`、`eval-runs/`、`*.xlsx`、`*.dtt` 均已在 `.gitignore` 中忽略，禁止纳入版本控制或上传公共仓库。
- 仓库仅提交使用 `${ENV_VAR}` 占位符的 `data/models.example.json`；严禁在代码、日志或测试输出中打印 API Key、Token 或原始患者数据。
