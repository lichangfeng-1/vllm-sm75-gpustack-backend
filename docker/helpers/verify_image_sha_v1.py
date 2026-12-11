# -*- coding: utf-8 -*-
"""镜像内 sha256 对拍仪器 v1（门v4 三判据 git-free 镜像内消费・裁159§二甲・Task2.11）。

由 tools/hc_tp_owned236_gate_v4.py（本地 git 版・冻结只读）派生为镜像内变体：
  镜像非 git 仓⇒B2 不用 git cat-file HEAD blob，改读 staged blobs 目录（docker/patch-series-v8/ours|base）；
  复用 L1 原语 sha_bytes/lf（与 gate_v4/apply_patches_v2 同口径・LF 归一）；L3 本轮断言（镜像内输入完整性）。
核 patch 输入完整性（非合并输出）：
  判据①我方漂移门：78 件 ours blob LF sha==manifest.ours_sha256＋内容臂 modify 46 件 ours!=theirs。
  判据②基线漂移门：modify 46 件 base blob LF sha==manifest.base_sha256＋pristine 目标 LF sha==manifest.theirs_sha256。
  判据③划分一致性门：scope v4 owned 集合==manifest targets 集合（三方相等之 scope/manifest 两方；表第三方面候本地 gate_v4）。
  new 件 path-collision：纯新增目标在 pristine 不得存在（与 apply_patches_v2 同拒）。
fail-closed：任何 missing/diff/collision⇒rc=1（零放行）。rc=0 不算结论，须读 JSON 逐面 ok。

用法：python -B verify_image_sha_v1.py --manifest <json> --blobs <dir> --pristine <包根> \
        [--scope <gate-scope-v4.json>] --out <dir> [--selftest]
  --pristine 指包根（manifest target 相对此・config/cache.py）；--blobs 指含 base/ours 子目录的 patch-series-v8 根。
  输出 <--out>/image-sha-verify.json（固定名・镜像内构建产物・非档案证据件；档案落盘另 vN 由收口步复制）。

★审查记录（§3.5・审查人＝Task2.11 制备会话・2026-11-20・结论＝可跑）：
逻辑审查：判据纯函数化（check_ours/check_base_theirs/check_scope 喂数据⇒负控可喂合成篡改副本）；
  缺件显式 MISSING/None 不入 ok 计数（不把没测到当测到）；内容臂缺件不计 ok；计数 len 派生非硬编码；
  幂等＝固定名输出覆盖式（镜像内构建产物非档案・档案永不改写另 vN 由收口复制保证）；
  失败早退＝任何面 red⇒overall ok=False⇒rc=1（真失败才触发）；selftest 负控带「篡改真生效」前置断言（等长且命中）。
安全审查：无网络无 docker 无 git 无 nvidia-smi 无 ssh 无 CUDA；只读 manifest/blobs/pristine/scope；
  写仅 --out 目录（image-sha-verify.json＋selftest 沙箱篡改副本）；全 I/O UTF-8；不删不改任何被审件；无凭据；
  路径参数化（无硬编码绝对路径・镜像内可移植）；subprocess 无（纯 pathlib/hashlib）。
遗留风险：pristine 须新鲜未打补丁副本（builder 已打补丁件不可用于 theirs 核・Dockerfile sha-verify 段 COPY 新鲜件）；
  表第三方面（v8 owned 面 target 集合）镜像内未 COPY 表⇒三方相等降为 scope/manifest 两方（完整三方候本地 gate_v4・披露）。
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import pathlib
import sys

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def sha_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def lf(b: bytes) -> bytes:
    return b.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def file_lf_sha(fp: pathlib.Path):
    if not fp.is_file():
        return None
    return sha_bytes(lf(fp.read_bytes()))


def check_ours(entries, blobs):
    """判据①：78 件 ours blob LF sha==manifest.ours＋内容臂 modify ours!=theirs。"""
    ok, missing, diff = [], [], []
    for e in entries:
        fp = blobs / e["ours_blob"]
        g = file_lf_sha(fp)
        if g is None:
            missing.append({"target": e["target"], "blob": e["ours_blob"]})
        elif g != e["ours_sha256"]:
            diff.append({"target": e["target"], "want": e["ours_sha256"], "got": g})
        else:
            ok.append(e["target"])
    content_ok, zero_delta, content_missing = [], [], []
    for e in entries:
        if e["kind"] != "modify":
            continue
        g = file_lf_sha(blobs / e["ours_blob"])
        if g is None:
            content_missing.append(e["target"])
        elif g == e["theirs_sha256"]:
            zero_delta.append({"target": e["target"], "why": "ours==theirs（我方增量丢或冻错面）"})
        else:
            content_ok.append(e["target"])
    n_mod = sum(1 for e in entries if e["kind"] == "modify")
    return {"ok": not missing and not diff and not zero_delta and not content_missing,
            "ok_n": len(ok), "missing_n": len(missing), "diff_n": len(diff),
            "missing": missing, "diff": diff,
            "content_arm_ok_n": len(content_ok), "content_arm_expected_n": n_mod,
            "content_arm_missing_n": len(content_missing), "zero_delta": zero_delta}


def check_base_theirs(entries, blobs, pristine):
    """判据②：modify base blob==base_sha＋pristine 目标==theirs_sha；new path-collision。"""
    base_ok, base_missing, base_diff = [], [], []
    theirs_ok, theirs_missing, theirs_diff = [], [], []
    collision = []
    for e in entries:
        t = e["target"]
        if e["kind"] == "modify":
            bfp = blobs / e["base_blob"]
            bg = file_lf_sha(bfp)
            if bg is None:
                base_missing.append({"target": t, "blob": e["base_blob"]})
            elif bg != e["base_sha256"]:
                base_diff.append({"target": t, "want": e["base_sha256"], "got": bg})
            else:
                base_ok.append(t)
            tfp = pristine / t
            tg = file_lf_sha(tfp)
            if tg is None:
                theirs_missing.append({"target": t})
            elif tg != e["theirs_sha256"]:
                theirs_diff.append({"target": t, "want": e["theirs_sha256"], "got": tg})
            else:
                theirs_ok.append(t)
        else:  # new
            if (pristine / t).exists():
                collision.append({"target": t, "why": "纯新增目标在 pristine 已存在"})
    return {"ok": not base_missing and not base_diff and not theirs_missing and not theirs_diff and not collision,
            "base_ok_n": len(base_ok), "base_missing_n": len(base_missing), "base_diff_n": len(base_diff),
            "base_missing": base_missing, "base_diff": base_diff,
            "theirs_ok_n": len(theirs_ok), "theirs_missing_n": len(theirs_missing), "theirs_diff_n": len(theirs_diff),
            "theirs_missing": theirs_missing, "theirs_diff": theirs_diff,
            "path_collision": collision}


def check_scope(scope_owned, entries):
    """判据③：scope owned 集合==manifest targets 集合（两方相等・表第三方面候本地 gate_v4）。"""
    s_scope = set(scope_owned)
    s_manifest = {e["target"] for e in entries}
    d = sorted(s_scope - s_manifest) + sorted(s_manifest - s_scope)
    return {"ok": not d, "scope_n": len(s_scope), "manifest_n": len(s_manifest),
            "scope_vs_manifest_diff": d}


def run(manifest_path, blobs, pristine, scope_path):
    series = json.loads(pathlib.Path(manifest_path).read_text(encoding="utf-8"))
    entries = series["entries"]
    res = {"ours": check_ours(entries, blobs),
           "base_theirs": check_base_theirs(entries, blobs, pristine)}
    if scope_path:
        scope = json.loads(pathlib.Path(scope_path).read_text(encoding="utf-8"))
        res["scope"] = check_scope(scope["owned"], entries)
    else:
        res["scope"] = {"ok": True, "skipped": "未提供 --scope（披露・非放行）"}
    hard = [k for k in ("ours", "base_theirs") if not res[k]["ok"]]
    if scope_path and not res["scope"]["ok"]:
        hard.append("scope")
    res["hard_red"] = hard
    res["ok"] = not hard
    res["entries_n"] = len(entries)
    res["modify_n"] = sum(1 for e in entries if e["kind"] == "modify")
    res["new_n"] = sum(1 for e in entries if e["kind"] == "new")
    return res, entries


def selftest(manifest_path, blobs, pristine, scope_path, out_dir):
    """负控带「篡改真生效」前置断言；正控核内容。沙箱篡改副本不触被审件。"""
    res, entries = run(manifest_path, blobs, pristine, scope_path)
    cases = [{"gate": "all", "case": "正控-现态", "kind": "positive",
              "ok": res["ok"], "expect_ok": True, "pass": res["ok"] is True}]
    box = pathlib.Path(out_dir) / "沙箱-sha对拍"
    box.mkdir(parents=True, exist_ok=True)
    m0 = next(e for e in entries if e["kind"] == "modify")

    # 负控1：ours blob 等长篡改⇒判据①红
    src = blobs / m0["ours_blob"]
    ob = src.read_bytes()
    assert len(ob) > 0
    tam = ob[:-1] + bytes([ob[-1] ^ 0x01])
    assert len(tam) == len(ob) and tam != ob, "篡改须等长且命中"
    b1 = box / "blobs-ours篡改"
    (b1 / m0["ours_blob"]).parent.mkdir(parents=True, exist_ok=True)
    (b1 / m0["ours_blob"]).write_bytes(tam)
    # 其余 blob 用真实件硬链接式复制（仅篡改件不同）
    for e in entries:
        for key in ("ours_blob", "base_blob"):
            if e.get(key) and e[key] != m0["ours_blob"]:
                dst = b1 / e[key]
                if not dst.exists():
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes((blobs / e[key]).read_bytes())
    t = check_ours(entries, b1)
    cases.append({"gate": "ours", "case": "负控1-ours blob等长篡改", "kind": "negative",
                  "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False, "diff_named": t["diff"]})

    # 负控2：pristine theirs 目标篡改⇒判据②红
    p1 = box / "pristine-theirs篡改"
    (p1 / m0["target"]).parent.mkdir(parents=True, exist_ok=True)
    tb = (pristine / m0["target"]).read_bytes()
    ptam = tb[:-1] + bytes([tb[-1] ^ 0x01])
    assert len(ptam) == len(tb) and ptam != tb
    (p1 / m0["target"]).write_bytes(ptam)
    for e in entries:
        if e["kind"] == "modify" and e["target"] != m0["target"]:
            dst = p1 / e["target"]
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes((pristine / e["target"]).read_bytes())
    t = check_base_theirs(entries, blobs, p1)
    cases.append({"gate": "base_theirs", "case": "负控2-pristine theirs篡改", "kind": "negative",
                  "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False, "theirs_diff_named": t["theirs_diff"]})

    # 负控3：manifest ours_sha 漂移（合成副本）⇒判据①红
    e2 = copy.deepcopy(entries)
    e2[0]["ours_sha256"] = "0" * 64
    t = check_ours(e2, blobs)
    cases.append({"gate": "ours", "case": "负控3-manifest ours_sha漂移", "kind": "negative",
                  "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False, "diff_named": t["diff"]})

    # 负控4：内容臂——合成把一 modify ours 换成 theirs⇒内容臂红
    bad = box / "blobs-内容臂"
    (bad / m0["ours_blob"]).parent.mkdir(parents=True, exist_ok=True)
    (bad / m0["ours_blob"]).write_bytes((pristine / m0["target"]).read_bytes())  # ours==theirs
    for e in entries:
        for key in ("ours_blob", "base_blob"):
            if e.get(key) and e[key] != m0["ours_blob"]:
                dst = bad / e[key]
                if not dst.exists():
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes((blobs / e[key]).read_bytes())
    t = check_ours(entries, bad)
    cases.append({"gate": "ours", "case": "负控4-内容臂ours==theirs须红", "kind": "negative",
                  "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False, "zero_delta": t["zero_delta"]})

    # 负控5：scope 删一条⇒判据③红
    if scope_path:
        scope = json.loads(pathlib.Path(scope_path).read_text(encoding="utf-8"))
        t = check_scope(scope["owned"][:-1], entries)
        cases.append({"gate": "scope", "case": "负控5-scope删一条", "kind": "negative",
                      "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False,
                      "diff": t["scope_vs_manifest_diff"]})
        t = check_scope(scope["owned"] + ["未登记/探针.py"], entries)
        cases.append({"gate": "scope", "case": "负控6-scope增白名单外件", "kind": "negative",
                      "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False,
                      "diff": t["scope_vs_manifest_diff"]})

    # 负控7：new 件 path-collision（合成 pristine 含新增目标）⇒判据②红
    n0 = next((e for e in entries if e["kind"] == "new"), None)
    if n0:
        p2 = box / "pristine-collision"
        (p2 / n0["target"]).parent.mkdir(parents=True, exist_ok=True)
        (p2 / n0["target"]).write_bytes(b"# collision\n")
        for e in entries:
            if e["kind"] == "modify":
                dst = p2 / e["target"]
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes((pristine / e["target"]).read_bytes())
        t = check_base_theirs(entries, blobs, p2)
        cases.append({"gate": "base_theirs", "case": "负控7-new件path-collision", "kind": "negative",
                      "ok": t["ok"], "expect_ok": False, "pass": t["ok"] is False,
                      "collision": t["path_collision"]})
    return cases


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--blobs", required=True)
    ap.add_argument("--pristine", required=True)
    ap.add_argument("--scope")
    ap.add_argument("--out", required=True)
    ap.add_argument("--selftest", action="store_true")
    args = ap.parse_args()
    blobs = pathlib.Path(args.blobs)
    pristine = pathlib.Path(args.pristine)
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    res, entries = run(args.manifest, blobs, pristine, args.scope)
    payload = {"instrument": "verify_image_sha_v1",
               "derived_from": "tools/hc_tp_owned236_gate_v4.py（git-free 镜像内变体）",
               "authority": "裁159§二甲门v4三判据镜像内消费",
               "manifest": args.manifest, "blobs": args.blobs, "pristine": args.pristine,
               "scope": args.scope, "gates": res,
               "ok": res["ok"], "hard_red": res["hard_red"]}
    if args.selftest:
        cases = selftest(args.manifest, blobs, pristine, args.scope, out)
        payload["selftest"] = {"cases": cases, "total": len(cases),
                               "passed": sum(1 for c in cases if c["pass"]),
                               "positive_n": sum(1 for c in cases if c["kind"] == "positive"),
                               "negative_n": sum(1 for c in cases if c["kind"] == "negative")}
        payload["selftest_ok"] = payload["selftest"]["passed"] == len(cases)
        payload["ok"] = payload["ok"] and payload["selftest_ok"]
    fp = out / "image-sha-verify.json"
    fp.write_text(json.dumps(payload, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("证据件", str(fp))
    for k in ("ours", "base_theirs", "scope"):
        v = res[k]
        print(k, "GREEN" if v["ok"] else "RED",
              {kk: v[kk] for kk in ("ok_n", "missing_n", "diff_n", "content_arm_ok_n", "content_arm_expected_n",
                                    "base_ok_n", "theirs_ok_n", "scope_n", "manifest_n") if kk in v})
    print("硬门红:", res["hard_red"])
    if args.selftest:
        for c in payload["selftest"]["cases"]:
            print(" ", c["gate"], c["case"], "PASS" if c["pass"] else "FAIL")
        print("自检 %d/%d（正控 %d・负控 %d）" % (payload["selftest"]["passed"], payload["selftest"]["total"],
              payload["selftest"]["positive_n"], payload["selftest"]["negative_n"]),
              "SELFTEST_GREEN" if payload["selftest_ok"] else "SELFTEST_RED")
    print("IMAGE_SHA_VERIFY_GREEN" if payload["ok"] else "IMAGE_SHA_VERIFY_RED")
    return 0 if payload["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())