"""构建期门：镜像内 HC 三件必须与补丁序列清单登记的 ours_sha256 逐件全等。

用途｜`Dockerfile.hcfuse-v4` 在 `cp` 之后调用，防三类事故：
  ① apply 输出的不是 ours 内容（三方合并意外改动）；
  ② cp 清单漏件或多件（12-05 实测发现 v1 线 cp 三件、不含 gemv）；
  ③ 清单与 blob 漂移（`apply_patches_v2` 已 fail-closed，本件是落盘后的第二道）。

用法｜python3 verify_hcfuse_layer_v1.py <series.json> <dist-packages>/qwen4_exp/nvidia
"""
import hashlib
import json
import sys
from pathlib import Path

WANT = {
    "models/qwen4_exp/nvidia/hyperconnection.py": "hyperconnection.py",
    "models/qwen4_exp/nvidia/hc_fusion.py": "hc_fusion.py",
    "models/qwen4_exp/nvidia/hc_up_fusion.py": "hc_up_fusion.py",
}


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    if len(sys.argv) != 3:
        print("USAGE: verify_hcfuse_layer_v1.py <series.json> <nvidia_dir>")
        return 2
    series, dst = Path(sys.argv[1]), Path(sys.argv[2])
    data = json.loads(series.read_text(encoding="utf-8"))
    entries = {e.get("target"): e for e in data.get("entries", [])}
    missing = [t for t in WANT if t not in entries]
    if missing:
        print("SERIES_MISSING_ENTRIES", missing)
        return 1
    bad = []
    for target, fname in sorted(WANT.items()):
        p = dst / fname
        if not p.is_file():
            bad.append((target, entries[target]["ours_sha256"], "FILE_MISSING"))
            continue
        cur = hashlib.sha256(p.read_bytes()).hexdigest()
        if cur != entries[target]["ours_sha256"]:
            bad.append((target, entries[target]["ours_sha256"], cur))
        else:
            print("SHA_MATCH %-52s %s" % (target, cur[:16]))
    if bad:
        for target, exp, got in bad:
            print("SHA_MISMATCH %-46s expect=%s got=%s"
                  % (target, str(exp)[:16], str(got)[:16]))
        print("HCFUSE_LAYER_SHA_GATE=FAIL fail=%d" % len(bad))
        return 1
    # 反向门：目录里若存在 gemv，必须仍是基座版（停放项未进本层，防"以为改了"）
    gemv = dst / "hc_gemv_next.py"
    if gemv.is_file():
        cur = hashlib.sha256(gemv.read_bytes()).hexdigest()
        gemv_entry = entries.get("models/qwen4_exp/nvidia/hc_gemv_next.py")
        if gemv_entry and cur != gemv_entry["ours_sha256"]:
            print("GEMV_UNEXPECTED_CHANGE expect=%s got=%s"
                  % (gemv_entry["ours_sha256"][:16], cur[:16]))
            print("HCFUSE_LAYER_SHA_GATE=FAIL fail=1")
            return 1
        print("GEMV_UNTOUCHED %s（停放项未进本层，符合预期）" % cur[:16])
    print("HCFUSE_LAYER_SHA_GATE=OK checked=%d" % len(WANT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
