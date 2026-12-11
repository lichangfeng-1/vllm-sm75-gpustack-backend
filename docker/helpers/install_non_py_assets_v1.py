#!/usr/bin/env python3
"""SM75 manifest 非 .py 条目资产安装器 v1（Task 2.11 构建链・pip 打包缺口补全）。

根因（v4 build 实证）：manifest entries 含 7 件非 .py 纯新增（6 firefly .cu＋
entrypoints/serve/instrumentator/dashboard.html）；setuptools package_data
（setup.py:1621 上游 patterns）不含我方新增资产⇒pip 安装后 site-packages 缺件：
  - firefly.py:60 懒加载 torch.utils.cpp_extension.load(__file__ 同目录 firefly.cu)
    ⇒运行时 JIT 源缺⇒W4A16 firefly 快路径静默降级（返回 None 回退）。
  - monitor.py:25 _DASHBOARD_HTML_PATH=__file__ 同目录 dashboard.html⇒/monitor 500。
builder 补丁后源码树 7 件全在（applier entries 消费正常・71980428f879 直读证）。

修法＝additive copy 自补丁源码树副本→安装包（不覆盖任何上游件・7 件皆 kind=new
pristine 无）；LF sha 钉 manifest.ours_sha256（与 applier lf() 同约定）；件数自
manifest 派生（不硬编码・夹具硬编码计数失效教训）；写后回读 sha 双核。
fail-closed：源缺/sha 漂移/写后回读不符⇒非零退出。幂等＝同字节覆写。
逻辑审查：只读 manifest＋source-root；写仅 dest-root 下 manifest 具名目标；LF 归一
与门件同约定；无硬编码件数。安全审查：无网络/无凭据值/无 shell 拼接/路径参数化/
不删件/全 UTF-8。遗留：.cu 运行时 JIT 编译须 nvcc＋GPU 窗（runtime devel 基镜像含
nvcc・编译缓存持久化裁131 另面）；本器只保资产在位不保 JIT 成功（候 GPU 窗实证）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def lf(b: bytes) -> bytes:
    return b.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", type=Path, required=True)
    ap.add_argument("--source-root", type=Path, required=True)
    ap.add_argument("--dest-root", type=Path, required=True)
    args = ap.parse_args()

    series = json.loads(args.manifest.read_text(encoding="utf-8"))
    targets = [e for e in series["entries"] if not e["target"].endswith(".py")]
    if not targets:
        print("FAIL_CLOSED: manifest 非 .py 条目为空（与 v8 现态 7 件不符须辨）")
        return 1

    fails: list[str] = []
    n_ok = 0
    for e in targets:
        t = e["target"]
        src = args.source_root / t
        dst = args.dest_root / t
        if not src.is_file():
            fails.append(f"SOURCE_MISSING {t}")
            continue
        data = lf(src.read_bytes())
        if sha(data) != e["ours_sha256"]:
            fails.append(f"SHA_DRIFT {t} {sha(data)[:12]} != {e['ours_sha256'][:12]}")
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
        back = lf(dst.read_bytes())
        if sha(back) != e["ours_sha256"]:
            fails.append(f"READBACK_DRIFT {t}")
            continue
        print(f"ASSET_OK {t}")
        n_ok += 1
    if fails:
        print("FAIL_CLOSED non-py assets:")
        for f in fails:
            print(f"  {f}")
        return 1
    print(f"NON_PY_ASSETS_GREEN {n_ok}/{len(targets)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())