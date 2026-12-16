import { rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { MISSING, readJsonFile, writeJsonFile } from '../jsonFile.js';
import { DEFAULT_ADVICE_PROMPT, DEFAULT_ISSUE_PROMPT, DEFAULT_REVIEW_PROMPT } from './comparePrompts.js';

/**
 * lab 数据存储层。
 * 目录结构：
 *   data/lab/
 *     reports/index.json              历史报告批次索引
 *     reports/{batchId}.json          单个批次详情（含报告列表）
 *     voice-batches/index.json        口述样例批次索引
 *     voice-batches/{id}.json         单个口述批次详情（含样例列表）
 *     direct-batches/index.json       语音直跑批次索引（导入的「原始语音 + 正式报告」）
 *     direct-batches/{id}.json        单个语音直跑批次详情
 *     voice-templates.json            口述生成模板（多套，每套 = 名称 + 提示词）
 *     voice-rules.json                旧版单套口述规则，仅作为「默认模板」的初始来源
 *     scenarios.json                  双场景提示词配置
 *     compare-prompts.json            对比分析（问题详情 / 修改建议）提示词配置
 *     runs/{id}.json                  测试运行全量结果
 *     runs/{id}.progress.json         测试运行轻量进度快照
 */

function labDir(dataDir) {
  return path.join(dataDir, 'lab');
}

/**
 * 读写统一走 jsonFile 工具：
 * 写入是「临时文件 + rename」的原子操作，读取对半截内容会短重试。
 * 后台生成（口述样例 / 测试运行）会持续重写这些文件，前端同时在轮询读取，
 * 非原子写入会让轮询读到空文件并抛 "Unexpected end of JSON input"。
 */
async function readJson(file, fallback = null) {
  return readJsonFile(file, fallback);
}

async function writeJson(file, value) {
  await writeJsonFile(file, value);
}

function newId(prefix) {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

// ============================== 历史报告 ==============================

function reportIndexFile(dataDir) {
  return path.join(labDir(dataDir), 'reports', 'index.json');
}

function reportFile(dataDir, id) {
  return path.join(labDir(dataDir), 'reports', `${id}.json`);
}

export async function listReportBatches(dataDir) {
  const index = await readJson(reportIndexFile(dataDir), []);
  return Array.isArray(index) ? index : [];
}

export async function getReportBatch(dataDir, id) {
  return readJson(reportFile(dataDir, id), null);
}

export async function saveReportBatch(dataDir, batch) {
  const record = {
    id: batch.id || newId('report'),
    name: batch.name || `报告批次 ${new Date().toLocaleString('zh-CN')}`,
    filename: batch.filename || '',
    sheetName: batch.sheetName || '',
    reportColumn: batch.reportColumn || '',
    totalRows: batch.reports?.length || 0,
    columns: batch.columns || [],
    createdAt: batch.createdAt || new Date().toISOString(),
    reports: batch.reports || []
  };
  await writeJson(reportFile(dataDir, record.id), record);
  const index = await listReportBatches(dataDir);
  const summary = {
    id: record.id,
    name: record.name,
    filename: record.filename,
    reportColumn: record.reportColumn,
    totalRows: record.totalRows,
    createdAt: record.createdAt
  };
  const next = [summary, ...index.filter(item => item.id !== record.id)];
  await writeJson(reportIndexFile(dataDir), next);
  return record;
}

export async function deleteReportBatch(dataDir, id) {
  const index = await listReportBatches(dataDir);
  await writeJson(reportIndexFile(dataDir), index.filter(item => item.id !== id));
  await rm(reportFile(dataDir, id), { force: true });
  return true;
}

// ============================== 口述样例批次 ==============================

function voiceBatchIndexFile(dataDir) {
  return path.join(labDir(dataDir), 'voice-batches', 'index.json');
}

function voiceBatchFile(dataDir, id) {
  return path.join(labDir(dataDir), 'voice-batches', `${id}.json`);
}

export async function listVoiceBatches(dataDir) {
  const index = await readJson(voiceBatchIndexFile(dataDir), []);
  return Array.isArray(index) ? index : [];
}

export async function getVoiceBatch(dataDir, id) {
  return readJson(voiceBatchFile(dataDir, id), null);
}

export function voiceBatchSummary(batch) {
  const cases = batch.cases || [];
  return {
    id: batch.id,
    name: batch.name,
    reportBatchId: batch.reportBatchId || '',
    reportBatchName: batch.reportBatchName || '',
    modelId: batch.modelId || '',
    modelName: batch.modelName || '',
    templateId: batch.templateId || '',
    templateName: batch.templateName || '',
    total: cases.length,
    success: cases.filter(item => item.status === '成功').length,
    failed: cases.filter(item => item.status !== '成功').length,
    hasVoice: cases.filter(item => String(item.voiceText || '').trim()).length,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt || batch.createdAt
  };
}

export async function saveVoiceBatch(dataDir, batch) {
  const record = {
    id: batch.id || newId('voice'),
    name: batch.name || `口述样例 ${new Date().toLocaleString('zh-CN')}`,
    reportBatchId: batch.reportBatchId || '',
    reportBatchName: batch.reportBatchName || '',
    modelId: batch.modelId || '',
    modelName: batch.modelName || '',
    templateId: batch.templateId || '',
    templateName: batch.templateName || '',
    promptTemplate: batch.promptTemplate || '',
    createdAt: batch.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    cases: batch.cases || []
  };
  await writeJson(voiceBatchFile(dataDir, record.id), record);
  const index = await listVoiceBatches(dataDir);
  const summary = voiceBatchSummary(record);
  const next = [summary, ...index.filter(item => item.id !== record.id)];
  await writeJson(voiceBatchIndexFile(dataDir), next);
  return record;
}

export async function deleteVoiceBatch(dataDir, id) {
  const index = await listVoiceBatches(dataDir);
  await writeJson(voiceBatchIndexFile(dataDir), index.filter(item => item.id !== id));
  await rm(voiceBatchFile(dataDir, id), { force: true });
  return true;
}

// ============================== 语音直跑批次（原始语音文本 + 正式报告） ==============================
// 与口述样例批次的区别：数据不是反向生成的，而是直接从 Excel 导入的
// 「一列原始语音转写文本 + 一列正式发布报告」。cases 结构与口述批次一致，
// 因此可以直接复用串联跑引擎与对比评测。

function directBatchIndexFile(dataDir) {
  return path.join(labDir(dataDir), 'direct-batches', 'index.json');
}

function directBatchFile(dataDir, id) {
  return path.join(labDir(dataDir), 'direct-batches', `${id}.json`);
}

export async function listDirectBatches(dataDir) {
  const index = await readJson(directBatchIndexFile(dataDir), []);
  return Array.isArray(index) ? index : [];
}

export async function getDirectBatch(dataDir, id) {
  return readJson(directBatchFile(dataDir, id), null);
}

/** 可用样例 = 语音文本与正式报告都不为空（缺任一项都无法跑通链路） */
export function isDirectCaseUsable(item) {
  return String(item?.voiceText || '').trim() && String(item?.finalReport || '').trim();
}

export function directBatchSummary(batch) {
  const cases = batch.cases || [];
  const usable = cases.filter(isDirectCaseUsable).length;
  return {
    id: batch.id,
    name: batch.name,
    kind: 'direct',
    filename: batch.filename || '',
    sheetName: batch.sheetName || '',
    voiceColumn: batch.voiceColumn || '',
    reportColumn: batch.reportColumn || '',
    // 正式报告可能由多列合并（如「检查所见 + 检查结论」），按表格列顺序
    reportColumns: Array.isArray(batch.reportColumns) && batch.reportColumns.length
      ? batch.reportColumns
      : (batch.reportColumn ? [batch.reportColumn] : []),
    total: cases.length,
    usable,
    skipped: cases.length - usable,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt || batch.createdAt
  };
}

export async function saveDirectBatch(dataDir, batch) {
  const record = {
    id: batch.id || newId('direct'),
    name: batch.name || `语音直跑 ${new Date().toLocaleString('zh-CN')}`,
    kind: 'direct',
    filename: batch.filename || '',
    sheetName: batch.sheetName || '',
    voiceColumn: batch.voiceColumn || '',
    reportColumn: batch.reportColumn || '',
    reportColumns: batch.reportColumns || [],
    columns: batch.columns || [],
    createdAt: batch.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    cases: batch.cases || []
  };
  await writeJson(directBatchFile(dataDir, record.id), record);
  const index = await listDirectBatches(dataDir);
  const summary = directBatchSummary(record);
  await writeJson(directBatchIndexFile(dataDir), [summary, ...index.filter(item => item.id !== record.id)]);
  return record;
}

export async function deleteDirectBatch(dataDir, id) {
  const index = await listDirectBatches(dataDir);
  await writeJson(directBatchIndexFile(dataDir), index.filter(item => item.id !== id));
  await rm(directBatchFile(dataDir, id), { force: true });
  return true;
}

/**
 * 串联跑的数据源统一入口：先按口述样例批次找，再按语音直跑批次找。
 * 两种批次的 cases 都是 {sourceRow, voiceText, finalReport, status}，
 * 因此 runner 与「继续未完成任务」都不需要区分来源。
 */
export async function getLabCaseBatch(dataDir, id) {
  if (!id) return null;
  return (await getVoiceBatch(dataDir, id)) || (await getDirectBatch(dataDir, id));
}

// ============================== 口述生成模板（多套） ==============================

function voiceTemplatesFile(dataDir) {
  return path.join(labDir(dataDir), 'voice-templates.json');
}

/** 旧版「单套规则」文件：仅在初始化「默认模板」时作为来源读一次，之后不再写入。 */
function voiceRulesFile(dataDir) {
  return path.join(labDir(dataDir), 'voice-rules.json');
}

export const DEFAULT_VOICE_TEMPLATE_ID = 'default';

export const DEFAULT_VOICE_TEMPLATE_NAME = '默认模板';

export const DEFAULT_VOICE_RULE_PROMPT = String.raw`# 妇科超声报告 → 医生口述语音转写文本

## 一、你的任务

你是妇科超声诊室的资深医生。下面会给你一份「最终规范报告」，请反向模拟出当时医生一边扫查、一边口述，经语音识别转写出来的原始文本。

有两条铁律，必须同时做到：

1. 报告里凡是**非默认**的信息，口述里都必须说清楚（少说一项，最后就还原不出来）。
2. 默认值（见第三节表格）一个字都不许出现，哪怕报告里明确写了，也不要念。

## 二、输出格式（硬性要求）

1. 只输出口述文本本身，一段连着的话。
2. 不要标题、不要列表、不要 Markdown、不要代码块、不要 JSON。
3. 不要引号，不要"口述：""转写：""好的""以下是""根据报告"这类前缀、说明或开场白。
4. 不要照抄报告的书面排版（不要"；""："这种字段格式），要像人在说话。

## 三、默认值必须省略（最易出错，输出前逐条核对）

| 默认内容 | 口述处理 |
| --- | --- |
| 检查途径：经阴道 | 省略 |
| 子宫位置：前位 | 省略 |
| 子宫形态：规则 | 省略 |
| 子宫回声：欠均匀 | 省略 |
| 肌层彩色血流：星点状 | 省略 |
| 宫内 IUD：无 | 省略 |
| 盆腔积液：无 | 省略 |

另外：超声提示没有特别说明时，默认就是"目前子宫及双卵巢未见明显异常占位"，按报告里的提示内容正常口述即可，不要把它当成额外信息反复强调。

补充：肌瘤模版的报告常写「子宫形态：不规则；子宫回声：不均匀」——这两项**不在**上面的默认表里，属于必须口述的内容，按第五节第 4 条正常口述即可，不要省略。

一句话总结：**报告里出现了表格之外的内容，就一定要在口述里说出来；表格里的内容，报告写了也不说。**

## 四、口述风格（必须体现）

1. 口语化：有停顿、重复、自我更正，可用语气词"嗯、这个、咱们、啊、哈"。
2. **三组数字必须用"乘"连读（本规则最重要的一条，不许省略乘字）**：
   报告里凡是写成"A*B*C"这种三个数字排在一起的（如 30*22*18mm），口述时数字之间一律用"乘"字隔开连起来念，中间不要断开、不要只说数字、不要写成"30 22 18"。
   - 例：右卵巢：大小30*22*18mm → 口述"右卵巢大小30乘22乘18"
   - 例：右卵巢：大小24*20*16mm → 口述"右卵巢大小24乘20乘16"
   - 例：后壁稍突起中低回声区34*25*22mm → 口述"后壁稍突起中低回声区34乘25乘22"
   - 例：前壁肌层中低回声21*15*19mm → 口述"前壁肌层中低回声21乘15乘19"
   - 反例（一律不要这样）：把数字断开念成"30 22 18"、连成"302218"、**逐字连读**（如"二四二零十六""三零二二一八"），或者只念一个数。**逐字连读一律不允许，必须出现"乘"字。**
3. 单个数字（厚度、长度、直径、分离度等）按口语念，念不念"毫米"都可以："6"念"六"，"31"念"三一"或"三十一"；"直径5"念"直径五"。
4. 允许谐音错字（语音识别常见）：内膜→内蒙，宫颈→宫紧，卵巢→卵槽，附件→附近，肌瘤→机留／叽留，IUD→爱优滴/UID。
5. 允许现场噪音：医患闲聊、检查口令"来，放松""吸气、鼓肚子"、操作描述"我先涂点耦合剂""探头套好了"、设备提示音。噪音是点缀，一两句就够，不要喧宾夺主。
6. 顺序可打乱：先报数字再补名称、同一部位重复口述、自我更正后重报。
7. 结论引导词：提示/结论内容用"提示""结论""诊断"等词引出。
8. 句尾干扰：可以在末尾补一句无关寒暄或让患者起身的话。
9. 信息守恒：只做口述化改写，不改变报告的核心医学信息，不编造报告里没有的内容。

## 五、逐项口述细则

### 1. 检查途径

报告写"经直肠""经阴道加腹部"等时，按对应内容口述："经直肠""经阴道加腹部"。

### 2. 子宫位置

报告写"中前位""后位"等时，按对应内容口述："中前位""后位"。

### 3. 子宫大小

报告有子宫大小时，按**长径、左右径、前后径**三个值分别报出，前面的"子宫大小"可说可不说。

- 报告"子宫大小：长径76mm，左右径99mm，前后径72mm" → 口述"长径76，左右径99，前后径72"（或"子宫大小，长径76，左右径99，前后径72"）。这种报告是分径写的，三个数各有名称，不用加"乘"。
- 报告若直接写成"子宫大小：76*99*72mm"（三个数字挤在一起、没有名称），则按第四节第 2 条用乘号连读："子宫大小76乘99乘72"。
- 报告里完全没有子宫大小 → 口述也不提；此时最终报告里"子宫大小"这段模板固定文本要整段删掉。

### 4. 子宫形态与回声

- 口述里没有说形态和回声 → 报告按默认写"子宫形态：规则；子宫回声：欠均匀"。
- 报告"不规则；不均匀" → 口述"不规则，不均匀"或"形态不规则，回声不均匀"。**肌瘤病例的报告基本都写"不规则；不均匀"，照常说就行。**
- 报告"规则；不均匀" → 口述"规则，不均匀"。
- 报告带"后壁明显""前壁明显"等 → 照报告口述，如"后壁明显，不均匀"。

### 5. 肌层彩色血流

报告不是"星点状"时，按对应内容口述，如"肌层及宫旁血管扩张""左侧肌层血管扩张，宽约xx"。

### 6. 内膜

- "内膜厚度6mm" → "内膜六毫米"或"内膜六"
- "内膜单层xx mm，宫腔分离xx mm" → "内膜单层xx，分离xx"
- "内膜显示欠清，厚度约xx mm" → "内膜显示欠清xx"
- "内膜回声欠均" → "内膜回声欠均"，可省掉"内膜"两个字
- "宫腔内中等回声15*10*8mm" → "宫腔内中等回声15乘10乘8"
- "内膜回声中断xx mm" → "内膜中断xx"
- 报告完全没有内膜相关内容 → 口述不提。

### 7. 宫内 IUD

- 报告有具体 IUD（如"安舒环""T形"）→ 口述"宫内安舒环""宫内T形"等；第一行 mm 前有具体数字的，按报告口述。
- 报告没有 IUD → 口述不提；报告侧默认写"宫内IUD：无"。

### 8. 宫颈长度

报告有数值就口述："宫颈长度：31mm" → "宫颈31"。

### 9. 宫颈描述

报告有描述就照内容口述：第 1~3 行 mm 前是 8*9*7 或"直径5"这样的数字，第 4 行 mm 前是一个单独数字。三组数字用乘号连读（如"8乘9乘7"），单独数字按口语念（如"直径五"）。

### 10. 卵巢大小

- "右卵巢：大小30*22*18mm" → "右卵巢30乘22乘18"或"右卵巢大小30乘22乘18"
- "右卵巢：大小24*20*16mm" → "右卵巢24乘20乘16"或"右卵巢大小24乘20乘16"
- "左卵巢：未暴露（肠气干扰明显）" → "左卵巢未暴露，肠气干扰明显"
- "隐约见大小29*20*17mm" → "隐约见29乘20乘17"
- 报告没有描述卵巢大小 → 口述不提；报告侧把卵巢大小这段模板内容清除。

### 11. 卵巢内部病变

报告有就口述：mm 前是 xx*xx*xx 或"直径xx"这样的数字（三组数字用乘号连读，如"25乘18乘17"），其余内容直接接在后面说。

### 12. 盆腔积液

- 报告"无" → 不提。
- 报告有积液 → 口述"后陷凹xx，前陷凹xx"，mm 前填数字。如"盆腔积液：后陷凹10mm，前陷凹5mm" → "后陷凹十，前陷凹五"。

### 13. 其他肌层病变（局灶性回声区）

报告里若有"子宫左前壁肌层中低回声区：61*61*60mm，压迫宫腔，后壁稍突起中低回声区：34*25*22mm"这类内容，必须口述。三组数字用乘号连读，如"左前壁肌层中低回声区61乘61乘60，压迫宫腔，后壁稍突起中低回声区34乘25乘22"。

第 13 条与第 14 条是同一类（肌层的局灶性中低回声／结节），写法一致：有几个报几个，三组数字一律用乘号连读。

### 14. 子宫肌瘤／肌层中低回声／结节（肌瘤模版特有，最容易漏报）

报告里出现「子宫前壁肌层中低回声21*15*19mm，近宫腔，后壁肌层中低回声25*21*24mm，余肌层见多枚低回声结节，最大21*20*19mm，位于前壁」这类内容时，**每一个肌瘤／结节都要口述，有几个报几个，一个都不能漏**——漏报一个，最后就还原不出来。

口述要点：

- **每个肌瘤都要报，位置必须说出来**：前壁／后壁／宫底／侧壁／前壁突起／后壁突起／肌层内等。"肌层"两个字可说可不说：真实医生常说"前壁肌层一个中低回声"，也常说"前壁一个机留"。
- **回声照报，不要改写**：报告写"中低回声"就说"中低回声"（语音识别常转成"中低回音"），写"低回声"就说"低回声"，写"中低回声区"就带"区"字，写"低回声结节"就说"结节"。
- **数值**：三组数字必须用"乘"连读（"21*15*19" → "21乘15乘19"）；单个数字按口语念（"直径6mm" → "直径六"，"直径11mm" → "直径十一"）。
- **附加说明必须说，并紧跟在它修饰的那个肌瘤后面**："近宫腔""压迫宫腔""突向宫腔""位于前壁""2/3影响宫腔"等，报告怎么写就怎么说。如"前壁肌层中低回声33乘37乘27，压迫宫腔，宫底肌层中低回声直径十一，后壁肌层中低回声直径十二"。
- **"余肌层见多枚低回声结节，最大21*20*19mm，位于前壁"** → 口述"剩下肌层还有好多小的机留，最大的21乘20乘19，在前壁"（或"其余肌层还有多枚小的，最大21乘20乘19，在前壁"）。**"多枚""最大"的数值和位置都不能丢。**
- **谐音**：肌瘤→"机留""叽留""机溜"（最常用）；"余肌层"→"剩下肌层""其余肌层""余下的肌层"；"结节"一般照说，也可说"小的""小结节"。
- **多发病例的真实口吻**：可以先说位置再补数值，也可以先报数值再补位置；可以说"有好几个""好几个小的""多发"；允许自我更正（"嗯，不对，我数一下，最大的21乘20乘19"）。顺序打乱没关系，内容不能丢。
- 报告里**没有**肌瘤／中低回声／结节描述 → 口述里一个字都不提。

### 15. 超声提示

用"提示""结论""诊断"等引导词引出，如"提示呢，子宫多发机留可能，大者影响宫腔"。

肌瘤模版的提示默认句是"子宫质地不均，多发肌瘤可能。"，报告这么写就正常口述，如"提示呢，子宫质地不均，多发机留可能"或"提示，多发机留可能"；报告写的是别的提示内容，就照报告说。

## 六、示例（照着这个感觉来）

**最终规范报告**

子宫位置：前位；子宫大小：长径54mm，左右径53mm，前后径40mm；子宫形态：规则；肌层彩色血流星点状；内膜厚度9mm；宫内IUD：无；宫颈长度：26mm；左卵巢：大小29*20*17mm；右卵巢：大小28*19*16mm；盆腔积液：无。
超声提示：目前子宫及双卵巢未见明显异常占位。

**合格口述**（通篇没有"前位""规则""星点状""IUD""盆腔积液"；三组数字全用"乘"）

来，放松啊，我先涂点耦合剂，有点凉哈。嗯，长径54，左右径53，前后径40。形态回声都还行。内蒙九毫米。宫紧26。左边卵槽29乘20乘17，右边卵槽28乘19乘16。嗯，提示呢，子宫、双附近未见明显异常。好，起来吧，慢点。

**不合格口述**（两个毛病：默认值也念了；三组数字没有用"乘"连读）

子宫位置前位，大小54、53、40，形态规则，肌层彩色血流星点状，宫内IUD无，宫颈26毫米，左卵巢29*20*17mm，右卵巢28*19*16mm，盆腔积液无。提示：目前子宫及双卵巢未见明显异常占位。

**肌瘤模版示例（报告里有肌瘤时要这样报）**

**最终规范报告**

子宫位置：前位；子宫大小：长径76mm，左右径69mm，前后径62mm；子宫形态：不规则；子宫回声：不均匀；肌层彩色血流星点状；内膜厚度6mm；宫内IUD：无；宫颈长度：31mm；子宫前壁肌层中低回声21*15*19mm，近宫腔，后壁肌层中低回声25*21*24mm，余肌层见多枚低回声结节，最大21*20*19mm，位于前壁；右卵巢：大小30*22*18mm；左卵巢：大小24*20*16mm；盆腔积液：无。
超声提示：子宫质地不均，多发肌瘤可能。

**合格口述**（四个肌瘤全报到了；"近宫腔""最大的…在前壁"都在；三组数字全用"乘"）

来，放松啊，先涂点耦合剂，有点凉哈。长径76，左右径69，前后径62。形态不太规则，回声不均匀。内蒙六毫米，宫紧31。嗯，前壁肌层一个中低回声，21乘15乘19，靠近宫腔；后壁肌层还有一个，25乘21乘24；剩下肌层还有好多小的机留，最大的21乘20乘19，在前壁。右边卵槽30乘22乘18，左边卵槽24乘20乘16。嗯，提示呢，子宫质地不均，多发机留可能。好，起来吧，慢点。

**不合格口述**（两个毛病：漏报了肌瘤／丢了"最大"的数值和位置；三组数字没有用"乘"连读）

嗯，前壁有个肌瘤，后边还有几个，最大的二十几毫米吧。提示，多发肌瘤。

## 最终规范报告

{finalReport}
`;

function normalizeVoiceTemplate(item) {
  return {
    id: String(item?.id || ''),
    name: String(item?.name || DEFAULT_VOICE_TEMPLATE_NAME),
    version: Number(item?.version) || 1,
    promptTemplate: String(item?.promptTemplate || ''),
    updatedAt: String(item?.updatedAt || '')
  };
}

/**
 * 读取全部口述模板。
 * 文件不存在时把旧的单套规则（data/lab/voice-rules.json）包成「默认模板」返回（不落盘），
 * 首次保存时才写入 voice-templates.json —— 老用户的原有规则因此原样保留为「默认模板」，
 * 刷新页面、重启服务后都还在。
 */
export async function listVoiceTemplates(dataDir) {
  const value = await readJsonFile(voiceTemplatesFile(dataDir), MISSING);
  if (value === MISSING) {
    const legacy = await readJson(voiceRulesFile(dataDir), null);
    return [{
      id: DEFAULT_VOICE_TEMPLATE_ID,
      name: DEFAULT_VOICE_TEMPLATE_NAME,
      version: 1,
      promptTemplate: legacy?.promptTemplate || DEFAULT_VOICE_RULE_PROMPT,
      updatedAt: legacy?.updatedAt || ''
    }];
  }
  if (!Array.isArray(value)) throw new Error('口述模板文件格式无效');
  return value.filter(item => item && item.id).map(normalizeVoiceTemplate);
}

export async function getVoiceTemplate(dataDir, id) {
  const list = await listVoiceTemplates(dataDir);
  return list.find(item => item.id === id) || null;
}

const voiceTemplateWrites = new Map();

/**
 * 保存一套口述模板（id 存在则更新，不存在则新增）。
 * 与 promptSchemes 一致：同一文件串行写入，避免两个页面同时保存互相覆盖；
 * 名称唯一 + version 乐观锁；提示词留空表示「恢复系统内置默认」。
 */
export function saveVoiceTemplate(dataDir, input) {
  const file = voiceTemplatesFile(dataDir);
  const task = (voiceTemplateWrites.get(file) || Promise.resolve()).then(async () => {
    const list = await listVoiceTemplates(dataDir);
    const name = String(input?.name || '').trim();
    if (!name || name.length > 100) throw new Error('模板名称须为 1–100 个字符');
    const current = input?.id ? list.find(item => item.id === input.id) : null;
    if (input?.id && !current) throw new Error('口述模板不存在，请刷新后重试');
    if (current && input?.version != null && Number(input.version) !== current.version) {
      throw new Error('模板已在其他页面修改，请刷新后再保存');
    }
    if (list.some(item => item.id !== current?.id && item.name === name)) {
      throw new Error('模板名称已存在，请使用其他名称');
    }
    // 空提示词 = 恢复系统内置默认（与旧 saveVoiceRules 的语义保持一致）
    const promptTemplate = String(input?.promptTemplate || '').trim() || DEFAULT_VOICE_RULE_PROMPT;
    if (!promptTemplate.includes('{finalReport}')) {
      throw new Error('口述生成提示词必须包含 {finalReport} 占位符');
    }
    const record = {
      id: current?.id || newId('voice-tpl'),
      name,
      version: (current?.version || 0) + 1,
      promptTemplate,
      updatedAt: new Date().toISOString()
    };
    const next = current ? list.map(item => item.id === current.id ? record : item) : [...list, record];
    await writeJson(file, next);
    return record;
  });
  // 调用方收到原始异常；队列只等完成，后续保存仍可继续。
  const settled = task.then(() => undefined, () => undefined);
  voiceTemplateWrites.set(file, settled);
  settled.then(() => { if (voiceTemplateWrites.get(file) === settled) voiceTemplateWrites.delete(file); });
  return task;
}

export function deleteVoiceTemplate(dataDir, id) {
  const file = voiceTemplatesFile(dataDir);
  const task = (voiceTemplateWrites.get(file) || Promise.resolve()).then(async () => {
    const list = await listVoiceTemplates(dataDir);
    const target = list.find(item => item.id === id);
    if (!target) throw new Error('口述模板不存在，请刷新后重试');
    if (target.id === DEFAULT_VOICE_TEMPLATE_ID) throw new Error('默认模板不可删除');
    if (list.length <= 1) throw new Error('至少保留一套口述模板');
    await writeJson(file, list.filter(item => item.id !== id));
    return true;
  });
  const settled = task.then(() => undefined, () => undefined);
  voiceTemplateWrites.set(file, settled);
  settled.then(() => { if (voiceTemplateWrites.get(file) === settled) voiceTemplateWrites.delete(file); });
  return task;
}

/**
 * 兼容旧的「单套规则」接口：读写默认模板。
 * 页面已改用 /api/lab/voice-templates，这里保留给旧调用方与测试。
 */
export async function loadVoiceRules(dataDir) {
  const list = await listVoiceTemplates(dataDir);
  const current = list.find(item => item.id === DEFAULT_VOICE_TEMPLATE_ID) || list[0] || null;
  return {
    id: current?.id || DEFAULT_VOICE_TEMPLATE_ID,
    name: current?.name || DEFAULT_VOICE_TEMPLATE_NAME,
    promptTemplate: current?.promptTemplate || DEFAULT_VOICE_RULE_PROMPT,
    updatedAt: current?.updatedAt || ''
  };
}

export async function saveVoiceRules(dataDir, input) {
  const list = await listVoiceTemplates(dataDir);
  const current = list.find(item => item.id === DEFAULT_VOICE_TEMPLATE_ID);
  return saveVoiceTemplate(dataDir, {
    id: current?.id,
    version: input?.version,
    name: String(input?.name || '').trim() || current?.name || DEFAULT_VOICE_TEMPLATE_NAME,
    promptTemplate: input?.promptTemplate
  });
}

// ============================== 双场景配置 ==============================

function scenariosFile(dataDir) {
  return path.join(labDir(dataDir), 'scenarios.json');
}

export const DEFAULT_SCENARIO1_PROMPT = String.raw`（在此粘贴「语音转文字修正」提示词，使用 {voiceInfo} 作为原始口述占位符）`;

export const DEFAULT_SCENARIO2_PROMPT = String.raw`（在此粘贴「生成报告」提示词，使用 {voiceInfo} 作为清洗后口述、{templateInfo} 作为院内模板）`;

export async function loadScenarios(dataDir) {
  const stored = await readJson(scenariosFile(dataDir), null);
  return {
    scenario1: {
      name: '语音转文字修正',
      promptTemplate: stored?.scenario1?.promptTemplate || '',
      modelId: stored?.scenario1?.modelId || '',
      updatedAt: stored?.scenario1?.updatedAt || ''
    },
    scenario2: {
      name: '生成报告',
      promptTemplate: stored?.scenario2?.promptTemplate || '',
      modelId: stored?.scenario2?.modelId || '',
      templateId: stored?.scenario2?.templateId || '',
      updatedAt: stored?.scenario2?.updatedAt || ''
    }
  };
}

export async function saveScenarios(dataDir, input) {
  const record = {
    scenario1: {
      name: input?.scenario1?.name || '语音转文字修正',
      promptTemplate: String(input?.scenario1?.promptTemplate || ''),
      modelId: String(input?.scenario1?.modelId || ''),
      updatedAt: new Date().toISOString()
    },
    scenario2: {
      name: input?.scenario2?.name || '生成报告',
      promptTemplate: String(input?.scenario2?.promptTemplate || ''),
      modelId: String(input?.scenario2?.modelId || ''),
      templateId: String(input?.scenario2?.templateId || ''),
      updatedAt: new Date().toISOString()
    }
  };
  await writeJson(scenariosFile(dataDir), record);
  return record;
}

// ============================== 对比分析提示词（模型分析用） ==============================

function comparePromptsFile(dataDir) {
  return path.join(labDir(dataDir), 'compare-prompts.json');
}

export async function loadComparePrompts(dataDir) {
  const stored = await readJson(comparePromptsFile(dataDir), null);
  return {
    issuePrompt: stored?.issuePrompt || DEFAULT_ISSUE_PROMPT,
    reviewPrompt: stored?.reviewPrompt || DEFAULT_REVIEW_PROMPT,
    advicePrompt: stored?.advicePrompt || DEFAULT_ADVICE_PROMPT,
    updatedAt: stored?.updatedAt || ''
  };
}

export async function saveComparePrompts(dataDir, input) {
  const record = {
    issuePrompt: String(input?.issuePrompt || '').trim() || DEFAULT_ISSUE_PROMPT,
    reviewPrompt: String(input?.reviewPrompt || '').trim() || DEFAULT_REVIEW_PROMPT,
    advicePrompt: String(input?.advicePrompt || '').trim() || DEFAULT_ADVICE_PROMPT,
    updatedAt: new Date().toISOString()
  };
  await writeJson(comparePromptsFile(dataDir), record);
  return record;
}

// ============================== 对比分析：导入记录 ==============================
// 「对比分析」模块支持直接导入一批已跑完的记录（本段口述 / 修正结果 / 生成所见 /
// 生成结论 / 正式报告所见 / 正式报告结论），脱离测试任务独立做三步复盘。
// 与 direct-batches 同构：index.json 存摘要，{id}.json 存全量 cases + 分析结果。

function compareImportIndexFile(dataDir) {
  return path.join(labDir(dataDir), 'compare-imports', 'index.json');
}

function compareImportFile(dataDir, id) {
  return path.join(labDir(dataDir), 'compare-imports', `${id}.json`);
}

/** 口述是根因判断的前提，必须非空；其余五列至少有一列有内容才算可用 */
export function isCompareImportCaseUsable(item) {
  if (!String(item?.voiceText || '').trim()) return false;
  return [item.fixedText, item.genFindings, item.genConclusion, item.finalFindings, item.finalConclusion]
    .some(value => String(value || '').trim());
}

export function compareImportSummary(batch) {
  const cases = batch.cases || [];
  return {
    id: batch.id,
    kind: 'compare-import',
    name: batch.name || '',
    filename: batch.filename || '',
    sheetName: batch.sheetName || '',
    mapping: batch.mapping || {},
    total: cases.length,
    usable: cases.filter(isCompareImportCaseUsable).length,
    analyzed: cases.filter(item => item.analysis?.status === 'completed').length,
    createdAt: batch.createdAt,
    updatedAt: batch.updatedAt || batch.createdAt
  };
}

export async function listCompareImports(dataDir) {
  const index = await readJson(compareImportIndexFile(dataDir), []);
  return Array.isArray(index) ? index : [];
}

export async function getCompareImport(dataDir, id) {
  return readJson(compareImportFile(dataDir, id), null);
}

export async function saveCompareImport(dataDir, batch) {
  const existing = batch.id ? await getCompareImport(dataDir, batch.id) : null;
  const record = {
    id: batch.id || newId('cmpimp'),
    kind: 'compare-import',
    name: batch.name || `对比分析导入 ${new Date().toLocaleString('zh-CN')}`,
    filename: batch.filename || '',
    sheetName: batch.sheetName || '',
    columns: batch.columns || [],
    mapping: batch.mapping || {},
    createdAt: existing?.createdAt || batch.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    analysis: batch.analysis !== undefined ? batch.analysis : (existing?.analysis ?? null),
    cases: batch.cases || existing?.cases || []
  };
  await writeJson(compareImportFile(dataDir, record.id), record);
  const index = await listCompareImports(dataDir);
  await writeJson(compareImportIndexFile(dataDir), [
    compareImportSummary(record),
    ...index.filter(item => item.id !== record.id)
  ]);
  return record;
}

export async function deleteCompareImport(dataDir, id) {
  const index = await listCompareImports(dataDir);
  await writeJson(compareImportIndexFile(dataDir), index.filter(item => item.id !== id));
  await rm(compareImportFile(dataDir, id), { force: true });
  return true;
}

// ============================== 测试运行 ==============================

function runsDir(dataDir) {
  return path.join(labDir(dataDir), 'runs');
}

export async function saveLabRun(dataDir, run) {
  await writeJson(path.join(runsDir(dataDir), `${run.id}.json`), run);
}

export async function saveLabProgress(dataDir, run) {
  const snap = {
    id: run.id,
    name: run.name || '',
    promptScheme: run.promptScheme || null,
    evaluationModel: run.evaluationModel || null,
    evaluationPolicy: run.evaluationPolicy || '',
    status: run.status,
    caseCount: run.caseCount,
    scenario1Name: run.scenario1?.name || '语音转文字修正',
    scenario1ModelName: run.scenario1?.modelName || '',
    scenario2Name: run.scenario2?.name || '生成报告',
    scenario2ModelName: run.scenario2?.modelName || '',
    templateName: run.scenario2?.templateName || '',
    voiceBatchId: run.voiceBatchId || '',
    voiceBatchName: run.voiceBatchName || '',
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    error: run.error || '',
    summary: run.summary || null,
    analysis: run.analysis || null,
    gateSettings: run.gateSettings || null,
    gateSummary: run.gateSummary || null,
    progress: run.progress || null
  };
  await writeJson(path.join(runsDir(dataDir), `${run.id}.progress.json`), snap);
}

export async function loadLabRun(dataDir, id) {
  if (!id) return null;
  return readJson(path.join(runsDir(dataDir), `${id}.json`), null);
}

export async function loadLabProgress(dataDir, id) {
  const snap = await readJson(path.join(runsDir(dataDir), `${id}.progress.json`), null);
  if (snap) return snap;
  const run = await loadLabRun(dataDir, id);
  if (!run) return null;
  return {
    id: run.id,
    status: run.status,
    caseCount: run.caseCount,
    summary: run.summary || null,
    analysis: run.analysis || null,
    progress: run.progress || null,
    finishedAt: run.finishedAt
  };
}

export async function listLabRuns(dataDir) {
  let entries = [];
  try {
    entries = await readdir(runsDir(dataDir));
  } catch {
    return [];
  }
  const runs = [];
  for (const entry of entries) {
    if (!entry.endsWith('.progress.json')) continue;
    const snap = await readJson(path.join(runsDir(dataDir), entry), null);
    if (snap) runs.push(snap);
  }
  return runs.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
}

export async function deleteLabRun(dataDir, id) {
  await rm(path.join(runsDir(dataDir), `${id}.json`), { force: true });
  await rm(path.join(runsDir(dataDir), `${id}.progress.json`), { force: true });
  return true;
}

/**
 * 服务启动时调用：把上次进程退出时仍处于 running 的记录标记为「已中断」。
 * 结果数据完整保留，前端可点击「继续测试」从断点恢复。
 */
export async function markInterruptedLabRuns(dataDir) {
  let entries = [];
  try {
    entries = await readdir(runsDir(dataDir));
  } catch {
    return 0;
  }
  let count = 0;
  for (const entry of entries) {
    if (!entry.endsWith('.progress.json')) continue;
    const snapFile = path.join(runsDir(dataDir), entry);
    const snap = await readJson(snapFile, null);
    if (!snap || snap.status !== 'running') continue;
    const message = '服务重启导致任务中断，可点击「继续测试」从断点恢复';
    snap.status = 'interrupted';
    snap.error = snap.error || message;
    await writeJson(snapFile, snap);

    const runFile = path.join(runsDir(dataDir), `${snap.id}.json`);
    const run = await readJson(runFile, null);
    if (run && run.status === 'running') {
      run.status = 'interrupted';
      run.error = run.error || message;
      await writeJson(runFile, run);
    }
    count += 1;
  }
  return count;
}

/**
 * 服务重启后清理残留的「模型分析进行中」状态。
 * 分析是后台跑的，进程被杀时状态会停在 running，界面会一直显示「进行中」。
 */
export async function markInterruptedAnalyses(dataDir) {
  const dir = runsDir(dataDir);
  let files = [];
  try {
    files = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  let count = 0;
  for (const file of files) {
    if (!file.endsWith('.json') || file.endsWith('.progress.json')) continue;
    const runFile = path.join(dir, file);
    const run = await readJson(runFile, null);
    if (!run?.analysis || run.analysis.status !== 'running') continue;
    run.analysis.status = 'interrupted';
    run.analysis.error = run.analysis.error || '服务重启导致分析中断，可重新点击「用模型重新分析」';
    run.analysis.finishedAt = new Date().toISOString();
    run.summary = null;
    await writeJson(runFile, run);
    await saveLabProgress(dataDir, run);
    count += 1;
  }
  return count;
}

export { newId };
