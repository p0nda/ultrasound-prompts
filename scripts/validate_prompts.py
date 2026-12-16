#!/usr/bin/env python3
"""Automated contract, schema, example, and backward-compatibility validator for v2/ and v3/."""

import hashlib
import json
import re
from pathlib import Path

import jsonschema
import openpyxl

ROOT = Path(__file__).resolve().parent.parent
V2_DIR = ROOT / "v2"
V3_DIR = ROOT / "v3"

V3_ALLOWED_HEADERS = {
    "【检查途径】", "【子宫】", "【左子宫】", "【右子宫】",
    "【内膜】", "【IUD】", "【宫颈】", "【切口】", "【子宫/宫腔病灶】",
    "【右侧附件】", "【左侧附件】", "【其他盆腔所见】", "【盆腔积液】", "【超声提示】",
}


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def split_non_json(txt: str) -> str:
    return "\n".join(
        p if i == 0 else p.split("```", 1)[1]
        for i, p in enumerate(txt.split("```json"))
        if i == 0 or "```" in p
    )


def extract_json_blocks(txt: str) -> list[str]:
    return [part.split("```", 1)[0].strip() for part in txt.split("```json")[1:]]


def check_v2(validator):
    for a, b in [("clean_v2.md", "clean_v2.txt"), ("generation_v2.md", "generation_v2.txt"), ("schema_v2.json", "schema_v2.txt")]:
        pa, pb = V2_DIR / a, V2_DIR / b
        assert pa.exists() and pb.exists(), f"Missing v2 mirror pair: {a}, {b}"
        assert sha256(pa) == sha256(pb), f"v2 mirror mismatch: {a} != {b}"

    c_txt = (V2_DIR / "clean_v2.md").read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{voiceInfo}", "<原始口述>", "</原始口述>", "processed_text"]:
        assert req in c_txt, f"clean_v2.md missing: {req}"
    c_ph = sorted(set(re.findall(r"\{[^{}\":\s]+\}", split_non_json(c_txt))))
    assert c_ph == ["{voiceInfo}"], f"clean_v2.md stray placeholders: {c_ph}"
    for blk in extract_json_blocks(c_txt):
        validator.validate(json.loads(blk))

    g_txt = (V2_DIR / "generation_v2.md").read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{templateInfo}", "{voiceInfo}", "findings", "conclusion", "thinkOut"]:
        assert req in g_txt, f"generation_v2.md missing: {req}"
    g_ph = sorted(set(re.findall(r"\{[^{}\":\s]+\}", split_non_json(g_txt))))
    assert g_ph == ["{templateInfo}", "{voiceInfo}"], f"generation_v2.md stray placeholders: {g_ph}"
    for blk in extract_json_blocks(g_txt):
        obj = json.loads(blk)
        assert set(obj.keys()) == {"findings", "conclusion", "thinkOut"}
        assert len(obj["thinkOut"]) <= 40

    # Verify v2.1.0 backward compat
    xlsx21 = ROOT / "results/v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx"
    wb21 = openpyxl.load_workbook(xlsx21, data_only=True, read_only=True)
    ws21 = wb21["语音直跑汇总"]
    p21 = 0
    for row in ws21.iter_rows(min_row=2, values_only=True):
        if not row[3]:
            continue
        inner = json.loads(row[3])
        validator.validate(inner if "processed_text" in inner else {"processed_text": inner})
        p21 += 1
    wb21.close()
    print(f"[PASS] v2/ validation OK (mirrors, contracts, examples, {p21}/14 v2.1.0 backward compat).")


def check_v3():
    for a, b in [("doc_spec_v3.md", "doc_spec_v3.txt"), ("clean_v3.md", "clean_v3.txt"), ("generation_v3.md", "generation_v3.txt")]:
        pa, pb = V3_DIR / a, V3_DIR / b
        assert pa.exists() and pb.exists(), f"Missing v3 mirror pair: {a}, {b}"
        assert sha256(pa) == sha256(pb), f"v3 mirror mismatch: {a} != {b}"

    clean_path = V3_DIR / "clean_v3.md"
    clean_bytes = clean_path.stat().st_size
    assert clean_bytes < 30000, f"v3/clean_v3.md too large ({clean_bytes} bytes >= 30KB)"
    c_txt = clean_path.read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{voiceInfo}", "<原始口述>", "</原始口述>", "thinkOut", "processed_text"]:
        assert req in c_txt, f"clean_v3.md missing required token: {req}"
    c_ph = sorted(set(re.findall(r"\{[^{}\":\s]+\}", split_non_json(c_txt))))
    assert c_ph == ["{voiceInfo}"], f"clean_v3.md stray placeholders: {c_ph}"

    c_blocks = extract_json_blocks(c_txt)
    assert len(c_blocks) >= 6, f"Expected >= 6 json examples in clean_v3.md, got {len(c_blocks)}"
    for idx, blk in enumerate(c_blocks, 1):
        obj = json.loads(blk)
        assert set(obj.keys()) == {"thinkOut", "processed_text"}, f"clean_v3 example {idx} keys mismatch: {obj.keys()}"
        assert list(obj.keys())[0] == "thinkOut", f"clean_v3 example {idx} must put thinkOut before processed_text"
        assert len(obj["thinkOut"].strip()) > 0, f"clean_v3 example {idx} thinkOut empty"
        pt = obj["processed_text"]
        assert isinstance(pt, str) and "【子宫】" in pt, f"clean_v3 example {idx} invalid processed_text"
        for hdr in re.findall(r"【[^】]+】", pt):
            assert hdr in V3_ALLOWED_HEADERS, f"clean_v3 example {idx} unknown header {hdr}"
        assert "null" not in pt.lower() and "四五公分" not in pt, f"clean_v3 example {idx} leaked disallowed text"

    gen_path = V3_DIR / "generation_v3.md"
    g_txt = gen_path.read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{templateInfo}", "{voiceInfo}", "findings", "conclusion", "thinkOut"]:
        assert req in g_txt, f"generation_v3.md missing required token: {req}"
    g_ph = sorted(set(re.findall(r"\{[^{}\":\s]+\}", split_non_json(g_txt))))
    assert g_ph == ["{templateInfo}", "{voiceInfo}"], f"generation_v3.md stray placeholders: {g_ph}"

    g_blocks = extract_json_blocks(g_txt)
    assert len(g_blocks) >= 3, f"Expected >= 3 json examples in generation_v3.md, got {len(g_blocks)}"
    for idx, blk in enumerate(g_blocks, 1):
        obj = json.loads(blk)
        assert set(obj.keys()) == {"findings", "conclusion", "thinkOut"}, f"generation_v3 example {idx} keys mismatch"
        assert len(obj["thinkOut"]) <= 40, f"generation_v3 example {idx} thinkOut too long: {len(obj['thinkOut'])}"
        assert obj["conclusion"].strip() != "", f"generation_v3 example {idx} must not leave conclusion empty"
        assert "外侧无回声" not in obj["findings"] and "大小mm" not in obj["findings"] and "公分" not in obj["findings"]
        assert "【其他盆腔所见】" not in obj["findings"], f"generation_v3 example {idx} leaked 【其他盆腔所见】"
        assert "子宫回声：质地" not in obj["findings"], f"generation_v3 example {idx} leaked invalid echo slot"
        assert "【盆腔积液】：有" not in obj["findings"], f"generation_v3 example {idx} leaked 【盆腔积液】：有"
        assert not re.search(r"卵巢[：:]\s*隐约见[：:]", obj["findings"]), f"generation_v3 example {idx} leaked double colon 隐约见"
        assert not re.search(r"O-RADS[：:]\s*\d+\s+类", obj["conclusion"]), f"generation_v3 example {idx} has space in O-RADS"

    # Ensure zero myoma auto-linking rule crept into generation_v3.md
    assert "不因存在肌瘤而擅自改为" in g_txt, "generation_v3.md missing explicit anti-overfitting myoma guard"
    print(f"[PASS] v3/ validation OK (clean_v3.md={clean_bytes}B, generation_v3.md={gen_path.stat().st_size}B, {len(c_blocks)} clean examples, {len(g_blocks)} gen examples).")


def check_v4():
    v4_dir = ROOT / "v4"
    pa, pb = v4_dir / "generation_v4.md", v4_dir / "generation_v4.txt"
    assert pa.exists() and pb.exists(), "Missing v4 mirror pair: generation_v4.md / .txt"
    assert sha256(pa) == sha256(pb), "v4 mirror mismatch: generation_v4.md != generation_v4.txt"

    g_txt = pa.read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{voiceInfo}", "[下拉:", "[填数]", "findings", "conclusion", "thinkOut"]:
        assert req in g_txt, f"generation_v4.md missing required token: {req}"
    g_ph = sorted(set(re.findall(r"\{[^{}\":\s]+\}", split_non_json(g_txt))))
    assert g_ph == ["{voiceInfo}"], f"generation_v4.md stray placeholders: {g_ph}"

    g_blocks = extract_json_blocks(g_txt)
    assert len(g_blocks) >= 2, f"Expected >= 2 json examples in generation_v4.md, got {len(g_blocks)}"
    for idx, blk in enumerate(g_blocks, 1):
        obj = json.loads(blk)
        assert set(obj.keys()) == {"findings", "conclusion", "thinkOut"}, f"generation_v4 example {idx} keys mismatch"
        assert len(obj["thinkOut"]) <= 40, f"generation_v4 example {idx} thinkOut too long: {len(obj['thinkOut'])}"
        assert obj["conclusion"].strip() != "", f"generation_v4 example {idx} must not leave conclusion empty"
        for bad in ["[下拉:", "[填数]", "<<锚点", "外侧无回声", "大小mm", "公分", "【其他盆腔所见】", "子宫回声：质地", "【盆腔积液】：有"]:
            assert bad not in obj["findings"], f"generation_v4 example {idx} leaked disallowed token {bad}"
        assert not re.search(r"卵巢[：:]\s*隐约见[：:]", obj["findings"]), f"generation_v4 example {idx} leaked double colon 隐约见"
        assert not re.search(r"O-RADS[：:]\s*\d+\s+类", obj["conclusion"]), f"generation_v4 example {idx} has space in O-RADS"

    assert "不因存在肌瘤而擅自改为" in g_txt, "generation_v4.md missing explicit anti-overfitting myoma guard"
    print(f"[PASS] v4/ validation OK (generation_v4.md={pa.stat().st_size}B, {len(g_blocks)} gen examples, self-contained dropdown template).")


def check_no_orads_period_nitpick():
    targets = [
        ROOT / "scripts/evaluate_batch.py",
        ROOT / "analyses/v2.0.1/run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md",
        ROOT / "analyses/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md",
        ROOT / "analyses/v3.0.0/dtt_and_356gt_template_strategy_analysis.md",
        ROOT / "analyses/v3.0.0/run-5fadfea2_v3.0.0_vs_v1.0.0_and_v2.0.1_analysis_356cases.md",
        ROOT / "analyses/v3.0.1/run-fac52aad-vs-f4677e31_v3.0.1_vs_v1.0.0_analysis_356cases.md",
        ROOT / "analyses/v3.0.2/run-ea7c1b1d-vs-f4677e31_v3.0.2_vs_v1.0.0_analysis_356cases.md",
    ]
    for t in targets:
        txt = t.read_text(encoding="utf-8")
        assert "。（O-RADS" not in txt and "句号位置" not in txt, f"Disallowed O-RADS period nitpick in {t}"
    print("[PASS] Zero O-RADS period-placement nitpicks across evaluator and analyses.")


def main():
    schema = json.loads((V2_DIR / "schema_v2.json").read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator.check_schema(schema)
    validator = jsonschema.Draft202012Validator(schema)
    check_v2(validator)
    check_v3()
    check_v4()
    check_no_orads_period_nitpick()
    print("\nALL v2, v3 & v4 VALIDATIONS PASSED.")


if __name__ == "__main__":
    main()
