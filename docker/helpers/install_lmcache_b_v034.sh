#!/usr/bin/env bash
# install_lmcache_b_v034.sh — 裁183 BUILD/RUNTIME分离：LMCache0.5.5 预编wheel零编译安装器（runtime层）
# 派生依据：裁183预编轮子bake路线＋裁173 D2B重编绿法（预编面归prebuild_lmcache_wheel_v1.sh・B0一次产wheel/.so）。
# 本安装器＝runtime消费预编件：pip install --no-index --find-links预编wheel（零编译・不依赖runtime工具链nvcc/cmake）
#   ＋.so补装（pip wheel打包缺陷裁173已知）＋cuda13_core离线deps＋ABI/packed4D/access断言（与D2B探针逐字同・不变）。
# 用法：bash install_lmcache_b_v034.sh [patches_dir] [prebuilt_dir]
#   默认 patches=/opt/vllm-sm75/lmcache/patches  prebuilt=/opt/vllm-sm75/prebuilt-lmcache
# ★reviewed补丁provenance不变：安装期base sha909bc3bf→patched bc60b1cd双核（wheel含base未patch模块・预编阶段9已核）。
# ★审查记录（§3.5・Task2.11预编轮・2026-11-20・裁183路线切换）：
#   逻辑＝set -euo pipefail早退；预编件fail-closed三核（wheel在/4 .so/cuda13_core.txt）；pip --no-index --no-deps零编译；
#     .so补装幂等（copy2覆盖）＋件数断言；cuda13_core离线wheel-only；ABI/packed4D/access断言逐字保留D2B绿法。
#   安全＝离线--no-index（无网络漂移面・治v8镜像源漂移卡死根因）；无凭据；写仅site-packages lmcache＋预编件消费；全UTF-8；
#     零GPU（不启引擎）；不动在役；reviewed补丁sha双核。
#   遗留＝common.txt运行时deps由vllm依赖树覆盖（D2B探针实证仅cuda13_core额外装即ABI/packed4D/access绿・--no-deps避numpy扰动）；
#     完整激活deps归GPUStack --kv-transfer-config激活窗（裁183・首镜像可先不激活）。
# ★沿革（git追踪・不静默覆盖）：v6 sdist --no-binary→v7 PIP_ONLY_BINARY=cmake,ninja→v8 wheel-only双防（皆源码重编路线・runtime反复撞工具链）
#   →本版裁183切预编bake（BUILD/RUNTIME分离・预编一次B0・runtime零编译消费・彻底避runtime工具链/镜像源漂移）。
set -euo pipefail
PATCHES="${1:-/opt/vllm-sm75/lmcache/patches}"
PREBUILT="${2:-/opt/vllm-sm75/prebuilt-lmcache}"
export PIP_BREAK_SYSTEM_PACKAGES=1
export PIP_ONLY_BINARY=:all:
export DEBIAN_FRONTEND=noninteractive

echo "=== 预编件fail-closed核（wheel/4 .so/cuda13_core.txt）==="
test -d "$PREBUILT" || { echo "PREBUILT_DIR_MISSING $PREBUILT" >&2; exit 2; }
WHL=$(ls "$PREBUILT"/lmcache-0.5.5-*.whl 2>/dev/null | head -1)
test -n "$WHL" || { echo "PREBUILT_WHEEL_MISSING" >&2; exit 2; }
SO_COUNT=$(ls "$PREBUILT"/*.so 2>/dev/null | wc -l)
test "$SO_COUNT" -eq 4 || { echo "PREBUILT_SO_COUNT=$SO_COUNT≠4" >&2; exit 2; }
test -f "$PREBUILT/cuda13_core.txt" || { echo "PREBUILT_CUDA13_CORE_MISSING" >&2; exit 2; }
echo "PREBUILT_OK wheel=$(basename "$WHL") so_count=$SO_COUNT"

echo "=== 预编wheel零编译安装（--no-index --find-links --no-deps・不依赖runtime工具链）==="
python3 -m pip install --no-cache-dir --no-index --find-links "$PREBUILT" --no-deps "lmcache==0.5.5"
echo "LMCACHE_WHEEL_INSTALL_RC=$?"

echo "=== cuda13_core运行时deps离线装（cupy-cuda13x/cuda-python・预编bundle wheel・--no-index）==="
# ★顺序硬约束（v9 RC=139 SIGSEGV根因修・B0对照实验确证）：cuda13_core须先于任何import lmcache装毕——
#   lmcache __init__原生模块初始化依赖cupy/cuda-python库，缺则解释器退出时段错误（.so补装步import lmcache崩）。
#   D2B探针先装cuda13_core再import故绿；B0对照（cupy在）import lmcache/ABI/access全RC=0确证。
# numpy钉现态版本：bundle含cupy拉入的numpy-2.5.5，但common.txt钉numpy<=2.2.6（numba约束）且vllm树已有numpy⇒
# 钉现态防cupy deps升级扰动（D2B探针--no-deps避numpy扰动同理）；numpy==现态已装满足⇒pip不重装（离线无wheel亦不触）。
NUMPY_VER=$(python3 -c "import numpy; print(numpy.__version__)")
echo "NUMPY_PIN=$NUMPY_VER（现态・避升级扰动）"
python3 -m pip install --no-cache-dir --no-index --find-links "$PREBUILT" -r "$PREBUILT/cuda13_core.txt" "numpy==$NUMPY_VER"
echo "CUDA13_CORE_INSTALL_RC=$?"

echo "=== .so补装（预编.so→site-packages/lmcache/・importlib.metadata定位不import lmcache）==="
# ★段错误根因修（v9 RC=139・诊断v2确证）：预编wheel含4 .so（pip wheel打包正常・异于裁173探针wheel缺.so），
#   若同进程先import lmcache（加载wheel .so入mmap）再shutil.copy2覆盖这些已载.so⇒解释器退出时SIGSEGV。
#   修＝importlib.metadata定位lmcache目录（读metadata不import包/__init__・不加载.so）＋bash cp覆盖（无进程持载）；
#   ABI断言另起进程import lmcache.cuda_ops（干净加载补装后.so）。diag TestB（cp先于import）/TestC全RC=0确证。
LMCACHE_DIR=$(python3 -c "import importlib.metadata as m; print(m.distribution('lmcache').locate_file('lmcache'))")
echo "LMCACHE_DIR=$LMCACHE_DIR"
cp "$PREBUILT"/*.so "$LMCACHE_DIR"/
SO_AFTER=$(ls "$LMCACHE_DIR"/*.so | wc -l)
echo "SO_SUPPLEMENTED_COUNT=$SO_AFTER"
test "$SO_AFTER" -ge 4 || { echo "SITE_PACKAGES_SO_COUNT=$SO_AFTER<4" >&2; exit 2; }

echo "=== ABI重证（import原生ext・决定性门・D2B绿法不变）==="
python3 -c "import lmcache.cuda_ops, lmcache.lmcache_native; print('ABI_NATIVE_OK')"

echo "=== reviewed PR4731补丁＋packed4D命中（base→patched sha双核・不变）==="
python3 << PYEOF
import importlib.metadata as m, pathlib, hashlib
d = m.distribution("lmcache")
t = pathlib.Path(d.locate_file("lmcache/integration/vllm/kv_cache_group_edits.py"))
assert hashlib.sha256(t.read_bytes()).hexdigest() == "909bc3bf5ef87741f623c19aedd12499bea3f399ea79e416911449cbea197b70", "base sha drift"
p = pathlib.Path("${PATCHES}/kv_cache_group_edits.py").read_bytes()
assert hashlib.sha256(p).hexdigest() == "bc60b1cdc8c9f90fb507878e931253a43f41d9251ba99ab9610b8a3320f75ee2", "patched sha drift"
t.write_bytes(p)
txt = t.read_text(encoding="utf-8")
hits = {n: txt.count(n) for n in ["_SubpagedPackedAttentionViewEdit", "_synthetic_packed_content_size", "subpaged-packed-attention-view"]}
assert all(c > 0 for c in hits.values()), "packed4D hit missing"
print("PACKED4D_HIT_OK", hits)
PYEOF

echo "=== access核（非EXPORTS_FD・KV锁安全・W4・裁177 bitwise判据不变）==="
python3 << 'PYEOF'
from lmcache.integration.vllm.lmcache_mp_connector import LMCacheMPConnector
from vllm.config.kv_transfer import KVCacheAccess
acc = LMCacheMPConnector.kv_cache_access(None)
assert not (acc & KVCacheAccess.EXPORTS_FD), "EXPORTS_FD conflict with KV lock"
print("ACCESS_SAFE", int(acc), "(IN_PROCESS=0/LEGACY_IPC=8・非EXPORTS_FD)")
PYEOF

echo "LMCACHE_B_INSTALL_GREEN"