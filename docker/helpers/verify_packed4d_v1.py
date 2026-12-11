# -*- coding: utf-8 -*-
"""packed4D 命中断言仪器 v1（N5・裁136/审查-v1:160・Task2.11・LMCache PR4731 修补版核验）。

判据（原版零命中⇒修补版必须命中）：
  stock 模式：模块 sha==provenance.base_file_sha256＋核心判别针**全零命中**（原版无 PR4731 回移）。
  patched 模式：模块 sha==provenance.patched_file_sha256＋核心判别针**逐件必命中**（修补版含回移）。
  sha 不符⇒fail-closed 红（不论命中与否・防 unknown 本地改动・与 install.py:78-82 同口径）。
核心判别针（patch 纯新增标识符・stock  guaranteed 无・本轮 patch +行现读）：
  _SubpagedPackedAttentionViewEdit（规则类）／_synthetic_packed_content_size（几何函数）／
  subpaged-packed-attention-view（规则 name 串）。辅助针 4731（PR 注释・弱・仅披露不计放行）。
  注：粗标记 packed4D/packed_4d 字面量在 patched 模块零命中（本轮普查）⇒不可作判别针；须用新增标识符。

用法：python -B verify_packed4d_v1.py --module <kv_cache_group_edits.py> --provenance <json> \
        --mode stock|patched --out <dir> [--selftest]
  输出 <--out>/packed4d-verify-<mode>.json。真实 wheel 模块候 build 面在场；制备期对仓内 vendored patched 件
  （patches/kv_cache_group_edits.py・sha bc60b1cd 已核）跑 patched 正控＋反演 stock 件跑 stock 负控。

★审查记录（§3.5・审查人＝Task2.11 制备会话・2026-11-20・结论＝可跑）：
逻辑审查：判据纯函数化（evaluate 喂模块字节＋provenance⇒负控可喂合成件）；sha 不符早退红（真失败才触发）；
  命中计数逐针 len 派生；stock 全零／patched 逐件必中（不把没测到当测到・缺针即红）；
  幂等＝固定名输出（镜像内构建产物・档案另 vN 由收口复制）；selftest 负控带「篡改真生效」前置断言。
安全审查：无网络无 docker 无 git 无 nvidia-smi 无 ssh 无 CUDA；只读 module/provenance；写仅 --out（＋selftest 沙箱）；
  全 I/O UTF-8；不删不改被审件；无凭据；路径参数化；subprocess 无。
遗留风险：stock 真值候 wheel 在场（制备期用 patch 反演件・sha 对 base_file_sha 自证）；
  核心判别针依赖 patch 纯新增性质（若上游 0.5.5 后续版本自带同名标识符则 stock 零命中假红⇒须随 wheel 版本重核针）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import sys

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

CORE_NEEDLES = ["_SubpagedPackedAttentionViewEdit", "_synthetic_packed_content_size", "subpaged-packed-attention-view"]
AUX_NEEDLES = ["4731"]


def sha_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def evaluate(module_bytes: bytes, prov: dict, mode: str):
    sha = sha_bytes(module_bytes)
    text = module_bytes.decode("utf-8", "replace")
    core_hits = {n: text.count(n) for n in CORE_NEEDLES}
    aux_hits = {n: text.count(n) for n in AUX_NEEDLES}
    if mode == "stock":
        expected = prov["base_file_sha256"]
        sha_ok = sha == expected
        # stock：核心针全零命中
        needles_ok = all(c == 0 for c in core_hits.values())
        verdict_ok = sha_ok and needles_ok
        why = []
        if not sha_ok:
            why.append("sha≠base_file_sha256（unknown 件拒）")
        if not needles_ok:
            why.append("stock 件核心针非零命中（含回移标识符⇒非原版）")
    elif mode == "patched":
        expected = prov["patched_file_sha256"]
        sha_ok = sha == expected
        # patched：核心针逐件必命中
        needles_ok = all(c > 0 for c in core_hits.values())
        verdict_ok = sha_ok and needles_ok
        why = []
        if not sha_ok:
            why.append("sha≠patched_file_sha256（未修补或篡改）")
        if not needles_ok:
            why.append("patched 件核心针有零命中（回移缺失）")
    else:
        raise ValueError("mode 须 stock|patched")
    return {"ok": verdict_ok, "mode": mode, "module_sha256": sha, "expected_sha256": expected,
            "sha_ok": sha_ok, "core_needle_hits": core_hits, "aux_needle_hits": aux_hits,
            "core_needles_ok": needles_ok, "why": why}


def selftest(out_dir):
    box = pathlib.Path(out_dir) / "沙箱-packed4d"
    box.mkdir(parents=True, exist_ok=True)
    base_content = b"# stock kv_cache_group_edits\nimport torch\nclass ExistingRule:\n    pass\n"
    patched_content = base_content + (
        b"\n# Local adaptation of LMCache PR #4731\n"
        b"def _synthetic_packed_content_size(elems_per_page, block_size):\n    return elems_per_page\n"
        b"class _SubpagedPackedAttentionViewEdit:\n    name = 'subpaged-packed-attention-view'\n"
    )
    prov = {"base_file_sha256": sha_bytes(base_content),
            "patched_file_sha256": sha_bytes(patched_content),
            "patch_sha256": "0" * 64, "module_path": "lmcache/integration/vllm/kv_cache_group_edits.py"}
    cases = []
    # 正控1：stock 件 stock 模式⇒绿（零命中＋sha 等）
    r = evaluate(base_content, prov, "stock")
    cases.append({"case": "正控1-stock件stock模式", "kind": "positive", "ok": r["ok"],
                  "expect_ok": True, "pass": r["ok"] is True})
    # 正控2：patched 件 patched 模式⇒绿（必命中＋sha 等）
    r = evaluate(patched_content, prov, "patched")
    cases.append({"case": "正控2-patched件patched模式", "kind": "positive", "ok": r["ok"],
                  "expect_ok": True, "pass": r["ok"] is True})
    # 负控1：patched 件喂 stock 模式⇒红（核心针非零）
    r = evaluate(patched_content, prov, "stock")
    cases.append({"case": "负控1-patched件喂stock须红", "kind": "negative", "ok": r["ok"],
                  "expect_ok": False, "pass": r["ok"] is False, "why": r["why"]})
    # 负控2：stock 件喂 patched 模式⇒红（核心针零命中）
    r = evaluate(base_content, prov, "patched")
    cases.append({"case": "负控2-stock件喂patched须红", "kind": "negative", "ok": r["ok"],
                  "expect_ok": False, "pass": r["ok"] is False, "why": r["why"]})
    # 负控3：sha 篡改（等长）⇒红（不论模式）
    tam = patched_content[:-1] + bytes([patched_content[-1] ^ 0x01])
    assert len(tam) == len(patched_content) and tam != patched_content, "篡改须等长且命中"
    r = evaluate(tam, prov, "patched")
    cases.append({"case": "负控3-sha等长篡改须红", "kind": "negative", "ok": r["ok"],
                  "expect_ok": False, "pass": r["ok"] is False, "sha_ok": r["sha_ok"]})
    # 负控4：patched 缺一个核心针（合成删类名）⇒红（逐件必中判别力）
    partial = patched_content.replace(b"_SubpagedPackedAttentionViewEdit", b"_RenamedClass")
    assert partial != patched_content and b"_SubpagedPackedAttentionViewEdit" not in partial
    prov2 = dict(prov, patched_file_sha256=sha_bytes(partial))
    r = evaluate(partial, prov2, "patched")
    cases.append({"case": "负控4-patched缺核心针须红", "kind": "negative", "ok": r["ok"],
                  "expect_ok": False, "pass": r["ok"] is False, "core_hits": r["core_needle_hits"]})
    return cases


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--module")
    ap.add_argument("--provenance")
    ap.add_argument("--mode", choices=["stock", "patched"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    if args.selftest:
        cases = selftest(out)
        payload = {"instrument": "verify_packed4d_v1", "selftest": {
            "cases": cases, "total": len(cases), "passed": sum(1 for c in cases if c["pass"]),
            "positive_n": sum(1 for c in cases if c["kind"] == "positive"),
            "negative_n": sum(1 for c in cases if c["kind"] == "negative")}}
        payload["selftest_ok"] = payload["selftest"]["passed"] == len(cases)
        payload["ok"] = payload["selftest_ok"]
        fp = out / "packed4d-selftest.json"
        fp.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        for c in cases:
            print(" ", c["case"], "PASS" if c["pass"] else "FAIL")
        print("自检 %d/%d（正控 %d・负控 %d）" % (payload["selftest"]["passed"], payload["selftest"]["total"],
              payload["selftest"]["positive_n"], payload["selftest"]["negative_n"]),
              "SELFTEST_GREEN" if payload["selftest_ok"] else "SELFTEST_RED")
        print("证据件", str(fp))
        return 0 if payload["ok"] else 1
    if not (args.module and args.provenance and args.mode):
        print("非 selftest 须 --module --provenance --mode")
        return 2
    prov = json.loads(pathlib.Path(args.provenance).read_text(encoding="utf-8"))
    module_bytes = pathlib.Path(args.module).read_bytes()
    res = evaluate(module_bytes, prov, args.mode)
    res["instrument"] = "verify_packed4d_v1"
    res["module"] = args.module
    res["provenance"] = args.provenance
    fp = out / ("packed4d-verify-%s.json" % args.mode)
    fp.write_text(json.dumps(res, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("模式", args.mode, "sha_ok", res["sha_ok"], "核心针命中", res["core_needle_hits"])
    print("辅助针", res["aux_needle_hits"], "（仅披露）")
    print("PACKED4D_%s_GREEN" % args.mode.upper() if res["ok"] else "PACKED4D_%s_RED" % args.mode.upper(),
          res["why"])
    print("证据件", str(fp))
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())