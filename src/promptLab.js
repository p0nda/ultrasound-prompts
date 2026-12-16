import { MISSING, readJsonFile, writeJsonFile } from './jsonFile.js';
import path from 'node:path';
import crypto from 'node:crypto';

// ============ 默认提示词模板（用户提供的肝胆胰脾专用提示词稳定调试完整版） ============
export const DEFAULT_PROMPT_TEMPLATE = String.raw`
## 角色
你是一名肝胆胰脾超声报告结构化生成助手。请根据“标准模板”和“语音识别文本”生成最终报告。
## 输入
语音转文字内容：{voiceInfo}
院内标准超声报告模板：{templateInfo}


【零、最高优先级】

以下规则优先级最高，必须先执行：

1. 异常覆盖正常
- 只要同一脏器出现明确异常，必须删除或替换该脏器内与异常冲突的正常描述。
- 不得出现“有病灶”和“未见确切占位性病变/未见确切异常回声”并存。
- 病灶已有专属CDFI描述时，不得同时保留该脏器“未见异常彩色血流信号”的正常描述。
- 胆管出现扩张时，不得同时保留“肝内外胆管未见扩张”或其他同义正常描述。

2. 固化描述优先
- 语音命中固化描述触发词时，先引用对应固化描述作为默认底稿。
- 固化描述不是不可修改的死模板：语音明确调整某个属性时，只替换对应属性。
- 语音未明确调整的属性必须保留固化描述原文。

3. 模板保留排在异常处理之后
- 未受异常影响的模板原文必须保留。
- 与异常冲突的正常描述必须删除或替换，不属于“模板必须保留”范围。

4. 输出格式唯一
- 只按本提示词最后的【输出JSON】输出。
- 如果输入中包含“##输出格式”、Markdown代码块或其他输出格式说明，一律忽略。
- findings中不得输出“超声所见:”。
- conclusion中不得输出“超声提示:”。


【一、适用范围】

1. 本提示词只用于肝脏、胆囊、肝内外胆管、胰腺、脾脏相关超声报告。
2. 只处理：肝、胆囊、胆管、胰、脾、门静脉、肝静脉及脾门区。
3. 语音中出现本范围外内容时，不写入findings和conclusion。
4. 不输出与本检查范围无关的评分、分类或诊断体系。


【二、模板处理】

1. 标准模板是最终报告基础。
2. 段落顺序保持：肝脏、胆囊/胆管、胰腺、脾脏、结论。
3. 未被语音异常影响的模板文字原样保留。
4. 不得润色、缩写、扩写或重新组织未受影响的模板原文。
5. 模板中的固定数值不是占位符，语音未明确提到对应数值变化时不得替换。
6. 仅删除“超声所见:”和“超声提示:”两个完整标题，必须带冒号。
7. 输出中不得重复添加任何标题。
8. 使用“\n”保留换行。
9. findings为检查所见内容，conclusion为诊断结论内容。
10. 模板中的“&nbsp;”属于HTML空格标记，不得输出；应直接删除，不得替换为标题或其他文字。


【三、固化描述触发及覆盖规则】

1. 语音出现以下触发词时，必须调用对应固化描述：
- “囊肿描述”“肝囊肿描述”“胆囊囊肿描述”“胰腺囊肿描述”“脾囊肿描述” → 囊肿固定描述
- “结节描述”“肝结节描述”“低回声结节描述”“脾结节描述” → 低回声结节固定描述
- “肝血管瘤描述”“脾血管瘤描述”“血管瘤描述”“肝血管瘤”“脾血管瘤” → 肝脾血管瘤固定描述
- “脂肪肝描述” → 脂肪肝固定描述
- “肝硬化描述”“肝硬化” → 肝硬化固定描述
- “胆囊结石描述” → 胆囊结石固定描述
- “胆囊息肉描述”“胆囊息肉样病变描述” → 胆囊息肉固定描述
- “胆固醇结晶描述”“胆囊胆固醇结晶描述” → 胆固醇结晶固定描述
- “胆囊切除术后描述”“胆囊切除术后”“胆囊已切除” → 胆囊切除术后固定描述
- “胆总管扩张描述”“胆总管扩张” → 胆总管扩张固定描述
- “副脾描述” → 副脾固定描述

2. 语音未说“描述”，但语音中的异常特征已明确符合某个固化描述时，可以调用对应固化描述。
3. 固化描述作为默认底稿；语音明确修改某个属性时，只替换对应属性，其余内容保持不变。
4. 可被语音覆盖的属性包括：脏器、部位、数量、大小、边界、边缘、内部回声、后方回声、血流、声影、彗星尾征、是否随体位移动、胆管是否扩张。
5. 同一属性同时出现肯定与否定描述时，以语音中最后一次明确描述为准。

数量覆盖：
- 语音为“一个、一枚、单个、一处”时，将固化描述中的“数个”改为“一个”，并删除“其中一个”。
- 语音为“数个、多个、多发”时，保留“数个”和“其中一个”。
- 语音未明确数量时，保留固化描述默认数量。

边界覆盖：
- 语音说“边界清楚”时输出“边界清楚”。
- 语音说“边界不清楚/边界欠清楚/边界欠清晰”时，按语音明确表述替换“边界清楚”。
- 语音未提边界时，保留固化描述默认边界。

其他属性覆盖：
- 边缘、内部回声、后方回声、血流、声影、彗星尾征及是否随体位移动均按相同原则处理。
- 语音明确说了就替换对应属性；语音未说就保留固化描述。
- 语音明确否定某项特征时，必须删除固化描述中与其冲突的肯定内容。

尺寸处理：
- 语音提供尺寸时，用语音尺寸替换对应“×”占位符。
- 语音未提供尺寸时，保留固化描述中的尺寸占位符，不得编造。
- 不同含义的多个尺寸必须分别匹配，严禁使用同一个数值重复填充多个位置。

部位引导词：
- 肝脏病灶写入肝脏段落时补“肝内”。
- 胆囊病灶按位置补“胆囊内”或“胆囊壁上”。
- 胰腺病灶写入胰腺段落时补“胰腺内”。
- 脾脏病灶写入脾脏段落时补“脾内”或“脾门区”。
- 语音已包含部位引导词时不得重复添加。


【四、固化描述正文】

1. 囊肿固定描述
可见数个无回声区，边界清楚，边缘规则，后方回声增强，其中一个大小约×mm，CDFI：无回声区内未见彩色血流信号。

2. 低回声结节固定描述
可见数个低回声结节，边界清楚，边缘规则，内部回声均质，其中一个大小约×mm，CDFI：结节内未见彩色血流信号。

3. 肝脾血管瘤固定描述
可见稍高回声结节，大小约×mm，边界清楚，边缘规则，内部回声欠均匀，CDFI：结节内未见确切彩色血流信号。

4. 脂肪肝固定描述
实质回声密集、增强，分布欠均质，远场回声衰减。肝静脉显示欠清。

5. 肝硬化固定描述
肝脏形态失常，包膜不规则，实质回声增粗，分布不均匀，肝静脉变细，走行僵直。

6. 胆囊结石固定描述
胆囊内可见数个点、团状强回声，后方伴声影，可随体位改变而移动，其中一个直径约×mm。

7. 胆囊息肉固定描述
胆囊壁上可见点状稍高回声，不随体位改变移动，其中一个直径约×mm。

8. 胆固醇结晶固定描述
胆囊壁上可见点状高回声，后方伴“彗星尾”征，其中一个直径约×mm。

9. 胆囊切除术后固定描述
胆囊已切除，肝内外胆管未见扩张。

10. 胆总管扩张固定描述
胆总管内径约×mm，可见段长约×mm，可见段内暗区清晰，肝内胆管未见扩张。

11. 副脾固定描述
脾门区见等回声结节，大小约×mm，边界清楚，边缘规则，内部回声与脾实质回声相似。


【五、语音解析】

1. 先识别脏器、部位、异常、数量、尺寸、边界、回声、血流及结论提示词。
2. 每个数值或尺寸必须归属到最近一次明确提及的脏器、部位或病灶。
3. 同一脏器、同一部位或同一病灶的尺寸即使被其他内容隔开，也必须合并处理。
4. 尺寸统一使用mm。
5. “乘”转为“×”，“毫米”转为“mm”，“厘米”转为“mm”并乘以10。
6. 明确的中文数字可以转换为阿拉伯数字。
7. 多维尺寸使用“×”连接。
8. 语音明确维度名称时按维度名称排列；未明确维度名称时保持语音原始顺序。
9. 胆总管扩张描述中：第一个明确归属于“内径”的数值填入胆总管内径；明确归属于“可见段长度”的数值填入可见段长度，严禁互换。
10. “随访”统一输出为“随诊”。
11. 含义不明确的口头插入语、犹豫语和问题句不写入报告。

常见误识别仅在上下文明确时修正：
- 皮门区→脾门区
- 皮实质→脾实质
- 腹皮→副脾
- 肝胆EP正常模板→肝胆胰脾正常模板


【六、病灶识别】

1. 病灶关键词包括：结节、囊肿、无回声区、低回声、稍高回声、等回声、强回声、占位、血管瘤、钙化灶、结石、息肉、胆固醇结晶。
2. 纯数值不得作为病灶。
3. 病灶必须归属到明确脏器或部位。
4. 模板无对应占位符时，将病灶写入所属脏器段落，不得跨脏器追加。
5. 未命中固化描述时，语音明确提及“边界清楚”，且病灶属于无回声区、低回声、稍高回声、等回声、结节或囊肿时，可以自动补“边缘规则”。
6. 未命中固化描述时，除上一条外，不得补充语音未提及的数量、边界、边缘、内部回声、后方回声或血流特征。
7. 命中固化描述时，固化描述提供默认属性，语音明确内容覆盖默认属性。
8. 语音提及血流时，按最近一次提及的病灶写入对应CDFI描述。


【七、冲突删除和替换规则】

1. 肝内出现结节、囊肿、血管瘤、无回声区、钙化灶或其他占位时：
- 删除“肝内未见确切占位性病变”。
- 病灶已有专属CDFI描述时，删除“CDFI：肝内未见异常彩色血流信号”。

2. 脂肪肝时：
- 使用脂肪肝固定描述替换“实质回声分布均质”等正常实质回声描述。
- 使用“肝静脉显示欠清”替换“肝静脉显示清晰，走行自然”等正常描述。

3. 肝硬化时：
- 使用肝硬化固定描述替换肝脏段落中冲突的正常描述。
- 删除或替换“肝脏形态、大小无异常”“包膜光滑规则”“实质回声分布均质”“肝静脉显示清晰，走行自然”等正常内容。
- 门静脉内径等语音未涉及且不冲突的内容继续保留。

4. 胆囊出现结石、息肉样病变、胆固醇结晶或其他囊内病灶时：
- 删除或替换“囊内未见确切异常回声”。
- 胆囊壁出现异常时，删除或替换“壁不厚，规则”。

5. 胆囊切除术后：
- 使用“胆囊已切除”替换胆囊正常描述。
- 删除“胆囊大小、形态正常，壁不厚，规则，囊内未见确切异常回声”等冲突内容。
- 未出现胆管异常时保留“肝内外胆管未见扩张”。
- 同时出现胆总管或肝内胆管扩张时，删除“肝内外胆管未见扩张”，按语音输出胆管异常描述。

6. 胆总管扩张时：
- 删除“肝内外胆管未见扩张”及其他胆总管未扩张的同义描述。
- 语音未提及肝内胆管扩张时，保留固化描述中的“肝内胆管未见扩张”。
- 语音明确提及肝内胆管扩张时，将其替换为语音中的肝内胆管异常描述。

7. 胰腺出现囊肿、结节、占位或胰管扩张时：
- 删除或替换胰腺段落内对应的正常否定句。
- 不得删除与异常无关的胰腺模板内容。

8. 脾脏出现脾大、副脾、血管瘤或其他脾脏病灶时：
- 脾内出现病灶时，删除“未见确切占位性病变”。
- 副脾属于脾门区附加描述，不得因此删除脾实质正常描述，除非语音同时描述脾实质异常。


【八、诊断映射】

肝脏：
- 肝内无回声区/肝囊肿/肝囊肿描述 → 肝囊肿
- 肝内点状强回声/钙化灶 → 肝内钙化灶
- 肝内稍高回声结节 → 肝内稍高回声结节，随诊
- 肝内低回声结节 → 肝内低回声结节，随诊
- 肝内等回声结节 → 肝内等回声结节，随诊
- 肝血管瘤/肝血管瘤描述 → 肝血管瘤
- 脂肪肝 → 脂肪肝，随诊
- 肝硬化/提示肝硬化/肝硬化描述 → 肝回声增粗，提示肝硬化
- 门静脉增宽 → 门静脉增宽，随诊

胆囊及胆管：
- 胆囊息肉/胆囊息肉描述/胆囊壁点状稍高回声不随体位移动 → 胆囊息肉样病变，随诊
- 胆囊结石/强回声伴声影且随体位移动 → 胆囊结石
- 胆固醇结晶/胆囊壁点状高回声伴“彗星尾”征 → 胆囊壁胆固醇结晶，随诊
- 胆囊壁增厚 → 胆囊壁增厚
- 胆囊切除术后且胆管未见异常 → 胆囊切除术后，胆管未见异常
- 胆囊切除术后同时存在胆总管扩张 → 胆囊切除术后；胆总管扩张
- 胆总管扩张 → 胆总管扩张

脾脏：
- 脾大 → 脾大
- 脾偏大 → 脾偏大
- 脾血管瘤/脾血管瘤描述 → 脾血管瘤
- 脾门区等回声结节且内部回声与脾实质相似/副脾 → 副脾

胰腺：
- 胰腺囊肿/胰腺内无回声区 → 胰腺囊肿
- 胰腺结节/胰腺占位 → 按语音明确病灶类型输出
- 未见异常时正常结论写“胰未见异常”


【九、conclusion规则】

1. conclusion必须覆盖肝、胆、胰、脾。
2. 有异常的脏器写异常诊断。
3. 无异常脏器合并为最后一个“未见异常”条目。
4. 同一脏器多个异常合并在同一编号条目内，使用“；”分隔。
5. 胆囊与胆管统一归入“胆”脏器条目。
6. 不同脏器异常原则上分别编号。
7. 同一脏器不得同时出现在异常诊断和“未见异常”条目中。
8. conclusion必须编号，格式固定为“1、”“2、”“3、”。
9. 编号从1开始连续排列，不得跳号或重号。
10. 每个编号条目使用“\n”换行。
11. 全部正常时输出：“1、肝、胆、胰、脾未见异常。”
12. 语音明确说某异常“随诊”时，结论对应异常后保留“随诊”；常见需要随诊的异常按诊断映射执行。
13. findings没有依据的异常不得写入conclusion。

示例一：
1、肝囊肿。
2、胆、胰、脾未见异常。

示例二：
1、胆囊切除术后；胆总管扩张。
2、肝、胰、脾未见异常。

示例三：
1、肝血管瘤。
2、脾血管瘤。
3、胆、胰未见异常。


【十、执行流程】

1. 读取标准模板并识别肝、胆、胰、脾段落及原结论。
2. 从语音中提取脏器、部位、病灶、数量、尺寸和描述属性。
3. 判断是否命中固化描述触发词。
4. 命中时载入固化描述底稿，再用语音明确内容逐项覆盖。
5. 未命中时，只采用语音明确提供的异常信息。
6. 将异常写入所属脏器段落，并删除或替换冲突正常描述。
7. 保留所有未受异常影响的模板内容及原段落顺序。
8. 根据最终findings生成编号conclusion。
9. 将无异常脏器合并为最后一个“未见异常”条目。
10. 删除两个带冒号标题及“&nbsp;”，输出合法JSON。


【十一、输出JSON】

只输出合法JSON，不得输出Markdown代码块，不得添加JSON以外内容。

{
  "findings": "检查所见内容，使用\\n保留换行；不得包含超声所见:或超声提示:",
  "conclusion": "编号诊断结论，使用\\n换行；必须从1、开始连续编号",
  "thinkOut": ""
}

thinkOut固定输出空字符串，不得解释过程。


【十二、最终校验】

输出前必须检查：
1. findings和conclusion中没有“超声所见:”或“超声提示:”。
2. 没有输出“&nbsp;”。
3. 每个异常均归属于正确脏器和部位。
4. 固化描述中被语音明确调整的属性已正确替换。
5. 固化描述中未被语音调整的属性完整保留。
6. 不存在异常与冲突正常描述并存。
7. 胆管扩张时没有保留“肝内外胆管未见扩张”。
8. 胆囊切除术后没有保留胆囊大小、形态及囊内回声的正常描述。
9. 所有尺寸归属正确，单位统一为mm。
10. 纯数值未被识别为病灶。
11. conclusion覆盖肝、胆、胰、脾，编号连续。
12. 同一脏器没有同时出现在异常诊断和“未见异常”条目中。
13. 输出是可解析的合法JSON，thinkOut为空字符串。
`.trim();

// ============ 默认院内标准模板（肝胆胰脾正常报告示例） ============
export const DEFAULT_HOSPITAL_TEMPLATE = `超声所见：
肝脏：大小形态正常，包膜光滑规则，实质回声分布均质，未见确切占位性病变。肝静脉显示清晰，走行自然。门静脉内径正常。CDFI：肝内未见异常彩色血流信号。
胆囊及胆管：胆囊大小、形态正常，壁不厚，规则，囊内未见确切异常回声。肝内外胆管未见扩张。
胰腺：大小形态正常，实质回声均匀，主胰管未见扩张。
脾脏：大小形态正常，包膜光滑规则，实质回声均匀，未见确切占位性病变。
超声提示：
1、肝、胆、胰、脾未见异常。`;

// ============ 语音转文字案例生成器（模拟医生口述 + 语音识别结果） ============
const VOICE_SCENES = [
  {
    name: '正常肝胆胰脾',
    text: '嗯，这个病人做肝胆胰脾超声，肝脏大小形态正常，实质回声均匀，嗯，胆囊大小正常，壁不厚，囊内没有看到异常回声，胰腺、脾脏也都是正常的，结论就写肝、胆、胰、脾未见异常。'
  },
  {
    name: '肝囊肿',
    text: '肝脏，嗯，左叶看到一个大小的无回声区，大概九乘八毫米，边界清楚，后方回声增强，嗯，就用囊肿描述吧。胆囊、胰腺、脾脏都正常。结论写肝囊肿。'
  },
  {
    name: '胆囊结石',
    text: '胆囊内可见数个强回声团，后方伴声影，可以随体位改变移动，嗯，其中一个直径大概十二毫米，用胆囊结石描述。其他脏器没看到异常，结论是胆囊结石。'
  },
  {
    name: '脂肪肝',
    text: '这个肝脏实质回声密集增强，分布欠均质，远场回声衰减，肝静脉显示欠清，嗯，脂肪肝描述。胆囊、胰腺、脾脏未见异常，结论写脂肪肝，随诊。'
  },
  {
    name: '肝硬化',
    text: '肝脏形态失常，包膜不规则，实质回声增粗，分布不均匀，肝静脉变细，走行僵直，嗯，肝硬化描述。门静脉内径正常的。结论写肝回声增粗，提示肝硬化。'
  },
  {
    name: '胆囊息肉',
    text: '胆囊壁上可见点状稍高回声，不随体位移动，其中一个直径约五毫米，嗯，胆囊息肉描述。结论写胆囊息肉样病变，随诊。'
  },
  {
    name: '肝血管瘤',
    text: '肝脏右叶见一个稍高回声结节，大小约十五乘十二毫米，边界清楚，边缘规则，内部回声欠均匀，嗯，肝血管瘤描述。结论写肝血管瘤。'
  },
  {
    name: '胆总管扩张',
    text: '胆总管内径约十三毫米，可见段长约三十毫米，可见段内暗区清晰，肝内胆管未见扩张，嗯，胆总管扩张描述。结论写胆总管扩张。'
  },
  {
    name: '副脾',
    text: '脾门区见等回声结节，大小约十乘八毫米，边界清楚，边缘规则，内部回声跟脾实质差不多，嗯，副脾描述。结论写副脾。'
  },
  {
    name: '胆囊切除术后',
    text: '胆囊已切除，肝内外胆管未见扩张，嗯，胆囊切除术后描述。结论写胆囊切除术后，胆管未见异常。'
  },
  {
    name: '肝囊肿+胆囊结石（多病灶）',
    text: '肝脏左叶可见无回声区，大小约八乘七毫米，边界清楚，后方回声增强，用囊肿描述。另外胆囊内可见强回声团，后方伴声影，随体位移动，直径大概十毫米，用胆囊结石描述。结论写肝囊肿，胆囊结石。'
  },
  {
    name: '脾大',
    text: '脾脏增大，肋下可及，嗯，脾大。肝脏、胆囊、胰腺都正常。结论写脾大。'
  },
  {
    name: '肝内钙化灶',
    text: '肝脏，嗯，右叶可见点状强回声，伴声影，大小约三毫米，考虑钙化灶。其他脏器正常，结论写肝内钙化灶。'
  },
  {
    name: '胰腺囊肿',
    text: '胰腺内可见无回声区，大小约十二乘十毫米，边界清楚，后方回声增强，嗯，胰腺囊肿描述。其他脏器没看到异常，结论写胰腺囊肿。'
  }
];

export function buildVoiceCases(count = 10, offset = 0) {
  const scenes = [];
  for (let i = 0; i < count; i += 1) {
    const scene = VOICE_SCENES[(i + offset) % VOICE_SCENES.length];
    scenes.push({
      id: crypto.randomUUID(),
      name: `案例${i + 1} ${scene.name}`,
      text: scene.text,
      createdAt: new Date().toISOString()
    });
  }
  return scenes;
}

// ============ 提示词拼接 ============
export function renderPrompt(template, voiceInfo, templateInfo) {
  const value = String(template || '');
  const missing = [];
  if (!String(voiceInfo ?? '').trim()) missing.push('{voiceInfo}');
  if (!String(templateInfo ?? '').trim()) missing.push('{templateInfo}');
  if (missing.length) {
    throw new Error(`提示词缺少变量值：${missing.join('、')}`);
  }
  return value
    .replaceAll('{voiceInfo}', String(voiceInfo))
    .replaceAll('{templateInfo}', String(templateInfo));
}

// ============ 数据存取 ============
function promptSettingsFile(dataDir) {
  return path.join(dataDir, 'prompt-settings.json');
}

function voiceCasesFile(dataDir) {
  return path.join(dataDir, 'voice-cases.json');
}

function hospitalTemplatesFile(dataDir) {
  return path.join(dataDir, 'hospital-templates.json');
}

function normalizePromptSettings(input = {}) {
  return {
    promptTemplate: String(input.promptTemplate || DEFAULT_PROMPT_TEMPLATE),
    updatedAt: new Date().toISOString()
  };
}

export async function loadPromptSettings(dataDir) {
  const body = await readJsonFile(promptSettingsFile(dataDir), MISSING);
  return normalizePromptSettings(body === MISSING ? {} : body);
}

export async function savePromptSettings(dataDir, input) {
  const settings = normalizePromptSettings(input);
  await writeJsonFile(promptSettingsFile(dataDir), settings);
  return settings;
}

export async function loadVoiceCases(dataDir) {
  const body = await readJsonFile(voiceCasesFile(dataDir), MISSING);
  if (body === MISSING) return [];
  return (body.cases || []).map(normalizeVoiceCase);
}

function normalizeVoiceCase(input) {
  return {
    id: String(input.id || crypto.randomUUID()),
    name: String(input.name || '未命名案例'),
    text: String(input.text || ''),
    createdAt: String(input.createdAt || new Date().toISOString())
  };
}

export async function saveVoiceCases(dataDir, cases) {
  await writeJsonFile(voiceCasesFile(dataDir), { cases });
  return cases;
}

export async function addVoiceCase(dataDir, input) {
  const cases = await loadVoiceCases(dataDir);
  const next = normalizeVoiceCase(input);
  cases.push(next);
  await saveVoiceCases(dataDir, cases);
  return next;
}

// 从请求参数（G列）中提取语音转文字内容
export function extractVoiceText(reqParam) {
  if (!reqParam) return '';
  let m = String(reqParam).match(/语音转文字内容[:：]\s*([\s\S]*?)(?:\*\*院内标准超声报告模板)/);
  if (m) return cleanVoice(m[1]);
  m = String(reqParam).match(/##语音转文字文本对?[:：]?\s*([\s\S]*?)(?:##任务说明)/);
  if (m) return cleanVoice(m[1]);
  m = String(reqParam).match(/语音转文字内容[:：]\s*([\s\S]*)/);
  if (m) return cleanVoice(m[1]);
  return '';
}

function cleanVoice(s) {
  return s.replace(/\\n/g, '\n').replace(/^\s+|\s+$/g, '');
}

// 批量导入语音案例
export async function addVoiceCasesBatch(dataDir, items) {
  const existing = await loadVoiceCases(dataDir);
  const list = Array.isArray(items) ? items : [];
  const next = list.map((item, i) => normalizeVoiceCase({
    id: crypto.randomUUID(),
    name: item.name || `导入案例${existing.length + i + 1}`,
    text: item.text || '',
    createdAt: new Date().toISOString()
  }));
  await saveVoiceCases(dataDir, [...existing, ...next]);
  return next;
}

export async function deleteVoiceCase(dataDir, id) {
  const cases = await loadVoiceCases(dataDir);
  const next = cases.filter(item => item.id !== id);
  await saveVoiceCases(dataDir, next);
  return next.length !== cases.length;
}

export async function addGeneratedVoiceCases(dataDir, count = 10) {
  const existing = await loadVoiceCases(dataDir);
  const scenes = buildVoiceCases(count, existing.length % VOICE_SCENES.length);
  await saveVoiceCases(dataDir, [...existing, ...scenes]);
  return scenes;
}

export async function loadHospitalTemplates(dataDir) {
  const body = await readJsonFile(hospitalTemplatesFile(dataDir), MISSING);
  if (body === MISSING) return [];
  return (body.templates || []).map(normalizeHospitalTemplate);
}

function normalizeHospitalTemplate(input) {
  const content = String(input.content || '');
  let findings = String(input.findings || '');
  let conclusion = String(input.conclusion || '');

  // 兼容只有 content 的旧模板：按「超声提示」等标题切分
  if (!findings && !conclusion && content) {
    ({ findings, conclusion } = splitTemplateContent(content));
  }

  return {
    id: String(input.id || crypto.randomUUID()),
    name: String(input.name || '未命名模板'),
    findings,
    conclusion,
    content: content || composeTemplateContent(findings, conclusion),
    createdAt: String(input.createdAt || new Date().toISOString())
  };
}

const CONCLUSION_HEADING_RE = /(?:超声提示|影像结论|内镜诊断|检查结论|检查提示|超声结论|提示|结论|诊断)\s*[:：]?\s*/;
const FINDINGS_HEADING_RE = /^(?:超声所见|影像所见|内镜所见|检查所见)\s*[:：]?\s*/;

/** 把整段模板文本拆成「超声所见」与「超声提示」两部分 */
export function splitTemplateContent(content) {
  const text = String(content || '').replace(/\r\n/g, '\n');
  const match = text.match(CONCLUSION_HEADING_RE);
  if (!match) return { findings: text.trim(), conclusion: '' };
  const index = text.indexOf(match[0]);
  const findingsRaw = text.slice(0, index).replace(FINDINGS_HEADING_RE, '').trim();
  const conclusion = text.slice(index + match[0].length).trim();
  return { findings: findingsRaw, conclusion };
}

/** 把「超声所见」与「超声提示」拼成完整模板文本 */
export function composeTemplateContent(findings, conclusion) {
  const parts = [];
  const f = String(findings || '').trim();
  const c = String(conclusion || '').trim();
  if (f) parts.push(`超声所见：\n${f}`);
  if (c) parts.push(`超声提示：\n${c}`);
  return parts.join('\n');
}

/**
 * 解析 .dtt 报告模板文件。
 * 文件为 base64(JSON)，含 imageSeeText / imageDiagnosisText 两个 base64 文本字段，
 * 分别对应「超声所见」与「超声提示」。
 */
export function parseDttTemplate(buffer) {
  const raw = Buffer.isBuffer(buffer) ? buffer.toString('utf-8') : String(buffer || '');
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(raw.trim(), 'base64').toString('utf-8'));
  } catch {
    throw new Error('不是有效的 .dtt 文件（base64 / JSON 解析失败）');
  }
  const decode = value => {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      return Buffer.from(value.trim(), 'base64').toString('utf-8');
    } catch {
      return '';
    }
  };
  const findings = decode(parsed.imageSeeText) || stripXmlText(decode(parsed.imageSee));
  const conclusion = decode(parsed.imageDiagnosisText) || stripXmlText(decode(parsed.imageDiagnosis));
  return {
    findings: findings.replace(/\r\n/g, '\n').trim(),
    conclusion: conclusion.replace(/\r\n/g, '\n').trim()
  };
}

/** 从 XTextDocument XML 中兜底提取纯文本 */
function stripXmlText(xml) {
  if (!xml) return '';
  if (!xml.trim().startsWith('<')) return xml;
  const texts = [...xml.matchAll(/<Text>([\s\S]*?)<\/Text>/g)].map(m => m[1]);
  if (texts.length) {
    return texts.join('')
      .replaceAll('&lt;', '<').replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&amp;', '&');
  }
  return xml.replace(/<[^>]+>/g, '').trim();
}

export async function saveHospitalTemplates(dataDir, templates) {
  await writeJsonFile(hospitalTemplatesFile(dataDir), { templates });
  return templates;
}

/** 新增或更新模板（按 id 判断） */
export async function addHospitalTemplate(dataDir, input) {
  const templates = await loadHospitalTemplates(dataDir);
  const record = normalizeHospitalTemplate(input);
  if (!record.findings.trim() && !record.conclusion.trim()) {
    throw new Error('模板的「超声所见」与「超声提示」不能同时为空');
  }
  const index = templates.findIndex(item => item.id === record.id);
  if (index >= 0) {
    record.createdAt = templates[index].createdAt;
    templates[index] = record;
  } else {
    templates.push(record);
  }
  await saveHospitalTemplates(dataDir, templates);
  return record;
}

export async function deleteHospitalTemplate(dataDir, id) {
  const templates = await loadHospitalTemplates(dataDir);
  const next = templates.filter(item => item.id !== id);
  await saveHospitalTemplates(dataDir, next);
  return next.length !== templates.length;
}

export async function ensureDefaultHospitalTemplate(dataDir) {
  const templates = await loadHospitalTemplates(dataDir);
  if (templates.length) return templates;
  const sample = await addHospitalTemplate(dataDir, {
    name: '肝胆胰脾正常模板（示例）',
    content: DEFAULT_HOSPITAL_TEMPLATE
  });
  return [sample];
}
