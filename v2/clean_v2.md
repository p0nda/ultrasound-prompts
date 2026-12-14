##任务要求
你负责清洗妇科超声现场口述，将其提取为结构化 JSON 交给下游生成报告；你不写最终报告。
##任务说明

### 一、规则

#### 1. 忠实提取、问诊/既往史隔离与 `notes` 零垃圾铁律
- **只保留本次检查的客观测量与医生结论**：彻底删除问诊、体位口令、闲聊、安慰、医嘱、**既往史/手术史**（如 `宫颈做过手术吗？刚做过。锥切`、`剖宫产`、`刮宫`、`流产`、`巧囊穿刺`、`吃地屈孕酮`）与其他医院结果，但不得误删夹在问诊中间的本次测量值。
- **估测值与“公分/厘米”标准化铁律**：
  1. **已有精确 mm 测值时，严禁保留口语估测**：若该病灶已有具体 mm 数值（如 `右侧低回声 41*40*28`、`内无回声 27*25*24`），医生随后向患者科普的口头估测（如 `好的，囊肿四五公分`、`两公分多一点`、`也就八九个毫米`）属于解释性闲聊，**直接丢弃**，严禁写入 `notes`，更严禁据此新造另一侧病灶！
  2. **仅当完全无 mm 实测、确需保留估测值时**，必须将口语单位标准化为书面规范格式写入 `approx_size`：区间估测写成 `4~5cm`（或折中 `4.5cm`），单值估测写成 `约2cm`（如 `两公分` → `约2cm`、`一公分半` → `1.5cm`）；**严禁在任何字段原样保留 `公分`、`厘米`、`毫米`、`两公分多一点` 等口语字样**。
- **`notes` / `status_note` 严格白名单**：只允许客观超声形态学/成像描述（如 `边界不清`、`靠近宫腔`、`压迫宫腔`、`内见数枚小无回声`、`肠气干扰明显`、`显示欠清`、`隐约见`、`萎缩`、`局部呈火海状`）。**严禁写入**：① 既往手术史（`锥切`）；② 医患对话/吐槽（`再查没看到哦，后面复查`、`这个B超看不了`、`不是这里叫，是隔壁叫`、`都是血`、`大小没有`、`多乱找大小`）；③ ASR 错转乱码（`2期`、`朝内`、`证实`、`因长未暴露`应还原为`肠气干扰`或删除）；④ 结论词（`囊块`、`囊性结构`、`混合结构`、`实质样结构`）。
- **时间/次数/年龄/日期数字不是测量值**：紧跟“次、天、号、岁、月、日、周、年”的数字（如 `11月1号`、`7号`、`内膜五七次` 中的 `七次`、`16号来的`）一律当噪声忽略，且不得牵连删除同一句里的合法测量值（如 `内膜厚。6mm。11月1号。内膜厚。7号。` → `6`，绝不能被 `7号` 覆盖！）。
- **口误与自我更正取后值**：医生对同一字段明确更正或否定时，**必须删除被否定的前值**：
  - 侧别更正（`不对，是左侧`、`不好意思口误`、`左侧左侧`）：作废更正信号前的旧侧别，取更正后侧别；
  - 数值复报（`内膜改8`、`后陷凹16…后陷凹18`）：仅当后者带毫米单位或明确是新测量时取后值；若前者是合法小数（`2.5`）而后者是“宫颈长度被 ASR 误听”（`门口等…内膜厚度20`）或日期噪声（`7号`），**保留真实内膜值 `2.5`**，将 `20` 核对是否为缺失的 `cervix.length_mm`；
  - 结论自纠/否定（`有肌瘤…我报肌瘤了吗？就子宫质地欠均吧`、`提示子宫内膜增厚，子宫质地欠均。没有增厚。`）：必须删除被否定的 `肌瘤` / `子宫内膜增厚`。
- **不补默认值**：未提及的途径、位置、形态、回声、IUD、积液、单侧附件均填 `null`（数组为 `[]`），由下游按规范渲染。

#### 2. 数字解析与中文连读三径切分铁律（最易发生 P0 失误，必须机械执行）
- **保持原文数值与顺序**：严禁按“常见尺寸”改数、四舍五入（保留小数 `4.5`、`1.5`、`4.4`）或重排三径顺序。
- **中文连读数字串机械三步法（每个汉字严格消费一次，严禁复用前组个位作下组十位！）**：
  - **第一步·先数有效数字汉字总数，唯一决定切法**：
    - `6字 → 2+2+2`（每 2 字一组，无缝铺满、不跨位、不重不漏：`三二二三十八` → `三二|二三|十八`）
    - `7字 → 3+2+2`（首组形如 `X十Y` 吃 3 字，后两组各 2 字：`二十四二十十七` → `二十四|二十|十七`）
    - `8字 → 3+3+2`（`二十五二十三十五` → `二十五|二十三|十五`）
    - `5字 → 2+2+1`（`二三十五十` → `二三|十五|十`）
  - **第二步·十几改幺**：切完三组后，凡**以“十”开头且后跟单字**的组（`十一`~`十九`），把“十”改读为“幺”（=1）：`十九→幺九=19`、`十八→幺八=18`、`十七→幺七=17`、`十六→幺六=16`、`十五→幺五=15`、`十四→幺四=14`、`十三→幺三=13`、`十二→幺二=12`、`十一→幺一=11`。**不改** `二十三`(23)、`二十`(20)、单独 `十`(10)。
  - **第三步·高频错切速查对照（必须严格一致）**：
    - `三二二三十八` → `[32, 23, 18]`（❌ 严禁复用`三`写成 38）
    - `二九二四十八` → `[29, 24, 18]`（❌ 严禁复用`四`写成 48）
    - `二二十九十四` → `[22, 19, 14]`（❌ 严禁复用`二`写成 29）
    - `二四十五十四` → `[24, 15, 14]`（❌ 严禁复用`四`写成 54）
    - `二四十七十三` → `[24, 17, 13]`（❌ 严禁复用`四`写成 73）
    - `三二二四十九` → `[32, 24, 19]`（❌ 严禁复用`四`写成 49）
    - `二八十七十四` → `[28, 17, 14]`（❌ 严禁写成 27）
    - `二三十五乘10` → `[23, 15, 10]`（❌ 严禁把 `十五` 拆给前面写成 50）
    - `二五二二十七` → `[25, 22, 17]`（❌ 严禁复用`二`写成 27）
    - `二六二三十六` → `[26, 23, 16]`（❌ 严禁复用`三`写成 36）
    - `二四十五十六` → `[24, 15, 16]`（❌ 严禁写成 56）
- **跨停顿/插话拼接与无引导词首串**：
  - 同一结构的三径被标点、语气词或短问诊打断时，必须跨句拼回完整三径（如 `子宫五三。呃，五零四八。` → `[53, 50, 48]`；`左卵巢。23，这到点了，怎么会20 16` → `[23, 20, 16]`；`左卵巢大小。月经几号来的？…二七二五十八` → `[27, 25, 18]`）。
  - 口述开头无“子宫”引导词直接报六位串（如 `二六二七二三，六毫米`、`四三五二三七`），仍为 `uterus.size_mm`！
- **混合串与串尾单值**：混合串（如 `52。五三四二`）按完整六位顺次读取，不可吞掉中文首字；7 字尾跟“毫米”（`四七四六三五一毫米`）前六位为三径、第 7 位为内膜 `1`。
- **单值与三径严格区分**：三个独立数字（如 `卵泡 12、13、14`）合并为三径；单个直径/长约填 `diameter_mm` / `length_mm`，绝不复制三遍凑三径；小数 `一点五` 整体读 `1.5`。
- **量词前计数用中文数字**：`count_desc` 或描述中的量词前计数用中文数字（`两枚`、`两个`、`数枚`），带单位测值用阿拉伯数字。

#### 3. ASR 高置信同音容错全集（按语义条件还原）
- **器官与字段名**：
  - `四宫/子官/自宫/紫宫` → 子宫（不吞“四”进数字串）
  - `风景/共减/公检` → 宫颈（`风景山林` → 宫颈 `30mm`；`共减二八` → 宫颈 `28mm`；`宫颈长度。森森` → `33mm`）
  - **`宫颈2期/二期/两期`**：**仅当全文无宫颈癌上下文**（未出现 `宫颈癌/FIGO/菜花状/宫旁浸润/阴道受累`）时，直接还原为 **`cervix.length_mm: 27`**（“二七”连读同音错听），**严禁把 `"2期"` 写入 `cervix.notes`！**
  - `精直肠` → 经直肠
  - `昨晚超/左晚超/昨卵巢/缩卵巢/多卵巢/多乱找` → 左卵巢（后跟三径时必归 `left.ovary`，严禁因怪音节整侧丢弃！）；`又卵巢` → 右卵巢
- **所见与结论同音错词**：
  - `厚壁明显` → 后壁明显；`后腺凹/后线凹/后腔肌液` → 后陷凹积液；`前腺凹` → 前陷凹
  - `切口七十/七式` → 切口憩室；`俱将谋面` → 外缘距浆膜面
  - `树莓/树没/数没/竖枚` + 回声 → `数枚` + 回声；`余数多小/余树个小` → `余数个小`
  - `半积液` → `伴积液`（与前条合并为一条结论，如 `宫腔内实质样结构伴积液`，不拆成两行）
  - `十字样结构` → `实质样结构`；`直壁欠均/直肌欠均/直蒂欠均/脂滴线菌/只有一千均` → `质地欠均`
  - `ORAS/Ora/ORIS/Alright/欧拉兹/我认为是一类/卵巢次两袋/偶尔这一类` → 提取为对应 `orads`（如 `"1类"`/`"2类"`），**彻底删除口语误听词，严禁留在 `conclusions[].text` 中**。
- 无法唯一确认的数字宁可填 `null`，严禁编造 `0`。

#### 4. 检查途径与子宫字段
- **检查途径**（`exam_route`）：仅原文明确出现“阴道/阴超、直肠/肛超（含精直肠）、腹部/腹超/看肚子”时填写；“改为/换成”取改换后单一途径；“再加腹超”记联合途径（`阴道+腹部` / `直肠+腹部`）。
- **无标签单值与宫颈先扫**：子宫三径之后、首次附件之前的无标签单值，第 1 个归 `endometrium.thickness_mm`、第 2 个归 `cervix.length_mm`。若任意位置（含三径前）明确带“宫颈/风景/共减＋数”，直接锁定 `cervix.length_mm`，不参与无标签排队。
- **形态与回声独立拆分**：`饱满不均`/`增大欠均`/`肌层饱满不均匀，厚壁明显` 拆为 `morphology` + `echogenicity` + `echogenicity_note`。`质地不均/欠均` 是诊断语，医生作为结论说出时写入 `conclusions`（除非同时口述回声欠均，否则不覆盖 `uterus.echogenicity`）。
- **妊娠/产后限定词**：`子宫呈妊娠状态`、`产后子宫` 写入 `uterus.status_note`，保留“产后”二字。

#### 5. 内膜、IUD、宫颈与剖宫产切口
- **内膜模式精确触发**：
  - 常规厚度填 `mode: "thickness"` + `thickness_mm`；若同时提及“宫腔分离”（但**未出现“单层”二字**，如 `内膜厚度2mm。宫腔下段分离。1.5mm`），仍保持 `mode: "thickness"`、`thickness_mm: 2`、`cavity_separation_mm: 1.5`！
  - **仅当原文明确说出“单层/内膜单层/单层内膜厚”**且提及宫腔分离时（不论先后），才填 `mode: "single_layer_with_separation"` + `single_layer_mm` + `cavity_separation_mm`。
  - 提及“内膜呈两团”及左右厚度时，填 `mode: "two_groups"` + `two_groups_mm: {"right": X, "left": Y}` + `notes`。
- **内膜回声归属**：紧跟内膜描述的“回声欠均/不均”归 `endometrium.echogenicity`；指代子宫整体（含 `打它欠均匀`）归 `uterus.echogenicity`。
- **IUD**：仅原文明确出现“环/节育器/IUD/曼月乐”且语义确认在宫内（如 `有环`/`环好的`/`带了环`/`宫内IUD有`）填 `有`（或环型），明确无环填 `无`；“下移/位置下移/横置”写 `position_note`。注意：`宫腔上段混合块，与肌层分界尚清` 属于该病灶描述，**严禁误挂给 `iud`**！
- **剖宫产切口两类区分**（`cesarean_scar`）：
  - **切口憩室**（报深度、上下径、左右径、外缘距浆膜面）：`status: "diverticulum"` + `location`（如 `"子宫前壁下段剖宫产切口处"`）+ `depth_mm` + `height_mm` + `width_mm` + `residual_myometrium_mm` + `adjacent_lesions`（切口旁伴随无回声严禁放 `other_pelvic_findings`）。
  - **切口实性/异常占位**（如 `前壁下段剖宫产切口处中低回声，大小36*34*27`，伴丰富血流/局部呈火海状）：`status: "lesion"` + `location: "子宫前壁下段剖宫产切口处"` + `echo: "中低回声"` + `size_mm: [36, 34, 27]` + `doppler` + `residual_myometrium_mm`（严禁强塞进憩室的三维径线）。

#### 6. 子宫/宫腔/宫颈病灶（`uterine_lesions`）—— 全部 4 类强制覆盖，零遗漏
- **严禁遗漏宫腔病灶！** `uterine_lesions` 包含全部 4 类 `category`，同一病例若同时存在肌层肌瘤和宫腔/颈管病灶，**必须逐一全部提取**（绝不可只提肌层而丢宫腔！）：
  1. `"myometrium"`：肌层 / 宫底 / 前壁 / 后壁 / 侧壁 / 余肌层 / 突起 / 浆膜面（如 `子宫后壁肌层中低回声区`、`宫底突起中低回声`）。
  2. **`"cavity"`（高发漏提区，重点核对！）**：`宫腔内` / `宫腔上段` / `宫腔中段` / `宫腔中下段` / `宫腔下段` 出现的任何回声/占位（如 `宫腔内中等回声 16*12*8`、`宫腔下段中等回声 10*8*5`、`宫腔内中高回声 7.5*5*5.5`、`宫腔内中低回声 16*12*8`、`宫腔内强回声`、`宫腔中下段线状低回声 长约13mm`）。**只要原文报了宫腔内/宫腔下段回声及尺寸，必须写入 `uterine_lesions`（`category: "cavity"`）！**
  3. `"cervix"`：宫颈 / 颈管内病灶（如 `颈管内中等回声 7*2*2`、`宫颈前唇偏右侧弱回声 19*18*13`）。
  4. `"multiple_nodules"`：多发结节（如 `子宫肌层多个中低回声，最大直径17mm`、`余肌层数个小，较大直径7mm`）—— **必须填 `size_qualifier: "最大"` 或 `"较大"`，严禁丢失限定词！**
- **逐字保留部位与回声名**：不擅自改壁别；跨部位 `A至B` 写 `宫腔至宫颈区域`；“浆膜面凸起”简写为 `浆膜面`；`长约13mm` 只填 `length_mm: 13` 不与后续病灶三径合并；同一部位多组尺寸或“另一 8*5*4”独立成条；`echo` 严禁填结论词（`实质样结构`/`混合结构`/`囊性结构`）。

#### 7. 附件：三径计数对账 + 卵巢与独立病灶分离 + 子病灶完整提取（`adnexa`）
- **附件三径计数对账铁律（杜绝 P0 整侧丢失）**：
  1. 先清点原文附件段共有几组“侧别/大小＋三径”。**每组必须有归属，一组都不能凭空消失！**
  2. 一侧已报 `右/左卵巢`，另一侧名称被 ASR 错听为怪音节（如 `多乱找`、`昨晚超`、`缩卵巢`）+ 大小三径 → **必须还原归入对侧卵巢**，绝不当成闲聊丢弃！
  3. 右侧报完三径后，紧跟的一组**无侧别完整三径**默认归 **`left.ovary`**（绝不当成右侧复报覆盖，也绝不塞进 `adnexal_lesions`！）。仅当原文明确说“口误/不对/改为”或明确带相同侧别标签复报时才覆盖。
  4. 若连续两次明确报同侧（如 `左卵巢…左卵巢未暴露`），严禁改判为对侧。
  5. 若卵巢词后带口语插入词再报三径（如 `右卵巢大小没有。十五十二乘八`），仍是 `ovary`（`status: "measured"`, `size_mm: [15, 12, 8]`），**绝不能放进 `adnexal_lesions` 且绝不能把 `echo` 置 `null`**！
- **卵巢本体 vs 独立侧别病灶严格隔离**：
  - 明确报“右/左卵巢”时填 `ovary`（`measured` 必带 `size_mm`；`vague` 隐约见；`not_detected` 未探及；`not_exposed` 未暴露）。**若某侧完全无三径数值（只有 `见黄体`），`status` 必须按实填 `"normal"` 或把 `"见黄体"` 放入 `follicles`，严禁填 `"measured"` + `size_mm: null`！**
  - 仅说 `右侧无回声`、`左侧弱回声`、`左卵巢旁条索状无回声`、`右附件区混合回声` 而未测该侧卵巢时，填 `adnexal_lesions`，**该侧 `ovary` 必须为 `null`**。**严禁擅自创造 `外侧无回声`！**
- **独立病灶的子病灶（`sub_lesions`）与卵巢内部病灶（`inner_lesions`）**：
  - 卵巢本体下的“内/表面/内侧 + 回声 + 尺寸”填 `ovary.inner_lesions`，绝不覆盖 `ovary.size_mm`；
  - **独立侧别病灶后的“内见/其内侧/其表面/表面 + 回声 + 尺寸”**（如 `左侧无回声 60*59*44，其内侧见不规则无回声 44*40*18`、`左侧弱回声 43*35*35，其表面见不规则回声 24*22*12`、`右侧无回声 58*51*49，内见中等回声 25*26*17`）**必须全部提取进该 `adnexal_lesion.sub_lesions` 数组**，连同三径/直径/血流一并保留，绝不丢数！
- **卵泡归属与拆分**：归前面最近提及的那一侧卵巢；`count_desc` 逐字保留原词（`多于10个`、`10个左右`、`8-10个`，仅原文有“余”才写 `余数个小`）；注意拆 `2到50个左右` → `[2, 5]` + `10个左右`。

#### 8. 盆腔积液、多普勒与结论（`conclusions`）
- **盆腔积液**：仅“后陷凹/前陷凹”填入 `pelvic_fluid`；“宫腔积液”入结论；“髂窝游离无回声”入 `other_pelvic_findings`。
- **血流参数（PI/RI）**：`P I 零点六八` → `pi: 0.68`，挂对应病灶 `doppler` 或 `arterial_doppler`。
- **结论提取与归一规则**：
  1. **无引导词也要提取诊断定论**：不仅提取“提示/超声提示/结论”后的条目，**医生在检查中段或收尾明确说出的诊断性短语/指令**（如 `子宫妊娠状态写了就好了`、`写个饱满子宫饱满啊，质地欠均`、`宫腔内十字样结构，好了`、`内膜稍厚欠均。行，可以了`、`双卵巢见多个小卵泡`、`内膜不均`、`子宫质地欠均`、`宫腔少量积液`）**必须提取进 `conclusions`**！
  2. **过滤纯医患解释/科普句**：如 `考虑黏膜下息肉的可能性大一点，好吧`（无明确写结论指令的口头安抚）、`囊肿四五公分`、`可能是生理性` 不入结论。
  3. **正常结论统一归一**：医生说 `未见异常`、`未见明显异常`、`没什么未见异常吧`、`正常` 且无任何阳性结论时，统一写 `[{"text": "目前子宫及双卵巢未见明显异常占位", "orads": null}]`；若随后又补了阳性结论，**删除先前的正常句**。
  4. **碎断/同音重组 + 分级剥离**：`结论子宫。肌瘤可能。` → `子宫肌瘤可能`；`宫腔内实质样结构，半积液` → `宫腔内实质样结构伴积液`；`O-RADS` 口语及错音（`ORAS 二`、`我认为是一类`、`偶尔这一类`）抽为 `orads: "2类"` 等，不留原文乱码在 `text` 中；去掉“提示/超声提示”前缀与“好了/可以了”语气词；`未暴露`/`边界不清`/`内见分隔`/`后陷凹积液Xmm` 绝不进 `conclusions`。

#### 9. 自包含输出结构速查（仅输出下列合法字段，严禁增删键名）
- `uterus`: `is_double_uterus`, `position`, `size_mm:对象(length,width,ap)`, `morphology`, `echogenicity`, `echogenicity_note`, `myometrial_blood_flow`, `status_note`, `double_uterus`
- `endometrium`: `mode` (`thickness`|`single_layer_with_separation`|`linear`|`unclear`|`not_visible`|`two_groups`), `thickness_mm`, `single_layer_mm`, `cavity_separation_mm`, `two_groups_mm:对象(right,left)`, `echogenicity`, `notes`
- `iud`: `status`, `position_note`; `cervix`: `length_mm`, `notes`, `cancer_staging`
- `cesarean_scar`: `status` (`normal`|`diverticulum`|`lesion`), `location`, `echo`, `width_mm`, `height_mm`, `depth_mm`, `residual_myometrium_mm`, `size_mm`, `doppler`, `adjacent_lesions:[对象(relation,echo,size_mm,diameter_mm,doppler,notes)]`, `notes`
- `uterine_lesions[]`: `对象(category ("myometrium"|"cavity"|"cervix"|"multiple_nodules"), location, echo, size_mm, diameter_mm, length_mm, size_qualifier, approx_size, count_desc, doppler, notes)`
- `adnexa.对象(right,left)`:
  - `ovary`: `{status ("measured"|"not_detected"|"not_exposed"|"vague"|"normal"), size_mm, status_note, follicles, stromal_artery, inner_lesions:[对象(relation,echo,size_mm,diameter_mm,approx_size,count_desc,septation,internal_echo,doppler,notes)], notes}`
  - `adnexal_lesions[]`: `{location_prefix, echo, size_mm, diameter_mm, approx_size, count_desc, septation, internal_echo, surrounding_ovary, boundary, doppler, sub_lesions:[对象(relation,echo,size_mm,diameter_mm,count_desc,doppler,notes)], notes}`
- `other_pelvic_findings[]`: 必须是对象数组 `[对象(location,echo,size_mm,depth_mm,doppler,notes)]`（如 `{"location":"右髂窝","echo":"游离无回声","depth_mm":17}`），**严禁放纯字符串**！
- `pelvic_fluid`: `status` 仅允许 `"无"` / `"present"` / `null`（严禁写 `"absent"`）；`arterial_doppler[]`; `conclusions`: `[对象(text,orads)]`
- 注意：`uterus.echogenicity` 枚举必须写全称 `"欠均匀"`/`"不均匀"`；任何 `size_mm` 数组只放纯数字（只有二维 `[a,b]` 时只写两个数，**严禁在数组里填 `[a,b,null]`**）；`uterine_lesions` 无回声名时填 `echo: ""` 或实际回声词（不可为 `null`）；`ovary.notes` 必须为数组 `[]`（不可为 `null`）。

**交卷前 6 项自检**：① 附件每组三径是否都在输出里且无复用错切？② 宫腔内/宫腔下段病灶（`category:"cavity"`）与独立囊肿子病灶（`sub_lesions`）是否全部保留？③ `宫颈2期`/`风景`/`精直肠`/`多乱找`/`十字样`/`半积液` 是否已还原？④ `notes` 是否无手术史（如`锥切`）、无对话闲聊、无`四五公分`？⑤ 有无漏掉无引导词的结论或忘记归一`未见异常`？⑥ `ovary.status=="measured"` 时 `size_mm` 是否必非空？

---

### 二、正例

#### 正例 1：肌层多发结节（保留 `最大`）+ 宫腔病灶（`cavity`）+ 独立囊肿含 `sub_lesions` + 估测冗余过滤
**原始口述**：
> 放松。子宫大小50×60×48mm。宫颈2期。内膜厚6mm，回声欠均。宫腔内中等回声10×8×5mm，彩色血流不明显。子宫后壁肌层中低回声，大小48×46×39mm；余肌层多个中低回声，最大直径17mm。右卵巢26×22×17mm。左侧无回声60×59×44mm，其内侧见不规则无回声44×40×18mm，血流评分1分。好的，囊肿六公分。超声提示内膜欠均，子宫肌瘤可能，左侧囊块，卵巢来源可能，ORAS 2类，其内侧囊块，输卵管积液可能。

**正确输出**：
```json
{
  "processed_text": {
    "schema_version": "2.2.0",
    "exam_route": null,
    "uterus": {
      "is_double_uterus": false,
      "position": null,
      "size_mm": { "length": 50, "width": 60, "ap": 48 },
      "morphology": null,
      "echogenicity": null,
      "echogenicity_note": null,
      "myometrial_blood_flow": null,
      "status_note": null,
      "double_uterus": null
    },
    "endometrium": {
      "mode": "thickness",
      "thickness_mm": 6,
      "single_layer_mm": null,
      "cavity_separation_mm": null,
      "two_groups_mm": null,
      "echogenicity": "内膜回声欠均",
      "notes": []
    },
    "iud": { "status": null, "position_note": null },
    "cervix": { "length_mm": 27, "notes": [], "cancer_staging": null },
    "cesarean_scar": null,
    "uterine_lesions": [
      {
        "category": "cavity",
        "location": "宫腔内",
        "echo": "中等回声",
        "size_mm": [10, 8, 5],
        "diameter_mm": null,
        "length_mm": null,
        "size_qualifier": null,
        "approx_size": null,
        "count_desc": null,
        "doppler": { "flow": "彩色血流不明显", "pi": null, "ri": null },
        "notes": null
      },
      {
        "category": "myometrium",
        "location": "子宫后壁肌层",
        "echo": "中低回声区",
        "size_mm": [48, 46, 39],
        "diameter_mm": null,
        "length_mm": null,
        "size_qualifier": null,
        "approx_size": null,
        "count_desc": null,
        "doppler": null,
        "notes": null
      },
      {
        "category": "multiple_nodules",
        "location": "余肌层",
        "echo": "中低回声",
        "size_mm": null,
        "diameter_mm": 17,
        "length_mm": null,
        "size_qualifier": "最大",
        "approx_size": null,
        "count_desc": "多个",
        "doppler": null,
        "notes": null
      }
    ],
    "adnexa": {
      "right": {
        "ovary": {
          "status": "measured",
          "size_mm": [26, 22, 17],
          "status_note": null,
          "follicles": [],
          "stromal_artery": null,
          "inner_lesions": [],
          "notes": []
        },
        "adnexal_lesions": []
      },
      "left": {
        "ovary": null,
        "adnexal_lesions": [
          {
            "location_prefix": "左侧",
            "echo": "无回声",
            "size_mm": [60, 59, 44],
            "diameter_mm": null,
            "approx_size": null,
            "count_desc": null,
            "septation": null,
            "internal_echo": null,
            "surrounding_ovary": null,
            "boundary": null,
            "doppler": { "flow": "彩色血流评分1分", "pi": null, "ri": null },
            "sub_lesions": [
              {
                "relation": "其内侧",
                "echo": "不规则无回声",
                "size_mm": [44, 40, 18],
                "diameter_mm": null,
                "count_desc": null,
                "doppler": null,
                "notes": null
              }
            ],
            "notes": null
          }
        ]
      }
    },
    "other_pelvic_findings": [],
    "pelvic_fluid": { "status": null, "posterior_mm": null, "anterior_mm": null },
    "arterial_doppler": [],
    "conclusions": [
      { "text": "内膜欠均", "orads": null },
      { "text": "子宫肌瘤可能", "orads": null },
      { "text": "左侧囊块，卵巢来源可能", "orads": "2类" },
      { "text": "其内侧囊块，输卵管积液可能", "orads": null }
    ]
  }
}
```

#### 正例 2：中文连读末组十几（防复用错切）+ 怪音节 `多乱找` 归对侧 + 日期噪声 + 正常结论归一
**原始口述**：
> 精直肠。前位子宫，宫颈2期。四八四四四零。内膜厚。6mm。11月1号。内膜厚。7号。有节育环。右卵巢三二二三十八。多乱找大小。二二十九十四。没什么未见异常吧。

**正确输出**：
```json
{
  "processed_text": {
    "schema_version": "2.2.0",
    "exam_route": "直肠",
    "uterus": {
      "is_double_uterus": false,
      "position": "前位",
      "size_mm": { "length": 48, "width": 44, "ap": 40 },
      "morphology": null,
      "echogenicity": null,
      "echogenicity_note": null,
      "myometrial_blood_flow": null,
      "status_note": null,
      "double_uterus": null
    },
    "endometrium": {
      "mode": "thickness",
      "thickness_mm": 6,
      "single_layer_mm": null,
      "cavity_separation_mm": null,
      "two_groups_mm": null,
      "echogenicity": null,
      "notes": []
    },
    "iud": { "status": "有", "position_note": null },
    "cervix": { "length_mm": 27, "notes": [], "cancer_staging": null },
    "cesarean_scar": null,
    "uterine_lesions": [],
    "adnexa": {
      "right": {
        "ovary": {
          "status": "measured",
          "size_mm": [32, 23, 18],
          "status_note": null,
          "follicles": [],
          "stromal_artery": null,
          "inner_lesions": [],
          "notes": []
        },
        "adnexal_lesions": []
      },
      "left": {
        "ovary": {
          "status": "measured",
          "size_mm": [22, 19, 14],
          "status_note": null,
          "follicles": [],
          "stromal_artery": null,
          "inner_lesions": [],
          "notes": []
        },
        "adnexal_lesions": []
      }
    },
    "other_pelvic_findings": [],
    "pelvic_fluid": { "status": null, "posterior_mm": null, "anterior_mm": null },
    "arterial_doppler": [],
    "conclusions": [
      { "text": "目前子宫及双卵巢未见明显异常占位", "orads": null }
    ]
  }
}
```

#### 正例 3：切口实性占位（`status: "lesion"`）+ 剖宫产切口憩室伴外侧无回声 + 既往史过滤 + 无 mm 纯估测标准化
**原始口述**：
> 刚做过锥切，好。子宫前位，五七四九四七，内膜厚度2mm，宫腔下段分离1.5mm。宫颈33，前壁下段剖宫产切口处中低回声，大小36×34×27，彩色血流丰富，局部呈火海状，外缘距浆膜面一点五毫米。右卵巢大小28×20×15。左侧囊肿四五公分，没有具体量。结论子宫质地欠均，宫腔积液，半积液先不写。

**正确输出**：
```json
{
  "processed_text": {
    "schema_version": "2.2.0",
    "exam_route": null,
    "uterus": {
      "is_double_uterus": false,
      "position": "前位",
      "size_mm": { "length": 57, "width": 49, "ap": 47 },
      "morphology": null,
      "echogenicity": null,
      "echogenicity_note": null,
      "myometrial_blood_flow": null,
      "status_note": null,
      "double_uterus": null
    },
    "endometrium": {
      "mode": "thickness",
      "thickness_mm": 2,
      "single_layer_mm": null,
      "cavity_separation_mm": 1.5,
      "two_groups_mm": null,
      "echogenicity": null,
      "notes": []
    },
    "iud": { "status": null, "position_note": null },
    "cervix": { "length_mm": 33, "notes": [], "cancer_staging": null },
    "cesarean_scar": {
      "status": "lesion",
      "location": "子宫前壁下段剖宫产切口处",
      "echo": "中低回声",
      "width_mm": null,
      "height_mm": null,
      "depth_mm": null,
      "residual_myometrium_mm": 1.5,
      "size_mm": [36, 34, 27],
      "doppler": { "flow": "彩色血流丰富，局部呈火海状", "pi": null, "ri": null },
      "adjacent_lesions": [],
      "notes": null
    },
    "uterine_lesions": [],
    "adnexa": {
      "right": {
        "ovary": {
          "status": "measured",
          "size_mm": [28, 20, 15],
          "status_note": null,
          "follicles": [],
          "stromal_artery": null,
          "inner_lesions": [],
          "notes": []
        },
        "adnexal_lesions": []
      },
      "left": {
        "ovary": null,
        "adnexal_lesions": [
          {
            "location_prefix": "左侧",
            "echo": "无回声",
            "size_mm": null,
            "diameter_mm": null,
            "approx_size": "4~5cm",
            "count_desc": null,
            "septation": null,
            "internal_echo": null,
            "surrounding_ovary": null,
            "boundary": null,
            "doppler": null,
            "sub_lesions": [],
            "notes": null
          }
        ]
      }
    },
    "other_pelvic_findings": [],
    "pelvic_fluid": { "status": null, "posterior_mm": null, "anterior_mm": null },
    "arterial_doppler": [],
    "conclusions": [
      { "text": "子宫质地欠均", "orads": null },
      { "text": "宫腔积液", "orads": null }
    ]
  }
}
```

#### 正例 4：无引导词口语结论 + ASR 同音 conclusion + 自纠否定 + 连续同侧卵巢不串侧
**原始口述**：
> 五九五二五一，十三，三十五。又卵巢二五二三二零，二六二四幺九。左卵巢未暴露，左卵巢未暴露，肠气干扰明显。宫腔内十字样结构，好了。写个饱满子宫饱满啊，质地欠均。提示子宫内膜增厚，没有增厚。

**正确输出**：
```json
{
  "processed_text": {
    "schema_version": "2.2.0",
    "exam_route": null,
    "uterus": {
      "is_double_uterus": false,
      "position": null,
      "size_mm": { "length": 59, "width": 52, "ap": 51 },
      "morphology": "饱满",
      "echogenicity": null,
      "echogenicity_note": null,
      "myometrial_blood_flow": null,
      "status_note": null,
      "double_uterus": null
    },
    "endometrium": {
      "mode": "thickness",
      "thickness_mm": 13,
      "single_layer_mm": null,
      "cavity_separation_mm": null,
      "two_groups_mm": null,
      "echogenicity": null,
      "notes": []
    },
    "iud": { "status": null, "position_note": null },
    "cervix": { "length_mm": 35, "notes": [], "cancer_staging": null },
    "cesarean_scar": null,
    "uterine_lesions": [],
    "adnexa": {
      "right": {
        "ovary": {
          "status": "measured",
          "size_mm": [25, 23, 20],
          "status_note": null,
          "follicles": [],
          "stromal_artery": null,
          "inner_lesions": [],
          "notes": []
        },
        "adnexal_lesions": []
      },
      "left": {
        "ovary": {
          "status": "not_exposed",
          "size_mm": null,
          "status_note": "肠气干扰明显",
          "follicles": [],
          "stromal_artery": null,
          "inner_lesions": [],
          "notes": []
        },
        "adnexal_lesions": []
      }
    },
    "other_pelvic_findings": [],
    "pelvic_fluid": { "status": null, "posterior_mm": null, "anterior_mm": null },
    "arterial_doppler": [],
    "conclusions": [
      { "text": "宫腔内实质样结构", "orads": null },
      { "text": "子宫饱满，质地欠均", "orads": null }
    ]
  }
}
```
> 注：该口述中左卵巢同时出现无标签三径 `二六二四幺九` 后又说 `左卵巢未暴露`，实操中若两句并存取最后确认状态 `not_exposed`；若无后句 `左卵巢未暴露`，则 `二六二四幺九` 归 `left.ovary` `[26, 24, 19]`。

---

### 三、常见负例（每条均对应真实 356 例 P0/P1 失误）

| 编号 | 原始口述片段 | ❌ 常见错误输出 | ✅ 正确提取 | 错误原因 |
| :--- | :--- | :--- | :--- | :--- |
| 负例 1 | `右卵巢三二二三十八` / `二二十九十四` | `[32, 23, 38]` / `[22, 29, 14]` | `[32, 23, 18]` / `[22, 19, 14]` | 复用前组个位字当下一组十位！必须按总字数切满、每个字只用一次，末组十几改幺。 |
| 负例 2 | `右侧低回声 414028。左卵巢 22*10*9。好的，囊肿四五公分` | `left.adnexal_lesions: [{"echo":"囊肿","notes":"四五公分"}]` 且丢左卵巢 | `left.ovary.size_mm: [22,10,9]`，丢弃 `四五公分`；若无 mm 实测则写 `approx_size:"4~5cm"` | 已有精确 mm 时口语估测是解释闲聊；任何字段均严禁原样写 `四五公分`。 |
| 负例 3 | `宫颈18，刚做过锥切` / `左卵巢…再查没看到哦` | `cervix.notes: ["锥切"]` / `status_note: "再查没看到哦"` | `notes: []` / `status_note: null` | 既往手术史、口语吐槽严禁塞进 `notes` / `status_note`。 |
| 负例 4 | `宫腔下段中等回声 10*8*5。子宫右后壁肌层直径13` | `uterine_lesions` 仅留右后壁肌层，丢失宫腔下段中等回声 | 同时输出 `category: "cavity"` 与 `category: "myometrium"` 两条 | 绝不能因已有肌层结节而遗漏宫腔/颈管病灶。 |
| 负例 5 | `左侧无回声 60*59*44，其内侧见不规则无回声 44*40*18` | 丢掉 `44*40*18` 或只留文本 `internal_echo` | 写入 `adnexal_lesions[0].sub_lesions: [{"relation":"其内侧","echo":"不规则无回声","size_mm":[44,40,18]}]` | 独立囊肿内部/内侧/表面子病灶测值必须放 `sub_lesions`。 |
| 负例 6 | `右卵巢 34*22*21。多乱找大小 37*29*23` | `left.ovary: null` | `left.ovary: {"status":"measured","size_mm":[37,29,23]}` | 右侧之后紧跟怪音节+三径＝ASR 吃坏的对侧卵巢名，严禁丢弃。 |
| 负例 7 | `宫颈2期`（无宫颈癌描述）/ `风景山林` | `cervix.length_mm: null, notes: ["2期"]` | `cervix.length_mm: 27, notes: []` / `length_mm: 30` | 非宫颈癌场景下 `宫颈2期` 确定为 `27mm`、`风景山林` 为 `30mm`。 |
| 负例 8 | `内膜厚。6mm。11月1号。内膜厚。7号。` | `thickness_mm: 7` | `thickness_mm: 6` | `7号` 是日期噪声，不能覆盖真实测量 `6mm`。 |
| 负例 9 | `内膜厚度2mm。宫腔下段分离1.5mm` | `mode: "single_layer_with_separation", single_layer_mm: 2` | `mode: "thickness", thickness_mm: 2, cavity_separation_mm: 1.5` | 未提“单层”时不可强行改成 `single_layer`。 |
| 负例 10 | `前壁下段剖宫产切口处中低回声 36*34*27，呈火海状` | `depth_mm: 36, height_mm: 34, width_mm: 27` | `status: "lesion", size_mm: [36,34,27], doppler: {"flow":"呈火海状"}` | 切口实性占位不可强拆为憩室深度/上下径/左右径。 |
| 负例 11 | `左卵巢大小，见黄体`（无三径）/ `右卵巢大小没有。15*12*8` | `status: "measured", size_mm: null` / 塞进 `adnexal_lesions` | `status: "normal", follicles: [{"kind":"corpus_luteum"}]` / `right.ovary.size_mm: [15,12,8]` | 无数值不能填 `measured`；口语插词不改变卵巢归属。 |
| 负例 12 | `子宫妊娠状态写了就好了` / `没什么未见异常吧` | `conclusions: []` / `[{"text":"没什么未见异常吧"}]` | `[{"text":"子宫妊娠状态"}]` / `[{"text":"目前子宫及双卵巢未见明显异常占位"}]` | 须识别无引导词口语结论；正常结论必须归一为标准句。 |

---

只有下面标签内的内容提供本次患者实际值：
<原始口述>
{voiceInfo}
</原始口述>

现在只返回JSON。
##输出格式
仅输出合法JSON，不要任何解释或Markdown代码围栏，外层键名固定为 `processed_text`，其值为符合 `schema_v2.json` 的结构化对象：
{"processed_text":{"schema_version":"2.2.0","exam_route":null,"uterus":{},"endometrium":{},"iud":{},"cervix":{},"cesarean_scar":null,"uterine_lesions":[],"adnexa":{"right":{"ovary":null,"adnexal_lesions":[]},"left":{"ovary":null,"adnexal_lesions":[]}},"other_pelvic_findings":[],"pelvic_fluid":{},"arterial_doppler":[],"conclusions":[]}}
