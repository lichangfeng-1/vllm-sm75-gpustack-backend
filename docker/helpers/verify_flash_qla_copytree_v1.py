#!/usr/bin/env python3
"""SM75 flash_qla_sm75 copytree 镜像内核验器 v1（Task 2.11 构建链补全）。

设计权威＝报告-Task2.9纯新增与插件§四：third_party/flash_qla_sm75 copytree 归
Dockerfile.source 构建链（非 patch 序列）；manifest v8 excluded 7 件
in_patch_series=false・ours_sha256 钉死。本脚本只读消费 manifest.excluded，
核 copytree 落点 7 件 LF sha＋import 冒烟。additive copytree（pristine 0.34
third_party 无 flash_qla_sm75 目录・不覆盖任何上游件）。

fail-closed：件数!=7／缺件／sha 漂移／import 败 ⇒ 非零退出。
逻辑审查：LF 归一与 apply_patches_v2/verify_image_sha_v1 同约定；fused_fwd
模块级惰性（_EXT=None・无 GPU 副作用・selector 测试同导入路径已证）。
安全审查：无网络；无写盘；路径参数化；无 shell 拼接；凭据零涉及；rc 显式。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")

PREFIX = "third_party/flash_qla_sm75/"


def lf(b: bytes) -> bytes:
    return b.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", type=Path, required=True)
    ap.add_argument("--dest", type=Path, required=True)
    args = ap.parse_args()

    series = json.loads(args.manifest.read_text(encoding="utf-8"))
    ex = [e for e in series.get("excluded", [])
          if e.get("target", "").startswith(PREFIX)]
    if len(ex) != 7:
        print(f"FAIL_CLOSED: manifest excluded flash_qla 件数 {len(ex)} != 7")
        return 1

    fails: list[str] = []
    for e in ex:
        rel = e["target"][len(PREFIX):]
        p = args.dest / rel
        if not p.is_file():
            fails.append(f"MISSING {rel}")
            continue
        got = hashlib.sha256(lf(p.read_bytes())).hexdigest()
        if got != e["ours_sha256"]:
            fails.append(f"SHA_DRIFT {rel} {got[:12]} != {e['ours_sha256'][:12]}")
        else:
            print(f"SHA_OK {rel}")
    if fails:
        print("FAIL_CLOSED copytree:")
        for f in fails:
            print(f"  {f}")
        return 1

    try:
        import vllm.third_party.flash_qla_sm75.fused_fwd as m
        print("IMPORT_OK", m.__name__)
    except Exception as exc:
        print(f"FAIL_CLOSED import: {exc}")
        return 1
    print("FLASH_QLA_COPYTREE_GREEN 7/7")
    return 0


if __name__ == "__main__":
    sys.exit(main())