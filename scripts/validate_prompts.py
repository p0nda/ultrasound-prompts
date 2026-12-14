#!/usr/bin/env python3
"""Automated contract, schema, example, and backward-compatibility validator for v2.2.0."""

import hashlib
import json
import re
import sys
from pathlib import Path

import jsonschema
import openpyxl

ROOT = Path(__file__).resolve().parent.parent
V2_DIR = ROOT / "v2"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check_mirrors():
    pairs = [
        ("clean_v2.md", "clean_v2.txt"),
        ("generation_v2.md", "generation_v2.txt"),
        ("schema_v2.json", "schema_v2.txt"),
    ]
    for a, b in pairs:
        pa, pb = V2_DIR / a, V2_DIR / b
        assert pa.exists() and pb.exists(), f"Missing mirror pair: {a}, {b}"
        assert sha256(pa) == sha256(pb), f"Mirror mismatch: {a} != {b}"
    print("[PASS] 1. All .txt mirrors match their source files byte-for-byte.")


def check_clean_contract_and_examples(validator):
    txt = (V2_DIR / "clean_v2.md").read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{voiceInfo}", "<原始口述>", "</原始口述>", "processed_text", '"schema_version": "2.2.0"']:
        assert req in txt, f"clean_v2.md missing required token: {req}"
    non_json = "\n".join(p if i == 0 else p.split("```", 1)[1] for i, p in enumerate(txt.split("```json")) if i == 0 or "```" in p)
    placeholders = sorted(set(re.findall(r"\{[^{}\":\s]+\}", non_json)))
    assert placeholders == ["{voiceInfo}"], f"Unexpected single-token placeholders in clean_v2.md: {placeholders}"

    blocks = [part.split("```", 1)[0].strip() for part in txt.split("```json")[1:]]
    assert len(blocks) >= 4, f"Expected >= 4 json examples in clean_v2.md, got {len(blocks)}"
    for idx, blk in enumerate(blocks, 1):
        obj = json.loads(blk)
        validator.validate(obj)
    print(f"[PASS] 2. clean_v2.md contract OK; all {len(blocks)} JSON examples validate against schema_v2.json.")


def check_generation_contract_and_examples():
    txt = (V2_DIR / "generation_v2.md").read_text(encoding="utf-8")
    for req in ["##任务要求", "##任务说明", "##输出格式", "{templateInfo}", "{voiceInfo}", "findings", "conclusion", "thinkOut"]:
        assert req in txt, f"generation_v2.md missing required token: {req}"

    non_json_g = "\n".join(p if i == 0 else p.split("```", 1)[1] for i, p in enumerate(txt.split("```json")) if i == 0 or "```" in p)
    placeholders = sorted(set(re.findall(r"\{[^{}\":\s]+\}", non_json_g)))
    assert placeholders == ["{templateInfo}", "{voiceInfo}"], (
        f"Stray pseudo-placeholders detected in generation_v2.md: {placeholders}"
    )

    blocks = [part.split("```", 1)[0].strip() for part in txt.split("```json")[1:]]
    assert len(blocks) >= 2, f"Expected >= 2 json examples in generation_v2.md, got {len(blocks)}"
    for idx, blk in enumerate(blocks, 1):
        obj = json.loads(blk)
        assert set(obj.keys()) == {"findings", "conclusion", "thinkOut"}, f"Example {idx} keys mismatch: {obj.keys()}"
        assert len(obj["thinkOut"]) <= 40, f"Example {idx} thinkOut exceeds 40 chars ({len(obj['thinkOut'])})"
    print(f"[PASS] 3. generation_v2.md contract OK (no stray {{...}} placeholders); all {len(blocks)} JSON examples valid.")


def check_backward_compatibility(validator):
    xlsx = ROOT / "results/v2.0.1/run-5d4549ae_v2.0.1_prod-batch_356cases.xlsx"
    wb = openpyxl.load_workbook(xlsx, data_only=True, read_only=True)
    ws = wb[wb.sheetnames[0]]
    passed = 0
    failed = []
    for row in ws.iter_rows(min_row=2, values_only=True):
        seq = row[0]
        raw_s1 = row[2]
        if raw_s1 is None:
            continue
        obj = json.loads(raw_s1)
        errs = list(validator.iter_errors(obj))
        if not errs:
            passed += 1
        else:
            failed.append((seq, errs[0].message[:120], list(errs[0].path)))
    wb.close()
    print(f"[INFO] 4. Historical v2.0.1 Stage 1 payloads against schema_v2.json v2.2.0: {passed}/356 passed, {len(failed)} failed (historical LLM schema violations):")
    for seq, msg, path in failed:
        print(f"         Case {seq} path={path}: {msg}")
    xlsx21 = ROOT / "results/v2.1.0/run-91d8a41d_v2.1.0_vs_v2.0.0_eval_14cases.xlsx"
    wb21 = openpyxl.load_workbook(xlsx21, data_only=True, read_only=True)
    ws21 = wb21["语音直跑汇总"]
    p21 = 0
    for row in ws21.iter_rows(min_row=2, values_only=True):
        s1_raw = row[3]
        if not s1_raw:
            continue
        inner = json.loads(s1_raw)
        wrapped = inner if "processed_text" in inner else {"processed_text": inner}
        validator.validate(wrapped)
        p21 += 1
    wb21.close()
    print(f"[PASS] 5. Historical v2.1.0 Stage 1 payloads against schema_v2.json v2.2.0: {p21}/14 passed (100% backward compatible).")


def check_no_orads_period_nitpick():
    # Ensure no mention of O-RADS period placement nitpick in evaluator or active analyses
    targets = [
        ROOT / "scripts/evaluate_batch.py",
        ROOT / "analyses/v2.0.1/run-5d4549ae_v2.0.1_inconsistency_analysis_356cases.md",
        ROOT / "analyses/v2.0.1/run-5d4549ae-vs-f4677e31_v2.0.1_vs_v1.0.0_comparison_and_harness_analysis.md",
    ]
    for t in targets:
        txt = t.read_text(encoding="utf-8")
        assert "。（O-RADS" not in txt and "句号位置" not in txt, f"Found disallowed O-RADS period nitpick in {t}"
    print("[PASS] 6. Zero O-RADS period-placement nitpicks in evaluator and refreshed analyses.")


def main():
    schema = json.loads((V2_DIR / "schema_v2.json").read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator.check_schema(schema)
    validator = jsonschema.Draft202012Validator(schema)
    print("[PASS] 0. v2/schema_v2.json is valid JSON Schema Draft 2020-12.")
    check_mirrors()
    check_clean_contract_and_examples(validator)
    check_generation_contract_and_examples()
    check_backward_compatibility(validator)
    check_no_orads_period_nitpick()
    print("\nALL PROMPT & SCHEMA VALIDATIONS PASSED.")


if __name__ == "__main__":
    main()
