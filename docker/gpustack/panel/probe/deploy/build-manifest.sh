#!/usr/bin/env bash
# 生成/校验 probe/manifest.json（schema sm75.probe.bundle.v1）
# 用法：bash deploy/build-manifest.sh [--check] [--probe-dir <dir>]
#   --check      只校验现有 manifest 是否与磁盘文件一致（不写文件；不一致 rc=3）
# 幂等：相同输入产生逐字节相同输出；不写时间戳/不写 manifest 自身 sha。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
CHECK=0

while (( $# > 0 )); do
  case "$1" in
    --check) CHECK=1; shift ;;
    --probe-dir)
      if [[ $# -lt 2 ]]; then
        printf '[FAIL] --probe-dir 需要取值\n' >&2
        exit 2
      fi
      PROBE_DIR="$2"; shift 2 ;;
    --help|-h)
      printf '用法：build-manifest.sh [--check] [--probe-dir <dir>]\n'
      exit 0 ;;
    *)
      printf '[FAIL] 未知参数：%s\n' "$1" >&2
      exit 2 ;;
  esac
done

if [[ ! -d "$PROBE_DIR" ]]; then
  printf '[FAIL] 探针包目录不存在：%s\n' "$PROBE_DIR" >&2
  exit 3
fi
if ! command -v python3 >/dev/null 2>&1; then
  printf '[FAIL] build-manifest.sh 需要 python3\n' >&2
  exit 3
fi

PROBE_DIR="$PROBE_DIR" CHECK="$CHECK" python3 - <<'PY'
import hashlib
import json
import os
import sys

root = os.environ["PROBE_DIR"]
check_only = os.environ["CHECK"] == "1"

PROBE_VERSION = "1.1.0"
PACKAGE_VERSION = "1.1.0-r6b"
PROTOCOL = "sm75.probe.v1"
PANEL_RELEASE = "panel-v15"
EXPECTED_CORE_SHA = "988e5abc9f49b10f4582f0fc9ea28eac046a2e6612d3fa2a01b0b2af75ce5df0"
PSTATED_VERSION = "1.0.9"
EXPECTED_PSTATED_SHA = "4bf5b5eba202c65f5955e2981d184b4b4baa833d1d5df36b062445d736d1eda6"
PSTATED_SOURCE = "https://github.com/sasha0552/nvidia-pstated"
PSTATED_LICENSE = "GPL-3.0-only"

BAKED = {
    "probe_core.py",
    "adapters_vllm.py",
    "adapters_fastllm.py",
    "sm75_engine_probe.py",
    "pstate-supervisor.sh",
    "p8/nvidia-pstated",
    "p8/nvidia-pstated.NOTICE",
    "p8/NOTICE",
    "p8/LICENSE-GPL-3.0.txt",
    "p8/env.p8.example",
    "deploy/probe-entrypoint.sh",
}

def fail(msg):
    print("[FAIL] %s" % msg, file=sys.stderr)
    sys.exit(3)

def sha_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def list_files():
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d != "__pycache__")
        for fn in sorted(filenames):
            if fn.endswith(".pyc"):
                continue
            rel = os.path.relpath(os.path.join(dirpath, fn), root).replace(os.sep, "/")
            if rel == "manifest.json":
                continue
            out.append(rel)
    return sorted(out)

core_path = os.path.join(root, "probe_core.py")
sup_path = os.path.join(root, "pstate-supervisor.sh")
pstated_path = os.path.join(root, "p8", "nvidia-pstated")
for label, path in (("probe_core.py", core_path), ("pstate-supervisor.sh", sup_path), ("p8/nvidia-pstated", pstated_path)):
    if not os.path.isfile(path):
        fail("缺少必需文件：%s" % label)

core_sha = sha_of(core_path)
sup_sha = sha_of(sup_path)
pstated_sha = sha_of(pstated_path)
if core_sha != EXPECTED_CORE_SHA:
    fail("probe_core.py sha 与钉值不一致（实=%s 期望=%s；抬 PROBE_VERSION 时同步更新 EXPECTED_CORE_SHA）" % (core_sha, EXPECTED_CORE_SHA))
if pstated_sha != EXPECTED_PSTATED_SHA:
    fail("p8/nvidia-pstated sha 与钉值不一致（实=%s 期望=%s）" % (pstated_sha, EXPECTED_PSTATED_SHA))

files = []
for rel in list_files():
    path = os.path.join(root, rel)
    entry = {
        "path": rel,
        "sha256": sha_of(path),
        "size": os.path.getsize(path),
        "baked_in_engine": rel in BAKED,
    }
    if rel == "p8/nvidia-pstated":
        entry["install_to"] = "/usr/local/bin/nvidia-pstated"
    files.append(entry)

manifest = {
    "schema": "sm75.probe.bundle.v1",
    "probe_version": PROBE_VERSION,
    "package_version": PACKAGE_VERSION,
    "protocol": PROTOCOL,
    "panel_release": PANEL_RELEASE,
    "probe_core_sha256": core_sha,
    "p8": {
        "supervisor": "pstate-supervisor.sh",
        "supervisor_sha256": sup_sha,
        "nvidia_pstated": {
            "file": "p8/nvidia-pstated",
            "version": PSTATED_VERSION,
            "sha256": pstated_sha,
            "source": PSTATED_SOURCE,
            "license": PSTATED_LICENSE,
        },
        "env_template": "p8/env.p8.example",
    },
    "files": files,
    "compat": {
        "sm75_engine": ["v0.1.7-cn-rebuild-v1-panel-v5-p2p-v2"],
        "rt_engine": ["v0.2.0.1-rebuild-vision-v1-panel-v5-p2p-v2"],
        "fl_engine": ["v2-rebuild-v1-panel-v5-p2p-v2"],
        "vanilla_vllm": ["v0.35.0"],
    },
}

text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
manifest_path = os.path.join(root, "manifest.json")
old = None
if os.path.isfile(manifest_path):
    with open(manifest_path, "rb") as fh:
        old = fh.read()
new_bytes = text.encode("utf-8")

if check_only:
    if old == new_bytes:
        print("MANIFEST_CHECK_PASS files=%d probe_core=%s supervisor=%s nvidia_pstated=%s" % (
            len(files), core_sha[:12], sup_sha[:12], pstated_sha[:12]))
        sys.exit(0)
    print("[FAIL] manifest.json 与磁盘不一致（重跑 deploy/build-manifest.sh 重新生成）", file=sys.stderr)
    sys.exit(3)

if old == new_bytes:
    print("manifest.json unchanged (files=%d)" % len(files))
else:
    with open(manifest_path + ".tmp", "wb") as fh:
        fh.write(new_bytes)
    os.replace(manifest_path + ".tmp", manifest_path)
    print("wrote manifest.json (files=%d probe_core=%s supervisor=%s nvidia_pstated=%s)" % (
        len(files), core_sha[:12], sup_sha[:12], pstated_sha[:12]))
PY
