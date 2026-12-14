#!/usr/bin/env python3
"""Factual-only batch evaluator for gynecological ultrasound voice pipeline outputs.

Strictly scores clinical, numeric, structural, and factual defects against GT (正式报告).
Explicitly excludes stylistic punctuation/whitespace differences (such as O-RADS period placement).

Usage:
  python3 scripts/evaluate_batch.py \
    --baseline results/v1.0.0/run-f4677e31_v1.0.0_prod-batch_356cases.xlsx \
    --candidate results/v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx \
    --out-xlsx results/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_effect_diff_356cases.xlsx \
    --baseline-label v1.0.0 \
    --candidate-label v2.0.1
"""

import argparse
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

SEV_WEIGHT = {"P0": 5, "P1": 2, "P2": 1}

CHATTER_GARBLE_PATTERNS = [
    ("锥切", "锥切"),
    ("再查没看到", "再查没看到"),
    ("看不了", "看不了"),
    ("隔壁叫", "隔壁叫"),
    ("都是血", "都是血"),
    ("大小没有", "大小没有"),
    ("我认为是一类", "我认为是一类"),
    ("直壁欠均", "直壁欠均"),
    ("直肌", "直肌"),
    ("半积液", "半积液"),
    ("只有一千均", "只有一千均"),
    ("宫颈长度:2期", "宫颈长度:2期"),
    ("宫颈长度:2 期", "宫颈长度:2 期"),
    ("多乱找", "多乱找"),
    ("朝内", "朝内"),
    ("动静脉病步静脉化", "动静脉病步静脉化"),
    ("卵巢次两袋", "卵巢次两袋"),
    ("偶尔这一类", "偶尔这一类"),
]

CONCLUSION_TERMS_IN_FINDINGS = ["囊块", "混合结构", "实质样结构", "囊性结构"]


def split_report(text: str) -> tuple[str, str]:
    t = str(text or "").strip()
    m = re.search(r"(?:超声提示|超声诊断|提示|结论)[：:]\s*", t)
    if m:
        findings = re.sub(r"^超声所见[：:]\s*", "", t[: m.start()].strip()).strip()
        conclusion = t[m.end() :].strip()
        return findings, conclusion
    return re.sub(r"^超声所见[：:]\s*", "", t).strip(), ""


def extract_route(t: str):
    for r in ["经阴道", "经直肠", "经腹部", "经腹", "经会阴"]:
        if r in t:
            return "经腹部" if r == "经腹" else r
    return None


def extract_pos(t: str):
    m = re.search(r"子宫位置[：:]\s*([^\s；;，,。\n]+)", t)
    if m:
        return m.group(1)
    for p in ["中前位", "中后位", "前位", "后位", "中位", "水平位"]:
        if p in t:
            return p
    return None


def extract_us(t: str):
    m = re.search(
        r"长径\s*(\d+(?:\.\d+)?)\s*mm[，,]\s*左右径\s*(\d+(?:\.\d+)?)\s*mm[，,]\s*前后径\s*(\d+(?:\.\d+)?)\s*mm",
        t,
    )
    if m:
        return tuple(float(x) for x in m.groups())
    m2 = re.search(
        r"子宫大小[：:]\s*长径\s*(\d+(?:\.\d+)?)[^\d]+左右径\s*(\d+(?:\.\d+)?)[^\d]+前后径\s*(\d+(?:\.\d+)?)",
        t,
    )
    if m2:
        return tuple(float(x) for x in m2.groups())
    return None


def extract_morph(t: str):
    m = re.search(r"子宫形态[：:]\s*([^\s；;，,。\n]+)", t)
    return m.group(1) if m else None


def extract_echo(t: str):
    m = re.search(r"子宫回声[：:]\s*([^\s；;，,。\n]+)", t)
    return m.group(1) if m else None


def extract_endo(t: str):
    m = re.search(r"内膜(?:厚度)?[：:]?\s*(\d+(?:\.\d+)?)\s*mm", t)
    if m:
        return ("thickness", float(m.group(1)))
    m2 = re.search(r"单层(?:内膜)?(?:厚)?(?:约)?[：:]?\s*(\d+(?:\.\d+)?)\s*mm", t)
    if m2:
        return ("single", float(m2.group(1)))
    return None


def extract_cx(t: str):
    m = re.search(r"宫颈长度[：:]\s*(\d+(?:\.\d+)?)\s*mm", t)
    return float(m.group(1)) if m else None


def extract_iud(t: str):
    m = re.search(r"IUD[：:]\s*([^\s；;，,。\n。]+)", t)
    if m:
        return m.group(1).rstrip("。")
    if "宫内节育器" in t or "节育环" in t:
        return "有"
    return None


def extract_ovary(t: str, side: str):
    m = re.search(
        rf"{side}卵巢(?:[：:,，\s]*(?:隐约见|边界欠清|边界不清|显示欠清))?[：:,，\s]*(?:大小约?\s*)?(\d+(?:\.\d+)?)\s*[*×xX]\s*(\d+(?:\.\d+)?)(?:\s*[*×xX]\s*(\d+(?:\.\d+)?))?\s*mm",
        t,
    )
    if m:
        return ("measured", tuple(float(x) for x in m.groups() if x is not None))
    m2 = re.search(
        rf"{side}卵巢[：:]?\s*(显示不清|未显影|未显示|未暴露|未探及|未见[^\n，,。；;]*|缺如|切除|萎缩)",
        t,
    )
    if m2:
        return ("status", m2.group(1))
    return None


def extract_fluid(t: str):
    m = re.search(r"【?盆腔积液】?[：:]\s*([^\n]+)", t)
    if not m:
        return None
    val = m.group(1).strip().rstrip("。")
    if val == "无":
        return ("无", None)
    nums = re.findall(r"(\d+(?:\.\d+)?)\s*mm", val)
    return ("有", tuple(float(x) for x in nums))


def extract_orads(c: str):
    return re.findall(r"O-RADS[：:]?\s*([1-5])\s*[类级]", c, re.I)


def norm_text(s: str) -> str:
    return re.sub(r"[\s。；;，,、\n\r\.：:（）()]+", "", s)


def is_normal_concl(c: str) -> bool:
    return any(k in c for k in ["未见明显异常", "未见异常"])


def has_positive_lesion(findings: str) -> bool:
    pats = [
        r"肌层[^。\n]{0,12}(?:低回声|中低回声|高回声|回声区|结节|肌瘤)",
        r"宫腔内[^。\n]{0,12}(?:高回声|中等回声|低回声|混合回声|回声|占位|无回声)",
        r"宫颈[^。\n]{0,12}(?:弱回声|无回声|低回声|高回声|混合回声|占位|实质)",
        r"(?:右侧|左侧|右附件|左附件|内|表面|旁|外侧)[^。\n]{0,6}(?:无回声|弱回声|低回声|中低回声|中高回声|高回声|混合回声|回声紊乱|囊肿)",
        r"剖宫产切口(?:憩室|处)",
    ]
    return any(re.search(p, findings) for p in pats)


def extract_3d_tuples(text: str):
    t = re.findall(
        r"(\d+(?:\.\d+)?)\s*[*×xX]\s*(\d+(?:\.\d+)?)\s*[*×xX]\s*(\d+(?:\.\d+)?)",
        text or "",
    )
    return [tuple(float(x) for x in s) for s in t]


def extract_single_diams(text: str):
    # Exclude uterus size line before checking lesion diameters
    u_m = re.search(r"子宫大小[：:][^\n]+", text or "")
    cleaned = text.replace(u_m.group(0), "") if u_m else (text or "")
    return [
        float(x)
        for x in re.findall(r"(?:直径|长约|长)\s*(?:约)?\s*(\d+(?:\.\d+)?)\s*mm", cleaned)
    ]


def close_3d_match(target: tuple, pool: list, tol: float = 2.0) -> bool:
    for cand in pool:
        if len(cand) == len(target) and all(abs(a - b) <= tol for a, b in zip(target, cand)):
            return True
    return False


def raw_lacks_target(raw_text: str, category: str) -> bool:
    """Heuristic check: returns True when raw ASR transcript clearly lacks the info in GT (not Prompt fault)."""
    r = str(raw_text or "")
    if len(r.strip()) < 20 or "插入常规模板" in r:
        return True
    if category == "内膜数值缺失":
        return not re.search(r"(?:内膜|单层)[^\d一二三四五六七八九十两]{0,8}[\d一二三四五六七八九十两]", r)
    if category == "IUD有无相反":
        return not re.search(r"环|节育|IUD|曼月乐", r, re.I)
    if category == "肌层病灶遗漏":
        return not re.search(r"肌层|肌瘤|突起|前壁|后壁|侧壁|宫底", r)
    if category == "宫腔病灶遗漏":
        return not re.search(r"宫腔[^\n]{0,8}回声|中等回声|中高回声|中低回声|强回声|占位", r)
    if category == "漏报阳性结论":
        return not re.search(r"提示|结论|诊断|写个|写了就好了|正常|未见", r)
    return False


def evaluate_report(gen_text: str, formal_text: str, raw_text: str):
    """Return list of (severity, category, detail, harness_tier, harness_mech)."""
    defects = []
    g = str(gen_text or "").strip()
    f = str(formal_text or "").strip()
    raw = str(raw_text or "").strip()

    # P0 Infrastructure & Format Crashes
    if "调用失败" in g or "UND_ERR" in g or not g:
        defects.append(("P0", "服务调用失败", "Stage 2 服务断连导致无报告", "T1-确定性Harness可解", "H1:服务重试与健康检查"))
        return defects
    if "{" in g and '"findings"' in g:
        defects.append(("P0", "JSON解析泄漏", "输出JSON转义异常导致原始JSON泄漏至正文", "T1-确定性Harness可解", "H1:JSON校验修复与重试"))
        return defects

    # P0 Empty slots (including 大小mm / 宫颈长度:mm / 长径mm)
    empty_slot_hits = re.findall(
        r"(?:大小\s*mm|[:：]\s*mm|长径\s*mm|左右径\s*mm|前后径\s*mm|厚度\s*mm|直径\s*mm|长度\s*mm)",
        g,
    )
    if empty_slot_hits:
        defects.append(("P0", "空槽残留", f"存在空槽({empty_slot_hits[0]})", "T1-确定性Harness可解", "H2:空槽确定性清理"))

    if re.search(r"(?<!\d)0(?:\.0)?\s*mm", g) and not re.search(r"(?<!\d)0(?:\.0)?\s*mm", f):
        defects.append(("P0", "0mm数字编造", "缺失径线被填为0mm", "T1-确定性Harness可解", "H2:0mm拦截与空值清理"))

    if "null" in g.lower() or "undefined" in g.lower():
        defects.append(("P0", "空值字面量泄漏", "正文泄漏null/undefined", "T1-确定性Harness可解", "H2:空值字面量清理"))

    gf, gc = split_report(g)
    ff, fc = split_report(f)

    # P0 Clinical Contradiction
    if is_normal_concl(gc) and has_positive_lesion(gf) and not is_normal_concl(fc):
        defects.append(("P0", "所见结论临床矛盾", f"所见含阳性病灶但结论报正常({gc[:18]})", "T1-确定性Harness可解", "H3:阳性所见-结论互斥守卫"))

    # P0 Colloquial / non-standard units or hallucinated unit text (e.g., 四五公分, 两公分多一点, 八九个毫米, 乘以)
    colloq_hits = []
    for pat in [r"[^\n，,。；;]{0,6}(?:公分|厘米)", r"[一二两三四五六七八九十]{1,3}个?毫米", r"乘以"]:
        for m in re.findall(pat, g):
            if m not in f:
                colloq_hits.append(m.strip())
    if colloq_hits:
        defects.append(("P0", "口语估测/非标单位泄漏", f"出现非标准报告表述({', '.join(colloq_hits[:3])})", "T1-确定性Harness可解", "H9:口语单位清洗/标准化"))

    # Uterus size
    gus, fus = extract_us(gf), extract_us(ff)
    if gus != fus:
        if gus is None and fus is not None:
            if len(raw) < 25 or "插入常规模板" in raw:
                defects.append(("P0", "子宫三径缺失(未口述)", f"原文未完整口述(GT={fus})", "T3-外部因素(未口述/手改)", "无(上游未口述)"))
            else:
                defects.append(("P0", "子宫三径缺失", f"缺子宫三径(GT={fus})", "T2-Harness校验+Prompt协同", "H-Audit:必选字段缺值反查重试"))
        elif gus is not None and fus is not None:
            if not (max(fus) > 200 and max(gus) <= 150):
                diff_max = max(abs(a - b) for a, b in zip(gus, fus))
                if diff_max >= 10:
                    defects.append(("P0", "子宫三径数值大偏差", f"生成{gus} vs GT{fus}", "T2-Harness校验+Prompt协同", "H4:连读切分校验+Prompt"))
                else:
                    defects.append(("P1", "子宫三径数值小偏差", f"生成{gus} vs GT{fus}", "T3-外部因素(未口述/手改)", "医生复测微调或ASR单字差"))

    # Ovaries
    for side in ("右", "左"):
        go, fo = extract_ovary(gf, side), extract_ovary(ff, side)
        if go != fo:
            if go is None and fo is not None:
                if fo[0] == "measured":
                    defects.append(("P0", f"{side}卵巢测值缺失", f"漏{side}卵巢{fo[1]}", "T2-Harness校验+Prompt协同", "H-Audit:侧别测值覆盖审计+重试"))
                else:
                    defects.append(("P1", f"{side}卵巢状态缺失", f"漏{side}卵巢({fo[1]})", "T2-Harness校验+Prompt协同", "H-Audit:未暴露关键词反查"))
            elif go is not None and fo is None:
                if go[0] == "measured":
                    # Check if gen put a cyst's measurements into ovary (independent lesion overwritten as ovary)
                    f_3d = extract_3d_tuples(ff)
                    if close_3d_match(go[1], f_3d, tol=2.0) and re.search(rf"{side}(?:侧|附件区)[^\n]*(?:无回声|弱回声|低回声|中低回声|混合回声)", ff):
                        defects.append(("P0", "独立病灶错写为卵巢", f"将{side}侧独立囊块{go[1]}错写成{side}卵巢", "T2-Harness校验+Prompt协同", "H-Audit:独立病灶与卵巢隔离校验"))
                    else:
                        defects.append(("P1", f"{side}卵巢多报", f"多报{side}卵巢{go[1]}", "T2-Harness校验+Prompt协同", "H-Audit:独立囊块与卵巢分离校验"))
            elif go[0] == "measured" and fo[0] == "measured":
                if 0.0 not in fo[1]:
                    if len(go[1]) == len(fo[1]):
                        diffs = [abs(a - b) for a, b in zip(go[1], fo[1])]
                        tens = any(
                            a != b and int(a) % 10 == int(b) % 10 and abs(a - b) in (10, 20, 30, 40, 50)
                            for a, b in zip(go[1], fo[1])
                        )
                        if tens:
                            defects.append(("P0", f"{side}卵巢连读错切", f"生成{go[1]} vs GT{fo[1]}", "T1-确定性Harness可解", "H4:中文连读数字确定性解析器"))
                        elif max(diffs) >= 5:
                            defects.append(("P0", f"{side}卵巢数值大偏差", f"生成{go[1]} vs GT{fo[1]}", "T2-Harness校验+Prompt协同", "H4:连读切分+ASR复核"))
                        else:
                            defects.append(("P2", f"{side}卵巢数值微差", f"生成{go[1]} vs GT{fo[1]}", "T3-外部因素(未口述/手改)", "医生审图复测微调(≤4mm)"))
                    else:
                        defects.append(("P1", f"{side}卵巢径线数不全", f"生成{go[1]} vs GT{fo[1]}", "T1-确定性Harness可解", "H4:三径完整性解析与校验"))
            elif go[0] != fo[0]:
                if not ("隐约见" in str(go) or "隐约见" in str(fo)):
                    defects.append(("P1", f"{side}卵巢状态类型不符", f"生成{go} vs GT{fo}", "T2-Harness校验+Prompt协同", "Prompt语义+状态校验"))

    # P0 Cavity lesion omission
    if re.search(r"宫腔(?:内|下段|上段|中下段)[^。\n]{0,12}回声", ff):
        if not re.search(r"宫腔(?:内|下段|上段|中下段)[^。\n]{0,18}回声", gf):
            tier_tag = "T3-ASR原文缺失(非Prompt问题)" if raw_lacks_target(raw, "宫腔病灶遗漏") else "T2-Harness校验+Prompt协同"
            defects.append(("P0", "宫腔病灶遗漏", "GT含宫腔内/下段/中下段回声病灶，生成所见遗漏", tier_tag, "H-Audit:宫腔病灶覆写审计"))

    # P0 Myometrium / scar / other uterine lesion 3D or diameter omission
    if re.search(r"(?:前壁|后壁|侧壁|宫底|余肌层)[^。\n]{0,10}(?:肌层|突起|浆膜)[^。\n]{0,10}回声", ff):
        if not re.search(r"(?:前壁|后壁|侧壁|宫底|余肌层|肌层)[^。\n]{0,18}回声", gf):
            tier_tag = "T3-ASR原文缺失(非Prompt问题)" if raw_lacks_target(raw, "肌层病灶遗漏") else "T2-Harness校验+Prompt协同"
            defects.append(("P0", "肌层病灶遗漏", "GT含肌层回声病灶，生成所见遗漏", tier_tag, "H-Audit:肌层病灶覆盖审计"))

    # P0 Nested adnexal sub-lesion measurement omission (内见/其内侧/其表面)
    gt_adx = ff.split("【附件】")[-1].split("【盆腔积液】")[0] if "【附件】" in ff else ""
    gf_adx = gf.split("【附件】")[-1].split("【盆腔积液】")[0] if "【附件】" in gf else gf
    nested_pats = re.findall(
        r"(?:内|其内侧|内侧|其表面|表面)[^。\n]{0,10}(?:无回声|弱回声|低回声|中等回声|中高回声|高回声|混合回声)[^。\n]{0,20}?(\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?\s*[*×xX]\s*\d+(?:\.\d+)?)",
        gt_adx,
    )
    if nested_pats:
        gf_3d = extract_3d_tuples(gf_adx)
        gf_all_3d = extract_3d_tuples(gf)
        for sz_str in nested_pats:
            sz_tup = tuple(float(x) for x in re.split(r"\s*[*×xX]\s*", sz_str))
            if 0.0 not in sz_tup and not close_3d_match(sz_tup, gf_all_3d, tol=2.0):
                defects.append(("P0", "嵌套子病灶测值遗漏", f"附件内/表面/内侧子病灶{sz_tup}在生成所见中缺失", "T2-Harness校验+Prompt协同", "H-Audit:子病灶测值审计"))
                break

    # P0 Lateral corruption to '外侧无回声'
    if "外侧" in gf and "外侧" not in ff:
        defects.append(("P0", "侧别篡改为外侧", "生成报告出现原文/GT没有的“外侧”侧别", "T1-确定性Harness可解", "H10:模板侧别词拦截"))

    # Endometrium
    ge, fe = extract_endo(gf), extract_endo(ff)
    if ge != fe:
        if ge is None and fe is not None:
            tier_tag = "T3-ASR原文缺失(非Prompt问题)" if raw_lacks_target(raw, "内膜数值缺失") else "T2-Harness校验+Prompt协同"
            defects.append(("P0", "内膜数值缺失", f"缺内膜(GT={fe})", tier_tag, "H-Audit:必选字段缺值反查"))
        elif ge is not None and fe is not None:
            if ge[0] != fe[0]:
                defects.append(("P1", "内膜模式不符", f"生成{ge} vs GT{fe}", "T1-确定性Harness可解", "H8:内膜模式关键词确定性校验"))
            elif abs(ge[1] - fe[1]) >= 2:
                if re.search(r"\d+\s*号", raw):
                    defects.append(("P0", "内膜数值大偏差(日期噪声)", f"生成{ge[1]}mm vs GT{fe[1]}mm", "T1-确定性Harness可解", "H9:日期/次数噪声正则前置剥离"))
                else:
                    defects.append(("P0", "内膜数值大偏差", f"生成{ge[1]}mm vs GT{fe[1]}mm", "T2-Harness校验+Prompt协同", "H-Audit:生理范围与复报校验"))
            else:
                defects.append(("P2", "内膜数值微差", f"生成{ge[1]}mm vs GT{fe[1]}mm", "T3-外部因素(未口述/手改)", "医生审图微调(≤1mm)"))

    # Cervix (P0 mandatory metric)
    gcx, fcx = extract_cx(gf), extract_cx(ff)
    if gcx != fcx:
        if gcx is None and fcx is not None:
            if re.search(r"宫颈\s*2\s*期|风景|共减|森森", raw):
                defects.append(("P0", "宫颈长度缺失(ASR同音)", f"缺宫颈{fcx}mm(原文含同音错字)", "T1-确定性Harness可解", "H5:ASR同音词表预处理"))
            else:
                def _cx_num_in_raw(text: str, val: float) -> bool:
                    n = int(round(val))
                    cands = [str(val).rstrip("0").rstrip("."), str(n)]
                    cn_dig = {0: "零", 1: "一", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六", 7: "七", 8: "八", 9: "九"}
                    if 10 <= n <= 99:
                        t, u = divmod(n, 10)
                        if u == 0:
                            cands.extend([f"{cn_dig[t]}十", f"{cn_dig[t]}零", f"{cn_dig[t]}〇"])
                        else:
                            cands.append(f"{cn_dig[t]}{cn_dig[u]}")
                            cands.append(f"{'十' if t == 1 else cn_dig[t] + '十'}{cn_dig[u]}")
                            if t == 1:
                                cands.append(f"幺{cn_dig[u]}")
                    return any(c in text for c in cands if c)

                if len(raw) < 20 or "插入常规模板" in raw or (
                    not re.search(r"宫颈|公斤|公颈", raw) and not _cx_num_in_raw(raw, fcx)
                ):
                    tier_tag = "T3-ASR原文缺失(非Prompt问题)"
                else:
                    tier_tag = "T2-Harness校验+Prompt协同"
                defects.append(("P0", "宫颈长度缺失", f"缺宫颈{fcx}mm", tier_tag, "H-Audit:无标签单值顺序校验"))
        elif gcx is not None and fcx is not None:
            sev = "P1" if abs(gcx - fcx) >= 3 else "P2"
            defects.append((sev, "宫颈数值偏差", f"生成{gcx}mm vs GT{fcx}mm", "T3-外部因素(未口述/手改)", "ASR单字误听或医生手改"))

    # Position
    gp, fp = extract_pos(gf), extract_pos(ff)
    if gp != fp:
        if gp is None and fp is not None:
            defects.append(("P1", "子宫位置缺失", f"漏填默认位置(GT={fp})", "T1-确定性Harness可解", "H6:模板代码渲染/默认字段兜底"))
        elif gp is not None and fp is not None:
            defects.append(("P1", "子宫位置不符", f"生成{gp} vs GT{fp}", "T3-外部因素(未口述/手改)", "未口述或医生审核修改"))

    # Route
    gr, fr = extract_route(gf), extract_route(ff)
    if gr != fr:
        if "精直肠" in raw or "肛超" in raw:
            defects.append(("P1", "检查途径错误(ASR同音)", f"生成{gr} vs GT{fr}", "T1-确定性Harness可解", "H5:ASR同音词表预处理"))
        else:
            defects.append(("P2", "检查途径不符(未口述)", f"生成{gr} vs GT{fr}", "T3-外部因素(未口述/手改)", "原文未提途径默认经阴道"))

    # Morphology & Echogenicity
    has_myoma = "肌瘤" in gf or "肌瘤" in gc or "肌层中低回声" in gf or "肌层低回声" in gf
    gm, fm = extract_morph(gf), extract_morph(ff)
    if gm != fm and fm is not None:
        if has_myoma and gm == "规则" and fm == "不规则":
            defects.append(("P1", "子宫形态不符(肌瘤未联动)", f"生成{gm} vs GT{fm}", "T1-确定性Harness可解", "H6:肌瘤形态/回声代码确定性联动"))
        else:
            defects.append(("P1", "子宫形态不符", f"生成{gm} vs GT{fm}", "T3-外部因素(未口述/手改)", "医生未口述或审核调整"))
    gec, fec = extract_echo(gf), extract_echo(ff)
    if gec and fec and gec.replace("均匀", "均") != fec.replace("均匀", "均"):
        if has_myoma and "欠均" in gec and "不均" in fec:
            defects.append(("P1", "子宫回声不符(肌瘤未联动)", f"生成{gec} vs GT{fec}", "T1-确定性Harness可解", "H6:肌瘤形态/回声代码确定性联动"))
        else:
            defects.append(("P1", "子宫回声不符", f"生成{gec} vs GT{fec}", "T3-外部因素(未口述/手改)", "医生未口述或审核调整"))

    # IUD
    gi, fi = extract_iud(gf), extract_iud(ff)
    if gi != fi and fi is not None:
        if (gi == "有" and fi == "无") or (gi == "无" and fi == "有"):
            tier_tag = "T3-ASR原文缺失(非Prompt问题)" if raw_lacks_target(raw, "IUD有无相反") else "T2-Harness校验+Prompt协同"
            defects.append(("P0", "IUD有无相反", f"生成{gi} vs GT{fi}", tier_tag, "H-Audit:环/IUD关键词反查+Prompt"))

    # Pelvic fluid
    gfl, ffl = extract_fluid(gf), extract_fluid(ff)
    if gfl != ffl and ffl is not None:
        if gfl is None or gfl[0] != ffl[0]:
            defects.append(("P1", "盆腔积液不符", f"生成{gfl} vs GT{ffl}", "T2-Harness校验+Prompt协同", "H-Audit:后陷凹关键词反查"))
        elif gfl[1] != ffl[1]:
            defects.append(("P1", "盆腔积液数值不符", f"生成{gfl[1]} vs GT{ffl[1]}", "T2-Harness校验+Prompt协同", "Prompt/手改"))

    # Missing 【附件】 header
    if "【附件】" in ff and "【附件】" not in gf:
        defects.append(("P1", "缺失【附件】标题", "GT含【附件】分段，生成报告缺失该标题", "T1-确定性Harness可解", "H6:模板代码渲染"))

    # Chatter / surgical history / ASR garble leaks
    leaked = [label for pat, label in CHATTER_GARBLE_PATTERNS if pat in g and pat not in f]
    if leaked:
        defects.append(("P1", "口语对话/既往史/ASR乱码泄漏", f"正文中泄漏({', '.join(leaked[:3])})", "T1-确定性Harness可解", "H5/H9:词表与notes白名单过滤"))

    # Conclusion terms leaked into findings
    leaked_ct = [t for t in CONCLUSION_TERMS_IN_FINDINGS if t in gf and t not in ff]
    if leaked_ct:
        defects.append(("P1", "结论词回流所见", f"所见中混入结论术语({', '.join(leaked_ct[:2])})", "T1-确定性Harness可解", "H10:所见结论词拦截"))

    # 最大/较大 qualifier loss
    if ("最大" in ff or "较大" in ff) and ("最大" in raw or "较大" in raw):
        if "最大" not in gf and "较大" not in gf:
            defects.append(("P1", "多发结节丢最大修饰词", "原文与GT均含最大/较大，生成丢失", "T2-Harness校验+Prompt协同", "H-Audit:最大关键词保留检查"))

    # Conclusions (strictly factual, zero punctuation nitpicks)
    if is_normal_concl(fc) and is_normal_concl(gc) and "目前子宫及双" in fc and "目前子宫及双" not in gc:
        defects.append(("P1", "正常结论未规范化", f"输出口语\"{gc[:18]}\"未归一为院内标准句", "T1-确定性Harness可解", "H7:正常结论正则归一化"))

    go_r, fo_r = extract_orads(gc), extract_orads(fc)
    if fo_r and not go_r:
        if re.search(r"[一二三四五12345]\s*[类级]|RADS|rads|奥拉|欧拉|类", raw):
            defects.append(("P1", "漏提O-RADS分级", f"原文有提但漏提(GT={fo_r})", "T2-Harness校验+Prompt协同", "H-Audit:O-RADS关键词反查"))
        else:
            defects.append(("P2", "缺O-RADS(原文未口述)", f"GT={fo_r}但原文未口述", "T3-外部因素(未口述/手改)", "医生签发时手动加评"))
    elif fo_r and go_r and go_r != fo_r:
        defects.append(("P1", "O-RADS分级不符", f"生成{go_r} vs GT{fo_r}", "T2-Harness校验+Prompt协同", "Prompt/医生手改"))

    if not gc.strip() and fc.strip():
        if is_normal_concl(fc):
            defects.append(("P1", "正常结论完全缺失(空结论)", f"GT正常，生成缺失【超声提示】", "T2-Harness校验+Prompt协同", "Prompt正常病例补全标准句"))
        else:
            tier_tag = "T3-ASR原文缺失(非Prompt问题)" if raw_lacks_target(raw, "漏报阳性结论") else "T2-Harness校验+Prompt协同"
            defects.append(("P0", "阳性结论完全缺失(空结论)", f"GT=\"{fc[:30]}\"，生成缺失【超声提示】", tier_tag, "Prompt禁止阳性病例留空结论"))
    elif not is_normal_concl(fc) and is_normal_concl(gc) and not any(d[1] == "所见结论临床矛盾" for d in defects):
        tier_tag = "T3-ASR原文缺失(非Prompt问题)" if raw_lacks_target(raw, "漏报阳性结论") else "T2-Harness校验+Prompt协同"
        defects.append(("P0", "漏报阳性结论", f"GT=\"{fc[:30]}\"，生成报正常", tier_tag, "Prompt口语结论提取+所见校验"))
    elif is_normal_concl(fc) and not is_normal_concl(gc):
        defects.append(("P0", "正常病例误报阳性结论", f"GT正常，生成\"{gc[:30]}\"", "T2-Harness校验+Prompt协同", "Prompt问诊噪声隔离与自纠"))
    elif not is_normal_concl(fc) and not is_normal_concl(gc):
        g_items = [norm_text(x) for x in re.split(r"[\n；;]", gc) if norm_text(x)]
        f_items = [norm_text(x) for x in re.split(r"[\n；;]", fc) if norm_text(x)]

        def strip_soft(s: str) -> str:
            s = re.sub(r"ORADS[1-5][类级]", "", s)
            return s.replace("可能", "").replace("目前", "").replace("双侧", "双")

        if strip_soft(norm_text(gc)) != strip_soft(norm_text(fc)):
            if len(g_items) < len(f_items):
                defects.append(("P1", "结论条目缺失", f"生成{len(g_items)}条 vs GT{len(f_items)}条", "T2-Harness校验+Prompt协同", "Prompt结论提取/医生补录"))
            elif len(g_items) > len(f_items):
                defects.append(("P1", "结论多报/拆分不当", f"生成{len(g_items)}条 vs GT{len(f_items)}条", "T2-Harness校验+Prompt协同", "Prompt去噪/后处理合行"))
            else:
                defects.append(("P2", "结论表述差异", f"生成\"{gc[:25]}\" vs GT\"{fc[:25]}\"", "T3-外部因素(未口述/手改)", "措辞习惯或ASR轻微差异"))

    return defects


def load_rows(xlsx_path: str):
    wb = openpyxl.load_workbook(xlsx_path, data_only=True)
    ws = wb[wb.sheetnames[0]]
    h = [ws.cell(1, c).value for c in range(1, ws.max_column + 1)]
    return [
        {h[c - 1]: ws.cell(r, c).value for c in range(1, ws.max_column + 1)}
        for r in range(2, ws.max_row + 1)
        if any(ws.cell(r, c).value is not None for c in range(1, ws.max_column + 1))
    ]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--out-xlsx", required=True)
    parser.add_argument("--baseline-label", default="v1.0.0")
    parser.add_argument("--candidate-label", default="v2.0.1")
    args = parser.parse_args()

    rows1 = load_rows(args.baseline)
    rows2 = load_rows(args.candidate)
    assert len(rows1) == len(rows2), f"Row count mismatch: {len(rows1)} vs {len(rows2)}"

    b_lbl, c_lbl = args.baseline_label, args.candidate_label

    b_all, c_all = Counter(), Counter()
    b_sev, c_sev = Counter(), Counter()
    c_tier = Counter()
    c_tier_detail = defaultdict(Counter)
    winners = Counter()
    winners_p0p1 = Counter()
    diff_rows = []
    p0_audit_rows = []

    for a, b in zip(rows1, rows2):
        seq = str(a["序号"])
        raw = str(a["原始语音文本"] or "")
        gt = str(a["正式报告"] or "")
        g1 = str(a["生成报告结果"] or "")
        g2 = str(b["生成报告结果"] or "")

        d1 = evaluate_report(g1, gt, raw)
        d2 = evaluate_report(g2, gt, raw)

        for x in d1:
            b_all[(x[0], x[1])] += 1
            b_sev[x[0]] += 1
        for x in d2:
            c_all[(x[0], x[1])] += 1
            c_sev[x[0]] += 1
            c_tier[x[3]] += 1
            c_tier_detail[x[3]][(x[0], x[1], x[4])] += 1

        s1 = sum(SEV_WEIGHT[x[0]] for x in d1)
        s2 = sum(SEV_WEIGHT[x[0]] for x in d2)
        s1_core = sum(SEV_WEIGHT[x[0]] for x in d1 if x[0] in ("P0", "P1"))
        s2_core = sum(SEV_WEIGHT[x[0]] for x in d2 if x[0] in ("P0", "P1"))

        sig1 = {(x[0], x[1]) for x in d1}
        sig2 = {(x[0], x[1]) for x in d2}
        core_sig1 = {(x[0], x[1]) for x in d1 if x[0] in ("P0", "P1")}
        core_sig2 = {(x[0], x[1]) for x in d2 if x[0] in ("P0", "P1")}

        if s1_core < s2_core:
            winners_p0p1[f"{b_lbl} 更好"] += 1
        elif s2_core < s1_core:
            winners_p0p1[f"{c_lbl} 更好"] += 1
        elif core_sig1 != core_sig2:
            winners_p0p1["各有优劣"] += 1
        else:
            winners_p0p1["核心效果一致"] += 1

        if sig1 != sig2 or s1 != s2:
            if s1 < s2:
                w = f"{b_lbl} 更好"
            elif s2 < s1:
                w = f"{c_lbl} 更好"
            else:
                w = "各有优劣"
            winners[w] += 1

            only_1 = [x for x in d1 if (x[0], x[1]) not in sig2]
            only_2 = [x for x in d2 if (x[0], x[1]) not in sig1]

            if w == f"{b_lbl} 更好":
                delta_desc = f"【{c_lbl} 劣于 {b_lbl}】" + ("；".join(f"[{x[0]}]{x[1]}({x[2]})" for x in only_2) or "缺陷严重度更重")
                if only_1:
                    delta_desc += f" | 【{b_lbl} 另有】" + "；".join(f"[{x[0]}]{x[1]}" for x in only_1)
            elif w == f"{c_lbl} 更好":
                delta_desc = f"【{b_lbl} 劣于 {c_lbl}】" + ("；".join(f"[{x[0]}]{x[1]}({x[2]})" for x in only_1) or "缺陷严重度更重")
                if only_2:
                    delta_desc += f" | 【{c_lbl} 另有】" + "；".join(f"[{x[0]}]{x[1]}" for x in only_2)
            else:
                delta_desc = (
                    f"【{b_lbl} 独有】"
                    + "；".join(f"[{x[0]}]{x[1]}({x[2]})" for x in only_1)
                    + f" | 【{c_lbl} 独有】"
                    + "；".join(f"[{x[0]}]{x[1]}({x[2]})" for x in only_2)
                )

            target_d2 = only_2 if only_2 else d2
            tiers = {x[3] for x in target_d2}
            if not only_2 and w == f"{c_lbl} 更好":
                h_tag = f"{c_lbl} 无新增缺陷"
            elif "T1-确定性Harness可解" in tiers:
                mechs = sorted({x[4] for x in target_d2 if x[3] == "T1-确定性Harness可解"})
                h_tag = "可用Harness或Prompt硬规则消解：" + "；".join(mechs)
            elif "T2-Harness校验+Prompt协同" in tiers:
                h_tag = "需Prompt提取强化/审计"
            else:
                h_tag = "外部因素(未口述/手改)"

            diff_rows.append(
                {
                    "seq": int(seq),
                    "winner": w,
                    "s1": f"{s1}分 (P0:{sum(1 for x in d1 if x[0]=='P0')}, P1:{sum(1 for x in d1 if x[0]=='P1')}, P2:{sum(1 for x in d1 if x[0]=='P2')})",
                    "s2": f"{s2}分 (P0:{sum(1 for x in d2 if x[0]=='P0')}, P1:{sum(1 for x in d2 if x[0]=='P1')}, P2:{sum(1 for x in d2 if x[0]=='P2')})",
                    "delta_desc": delta_desc,
                    "d1_str": "\n".join(f"[{x[0]}] {x[1]}：{x[2]}" for x in d1) if d1 else "无明显事实缺陷",
                    "d2_str": "\n".join(f"[{x[0]}] {x[1]}：{x[2]}" for x in d2) if d2 else "无明显事实缺陷",
                    "h_tag": h_tag,
                    "raw": raw,
                    "g1": g1,
                    "g2": g2,
                    "gt": gt,
                }
            )
        else:
            winners["效果完全一致"] += 1

        # Collect P0 forensic rows for candidate
        c_p0 = [x for x in d2 if x[0] == "P0"]
        if c_p0:
            p0_audit_rows.append((int(seq), w if sig1 != sig2 or s1 != s2 else "同错(持平)", c_p0, d1, raw, g2, gt))

    # Print console report
    n = len(rows1)
    print(f"=== FACTUAL COMPARISON SUMMARY ({b_lbl} vs {c_lbl}, {n} cases) ===")
    for k, v in winners.most_common():
        print(f"  {k:18s}: {v:3d} ({v/n*100:5.1f}%)")
    print("\n=== CORE CLINICAL (P0+P1 ONLY) ===")
    for k, v in winners_p0p1.most_common():
        print(f"  {k:18s}: {v:3d} ({v/n*100:5.1f}%)")
    w1 = sum(SEV_WEIGHT[k] * v for k, v in b_sev.items())
    w2 = sum(SEV_WEIGHT[k] * v for k, v in c_sev.items())
    print(f"\n=== SEVERITY TOTALS ===")
    print(f"  {b_lbl:8s}: {dict(b_sev)} Total={sum(b_sev.values())} Weighted={w1}")
    print(f"  {c_lbl:8s}: {dict(c_sev)} Total={sum(c_sev.values())} Weighted={w2}")
    b_ctrl_p0 = sum(1 for a, b in zip(rows1, rows2) for x in evaluate_report(str(a["生成报告结果"] or ""), str(a["正式报告"] or ""), str(a["原始语音文本"] or "")) if x[0] == "P0" and not x[3].startswith("T3-"))
    c_ctrl_p0 = sum(1 for a, b in zip(rows1, rows2) for x in evaluate_report(str(b["生成报告结果"] or ""), str(b["正式报告"] or ""), str(b["原始语音文本"] or "")) if x[0] == "P0" and not x[3].startswith("T3-"))
    print(f"  Prompt-controllable P0: {b_lbl}={b_ctrl_p0} vs {c_lbl}={c_ctrl_p0} (Delta={c_ctrl_p0 - b_ctrl_p0:+d})")
    print("\n=== ALL P0 CATEGORIES ===")
    for k in sorted({k for k in set(b_all) | set(c_all) if k[0] == "P0"}, key=lambda x: -(c_all[x] + b_all[x])):
        print(f"  {k[1]:24s}: {b_lbl}={b_all[k]:3d} | {c_lbl}={c_all[k]:3d} | Delta={c_all[k]-b_all[k]:+d}")
    print("\n=== SIGNIFICANT P1/P2 DELTAS (|Delta| >= 2) ===")
    for k in sorted({k for k in set(b_all) | set(c_all) if k[0] != "P0"}, key=lambda x: -(c_all[x] - b_all[x])):
        if abs(c_all[k] - b_all[k]) >= 2 or c_all[k] >= 5:
            print(f"  [{k[0]}] {k[1]:24s}: {b_lbl}={b_all[k]:3d} | {c_lbl}={c_all[k]:3d} | Delta={c_all[k]-b_all[k]:+d}")

    # Build Excel
    wb = openpyxl.Workbook()
    hdr_fill = PatternFill("solid", fgColor="1F4E78")
    hdr_font = Font(name="Microsoft YaHei", size=10, bold=True, color="FFFFFF")
    sub_fill = PatternFill("solid", fgColor="D9E1F2")
    sub_font = Font(name="Microsoft YaHei", size=10, bold=True, color="1F4E78")
    body_font = Font(name="Microsoft YaHei", size=9)
    bold_font = Font(name="Microsoft YaHei", size=9, bold=True)
    fill_b = PatternFill("solid", fgColor="FCE4D6")
    fill_c = PatternFill("solid", fgColor="E2EFDA")
    fill_tie = PatternFill("solid", fgColor="FFF2CC")
    thin = Side(style="thin", color="D9D9D9")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    # Sheet 1: 效果差异明细
    ws = wb.active
    ws.title = "效果差异明细"
    cols = [
        ("序号", 7),
        ("哪一版效果更好", 14),
        (f"{b_lbl} 缺陷分", 20),
        (f"{c_lbl} 缺陷分", 20),
        ("另一版本缺了什么 / 核心事实差异", 46),
        (f"{b_lbl} 存在的问题（相较GT）", 34),
        (f"{c_lbl} 存在的问题（相较GT）", 34),
        ("问题属性与修复归属", 30),
        ("原始语音文本", 42),
        (f"{b_lbl} 生成报告", 42),
        (f"{c_lbl} 生成报告", 42),
        ("正式报告（GT）", 42),
    ]
    for idx, (title, width) in enumerate(cols, 1):
        cell = ws.cell(1, idx, title)
        cell.fill = hdr_fill
        cell.font = hdr_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = border
        ws.column_dimensions[get_column_letter(idx)].width = width
    ws.row_dimensions[1].height = 28
    ws.freeze_panes = "C2"
    ws.auto_filter.ref = f"A1:L{len(diff_rows)+1}"

    for r_idx, item in enumerate(diff_rows, 2):
        vals = [
            item["seq"], item["winner"], item["s1"], item["s2"], item["delta_desc"],
            item["d1_str"], item["d2_str"], item["h_tag"],
            item["raw"], item["g1"], item["g2"], item["gt"],
        ]
        for c_idx, val in enumerate(vals, 1):
            cell = ws.cell(r_idx, c_idx, val)
            cell.font = bold_font if c_idx in (1, 2) else body_font
            cell.alignment = Alignment(
                horizontal="center" if c_idx in (1, 2) else "left",
                vertical="top",
                wrap_text=True,
            )
            cell.border = border
            if c_idx == 2:
                if item["winner"] == f"{b_lbl} 更好":
                    cell.fill = fill_b
                elif item["winner"] == f"{c_lbl} 更好":
                    cell.fill = fill_c
                else:
                    cell.fill = fill_tie
        ws.row_dimensions[r_idx].height = 70

    # Sheet 2: 总览与胜率统计
    ws2 = wb.create_sheet("总览与胜率统计")
    ws2.column_dimensions["A"].width = 30
    ws2.column_dimensions["B"].width = 20
    ws2.column_dimensions["C"].width = 20
    ws2.column_dimensions["D"].width = 22
    ws2.column_dimensions["E"].width = 48

    def add_sec(sheet, row, title, ncols=5):
        sheet.merge_cells(start_row=row, start_column=1, end_row=row, end_column=ncols)
        c = sheet.cell(row, 1, title)
        c.fill = sub_fill
        c.font = sub_font
        c.alignment = Alignment(vertical="center")
        sheet.row_dimensions[row].height = 24

    def add_hdr(sheet, row, hdrs):
        for i, hh in enumerate(hdrs, 1):
            c = sheet.cell(row, i, hh)
            c.fill = hdr_fill
            c.font = hdr_font
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            c.border = border
        sheet.row_dimensions[row].height = 24

    def add_row(sheet, row, vals):
        for i, v in enumerate(vals, 1):
            c = sheet.cell(row, i, v)
            c.font = body_font
            c.alignment = Alignment(horizontal="left" if i in (1, len(vals)) else "center", vertical="center", wrap_text=True)
            c.border = border
        sheet.row_dimensions[row].height = 22

    r = 1
    add_sec(ws2, r, f"一、{b_lbl} vs {c_lbl} {n}例同源盲跑纯事实效果胜率总览（已剔除标点/空白风格差异）"); r += 1
    add_hdr(ws2, r, ["对比口径", f"{b_lbl} 更好", f"{c_lbl} 更好", "各有优劣 / 一致", "结论解读"]); r += 1
    add_row(ws2, r, [
        f"全量事实效果（P0+P1+P2，共{n}例）",
        f"{winners[f'{b_lbl} 更好']} ({winners[f'{b_lbl} 更好']/n*100:.1f}%)",
        f"{winners[f'{c_lbl} 更好']} ({winners[f'{c_lbl} 更好']/n*100:.1f}%)",
        f"各有优劣 {winners['各有优劣']} / 一致 {winners['效果完全一致']}",
        "严格对比真实临床事实、数值完整性、病灶零丢失与表述规范性",
    ]); r += 1
    add_row(ws2, r, [
        f"核心临床效果（仅P0+P1，共{n}例）",
        f"{winners_p0p1[f'{b_lbl} 更好']} ({winners_p0p1[f'{b_lbl} 更好']/n*100:.1f}%)",
        f"{winners_p0p1[f'{c_lbl} 更好']} ({winners_p0p1[f'{c_lbl} 更好']/n*100:.1f}%)",
        f"各有优劣 {winners_p0p1['各有优劣']} / 一致 {winners_p0p1['核心效果一致']}",
        "剔除轻度微调与措辞习惯后，核心临床质量分布",
    ]); r += 1
    add_row(ws2, r, [
        "总缺陷频次与加权惩罚分（越低越好）",
        f"{sum(b_sev.values())} 次 / {w1} 分 (P0:{b_sev['P0']}, P1:{b_sev['P1']})",
        f"{sum(c_sev.values())} 次 / {w2} 分 (P0:{c_sev['P0']}, P1:{c_sev['P1']})",
        f"P0差 {c_sev['P0']-b_sev['P0']:+d} | P1差 {c_sev['P1']-b_sev['P1']:+d}",
        "P0=5分, P1=2分, P2=1分",
    ]); r += 2

    add_sec(ws2, r, "二、全缺陷类别对比（按严重度与差值排序）"); r += 1
    add_hdr(ws2, r, ["严重度 & 缺陷类别", f"{b_lbl} 频次", f"{c_lbl} 频次", f"差值 ({c_lbl}-{b_lbl})", "归因说明"]); r += 1
    all_keys = sorted(set(b_all) | set(c_all), key=lambda x: (x[0], -(c_all[x] - b_all[x])))
    for k in all_keys:
        c1, c2 = b_all[k], c_all[k]
        note = f"{c_lbl} 明显退化" if c2 - c1 >= 3 else (f"{c_lbl} 明显改善" if c1 - c2 >= 3 else "基本持平")
        add_row(ws2, r, [f"[{k[0]}] {k[1]}", c1, c2, f"{c2-c1:+d}", note]); r += 1

    # Sheet 3: P0测值缺失与关键失误专题
    ws3 = wb.create_sheet("P0测值缺失与关键失误")
    ws3.column_dimensions["A"].width = 8
    ws3.column_dimensions["B"].width = 14
    ws3.column_dimensions["C"].width = 36
    ws3.column_dimensions["D"].width = 32
    ws3.column_dimensions["E"].width = 44
    ws3.column_dimensions["F"].width = 44
    r = 1
    add_sec(ws3, r, f"{c_lbl} 全部 P0 严重事实缺陷病例清单（共 {len(p0_audit_rows)} 例）", ncols=6); r += 1
    add_hdr(ws3, r, ["序号", "对比结果", f"{c_lbl} P0 失误明细", f"{b_lbl} 同病例表现", f"{c_lbl} 生成报告", "正式报告（GT）"]); r += 1
    for seq_num, win_lbl, cp0, bd, raw_s, g2_s, gt_s in p0_audit_rows:
        cp0_str = "\n".join(f"• {x[1]}：{x[2]}" for x in cp0)
        bd_str = "\n".join(f"[{x[0]}] {x[1]}：{x[2]}" for x in bd) if bd else "无明显缺陷（v1正确）"
        for ci, val in enumerate([seq_num, win_lbl, cp0_str, bd_str, g2_s, gt_s], 1):
            cell = ws3.cell(r, ci, val)
            cell.font = bold_font if ci in (1, 2) else body_font
            cell.alignment = Alignment(horizontal="center" if ci in (1, 2) else "left", vertical="top", wrap_text=True)
            cell.border = border
        ws3.row_dimensions[r].height = 68
        r += 1

    Path(args.out_xlsx).parent.mkdir(parents=True, exist_ok=True)
    wb.save(args.out_xlsx)
    print(f"\nSaved factual Excel: {args.out_xlsx} ({len(diff_rows)} effect-diff rows, {len(p0_audit_rows)} P0-affected cases)")


if __name__ == "__main__":
    main()
