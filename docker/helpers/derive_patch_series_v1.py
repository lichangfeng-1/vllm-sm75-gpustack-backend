# -*- coding: utf-8 -*-
"""Task 2.1 patch 序列 manifest 派生器 v1（从研究批三树 b30/ours/t34＋分类 tsv）。
逻辑审查：读三树 LF 归一→逐件 sha256→kind 判定（new=b30&t34 皆无／modify=b30 有）→
  复制 base/ours blob＋生成 base→ours unified diff→conflict_hunks 取自 tsv→conflict_reviewed=False。
安全审查：只读研究批 scratch；写仅落 --out  scratch 目录；无网络无 GPU。
"""
import argparse
import difflib
import hashlib
import json
import shutil
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")


def sha(b):
    return hashlib.sha256(b).hexdigest()


def lf(p):
    return p.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scratch", type=Path, required=True)  # 含 b30/ours/t34
    ap.add_argument("--tsv", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    b30, ours, t34 = args.scratch / "b30", args.scratch / "ours", args.scratch / "t34"
    blobs = args.out / "blobs"
    patches = args.out / "patches"
    blobs.mkdir(parents=True, exist_ok=True)
    patches.mkdir(parents=True, exist_ok=True)

    # tsv verdict → conflict_hunks
    hunks = {}
    for ln in args.tsv.read_text(encoding="utf-8").splitlines()[1:]:
        parts = ln.split("\t")
        if len(parts) >= 8:
            rel, verdict = parts[1], parts[7]
            h = 0
            if "冲突hunk=" in verdict:
                h = int(verdict.split("冲突hunk=")[1].split("｜")[0].strip())
            hunks[rel] = (verdict, h)

    entries = []
    for of in sorted(ours.rglob("*")):
        if not of.is_file():
            continue
        rel = of.relative_to(ours).as_posix()
        ob = lf(of)
        bf = b30 / rel
        tf = t34 / rel
        flat = rel.replace("/", "__")
        verdict, h = hunks.get(rel, ("", 0))
        if not bf.exists() and not tf.exists():
            kind = "new"
            entry = {"target": rel, "kind": kind, "ours_sha256": sha(ob),
                     "ours_blob": f"ours/{flat}", "conflict_reviewed": False,
                     "conflict_hunks": 0, "verdict": verdict}
            (blobs / "ours").mkdir(parents=True, exist_ok=True)
            (blobs / "ours" / flat).write_bytes(ob)
        elif bf.exists():
            kind = "modify"
            bb = lf(bf)
            tb = lf(tf) if tf.exists() else None
            entry = {"target": rel, "kind": kind, "base_sha256": sha(bb),
                     "ours_sha256": sha(ob),
                     "theirs_sha256": sha(tb) if tb is not None else None,
                     "base_blob": f"base/{flat}", "ours_blob": f"ours/{flat}",
                     "conflict_reviewed": False, "conflict_hunks": h, "verdict": verdict}
            (blobs / "base").mkdir(parents=True, exist_ok=True)
            (blobs / "ours").mkdir(parents=True, exist_ok=True)
            (blobs / "base" / flat).write_bytes(bb)
            (blobs / "ours" / flat).write_bytes(ob)
            diff = difflib.unified_diff(bb.decode().splitlines(keepends=True),
                                        ob.decode().splitlines(keepends=True),
                                        fromfile=f"a/{rel}", tofile=f"b/{rel}")
            (patches / f"{flat}.diff").write_text("".join(diff), encoding="utf-8")
        else:
            kind = "relocate-pending"  # b30 无 t34 有＝回搬件候 Task 2.6 裁决
            entry = {"target": rel, "kind": kind, "ours_sha256": sha(ob),
                     "ours_blob": f"ours/{flat}", "conflict_reviewed": False,
                     "conflict_hunks": 0, "verdict": verdict}
            (blobs / "ours").mkdir(parents=True, exist_ok=True)
            (blobs / "ours" / flat).write_bytes(ob)
        entries.append(entry)

    series = {
        "schema": "sm75-patch-series-v1",
        "pristine_version": "0.34.0",
        "line_ending": "LF",
        "entries": entries,
        "post_assertions": [
            {"file": "config/cache.py", "contains": ["enable_extensible_kv_cache", "DEFAULT_BLOCK_SIZE"]},
            {"file": "engine/arg_utils.py", "contains": ["enable_hc_sp"]},
            {"file": "platforms/cuda.py", "contains": ["is_arch_support_pdl"]},
        ],
    }
    (args.out / "patch-series-v1.json").write_text(json.dumps(series, indent=2, ensure_ascii=False), encoding="utf-8")
    kinds = {}
    for e in entries:
        kinds[e["kind"]] = kinds.get(e["kind"], 0) + 1
    print(f"entries={len(entries)} kinds={kinds}")
    print(f"conflict>0 件={sum(1 for e in entries if e['conflict_hunks']>0)}")
    print(f"manifest={args.out / 'patch-series-v1.json'}")


if __name__ == "__main__":
    main()