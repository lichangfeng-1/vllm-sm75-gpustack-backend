#!/usr/bin/env bash
# prebuild_lmcache_wheel_v1.sh — 裁183 BUILD/RUNTIME 分离：B0 builder 预编 lmcache0.5.5 cu130 wheel 一次
# 载体＝sm75-vllm034-pristine-b0-v1:latest 持久容器（nvcc13.0+torch2.14cu130+cmake/ninja・git apt补）。零GPU（重编不占卡）。
# 派生依据＝b-recompile-probe-v1.sh＋install_lmcache_b_v034.sh（裁173 D2B 9次探针验证绿法）＋制备证据-D2B重编验证绿证-v1.md。
# 产物＝/work/wheelhouse/：lmcache cu130 wheel（base .py 未patch・补丁留安装期base→patched sha双核）＋4 .so（pip wheel打包缺陷补）
#   ＋cuda13_core.txt 闭包 wheel（cupy-cuda13x/cuda-python・离线bundle・runtime --no-index用）＋cuda13_core.txt＋SHA256SUMS。
# ★设计要点（裁183）：
#   ① urllib 直下 sdist（sha4948f56c钉）——避 pip download 触发 build-isolation 装 torch==2.13.0 build deps（v8卡死根因）。
#   ② --no-build-isolation 消费 B0 torch2.14cu130（pyproject build-system 钉 torch2.13.0 仅 cibuildwheel 用・源码路线避之）。
#   ③ 根修链（裁173已证）：lmcache c++17→c++20（cuda.py/common_cpp.py）＋torch host -Xcompiler=-std=c++20＋ARCH7.5。
#   ④ wheel-only PIP_ONLY_BINARY=:all: 避 cmake/ninja 源码 bootstrap（runtime 缺 libssl-dev 败教训）。
#   ⑤ 仅 bundle cuda13_core 闭包（探针实证 common.txt 由 vllm 依赖树覆盖・--no-deps 避 numpy 扰动・完整激活 deps 归 GPUStack 窗）。
# ★审查记录（§3.5・Task2.11预编轮・2026-11-20）：逻辑＝set -euo pipefail早退／关键步RC显式捕获／sdist sha钉／wheel base模块sha核／
#   .so件数断言4／sha清单落盘；安全＝国内源（tuna/aliyun）／无凭据／写仅/work挂载＋B0容器内site-packages局部torch patch／全UTF-8／
#   零GPU（无--gpus・不启引擎）／不动在役。遗留＝torch host patch容器内局部（非提交源）；pip wheel ext .so打包缺陷须build/lib补（已含）。
set -euo pipefail
export PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
export PIP_FIND_LINKS=https://mirrors.aliyun.com/pytorch-wheels/cu130/
export PIP_BREAK_SYSTEM_PACKAGES=1
export PIP_ONLY_BINARY=:all:
export DEBIAN_FRONTEND=noninteractive
export TORCH_CUDA_ARCH_LIST="7.5"
export CXXFLAGS="-std=c++20" CFLAGS="-std=c++20"
SDIST_SHA=4948f56ca77eda77921f0823ee72f985f3c23ac2b45413ca2eba1b787ce8522e
BASE_MODULE_SHA=909bc3bf5ef87741f623c19aedd12499bea3f399ea79e416911449cbea197b70
WH=/work/wheelhouse
LOG=/work/prebuild-lmcache.log
mkdir -p "$WH" /work/src
echo "=== PREBUILD START=$(date +%s) ===" | tee "$LOG"
python3 -c "import torch;print('TORCH',torch.__version__,'CUDA',torch.version.cuda)" | tee -a "$LOG"
nvcc --version | tail -2 | tee -a "$LOG"

echo "=== 阶段1 apt git（aliyun源）===" | tee -a "$LOG"
sed -i 's|archive.ubuntu.com|mirrors.aliyun.com|g; s|security.ubuntu.com|mirrors.aliyun.com|g' /etc/apt/sources.list.d/ubuntu.sources
apt-get update >> "$LOG" 2>&1 && apt-get install -y --no-install-recommends git ca-certificates >> "$LOG" 2>&1
echo "APT_GIT_RC=$? git=$(git --version 2>&1)" | tee -a "$LOG"

echo "=== 阶段2 sdist urllib直下（避pip download build-isolation・sha核）===" | tee -a "$LOG"
cd /work/src
python3 - <<'PY' 2>&1 | tee -a "$LOG"
import urllib.request,re,hashlib
h=urllib.request.urlopen('https://pypi.tuna.tsinghua.edu.cn/simple/lmcache/',timeout=30).read().decode()
m=re.search(r'<a href="([^"]+)"[^>]*>lmcache-0\.5\.5\.tar\.gz</a>',h)
href=m.group(1)
if href.startswith('../../'): href='https://pypi.tuna.tsinghua.edu.cn/'+href[6:]
data=urllib.request.urlopen(href.split('#')[0],timeout=120).read()
sha=hashlib.sha256(data).hexdigest()
print('SDIST_SHA',sha)
assert sha=='4948f56ca77eda77921f0823ee72f985f3c23ac2b45413ca2eba1b787ce8522e','sdist sha drift'
open('lmcache-0.5.5.tar.gz','wb').write(data)
print('SDIST_DOWNLOAD_OK')
PY
tar -xzf lmcache-0.5.5.tar.gz >> "$LOG" 2>&1
cd lmcache-0.5.5
echo "EXTRACT_RC=$? 件数=$(find . -type f | wc -l)" | tee -a "$LOG"

echo "=== 阶段3 build deps（wheel-only・B0已有cmake/ninja/torch2.14）===" | tee -a "$LOG"
python3 -m pip install --no-cache-dir "setuptools>=77.0.3,<81.0.0" "setuptools-scm>=8.0" wheel ninja "cmake>=3.26" packaging grpcio-tools scikit-build-core >> "$LOG" 2>&1
echo "BUILD_DEPS_RC=$?" | tee -a "$LOG"

echo "=== 阶段4 cuda13_core运行时deps（cupy-cuda13x/cuda-python・wheel-only）===" | tee -a "$LOG"
python3 -m pip install --no-cache-dir -r requirements/cuda13_core.txt >> "$LOG" 2>&1
echo "CUDA13_CORE_RC=$?" | tee -a "$LOG"

echo "=== 阶段5 根修①lmcache c++17→c++20 ===" | tee -a "$LOG"
sed -i 's/-std=c++17/-std=c++20/g' setup_extensions/build_profiles/cuda.py setup_extensions/common_cpp.py
echo "CXX17_TO_20 cuda.py命中=$(grep -c 'std=c++20' setup_extensions/build_profiles/cuda.py) common_cpp.py命中=$(grep -c 'std=c++20' setup_extensions/common_cpp.py)" | tee -a "$LOG"

echo "=== 阶段6 根修②torch host -Xcompiler=-std=c++20 ===" | tee -a "$LOG"
python3 - <<'PY' 2>&1 | tee -a "$LOG"
import torch.utils.cpp_extension as ce
p=ce.__file__; s=open(p,encoding='utf-8').read()
s2=s.replace("\"'-fPIC'\"", "\"'-fPIC'\", '-Xcompiler=-std=c++20'")
open(p,'w',encoding='utf-8').write(s2)
print('TORCH_HOST_CXX20_PATCHED', s!=s2)
PY

echo "=== 阶段7 pip wheel --no-deps --no-build-isolation（ARCH7.5・产cu130 wheel）START=$(date +%s) ===" | tee -a "$LOG"
rm -rf build
WHEEL_RC=0
python3 -m pip wheel . --no-deps --no-build-isolation -w "$WH" >> "$LOG" 2>&1 || WHEEL_RC=$?
echo "WHEEL_RC=$WHEEL_RC END=$(date +%s)" | tee -a "$LOG"
if [ "$WHEEL_RC" -ne 0 ]; then echo "WHEEL_RED 停手（见日志尾）" | tee -a "$LOG"; tail -40 "$LOG"; exit "$WHEEL_RC"; fi
WHL=$(ls "$WH"/lmcache-0.5.5-*.whl)
echo "WHEEL_PRODUCED=$WHL" | tee -a "$LOG"

echo "=== 阶段8 .so提取（pip wheel打包缺陷・build/lib→wheelhouse）===" | tee -a "$LOG"
python3 - <<'PY' 2>&1 | tee -a "$LOG"
import glob,shutil,pathlib
srcs=glob.glob('build/lib*/lmcache/*.so')
wh=pathlib.Path('/work/wheelhouse')
for s in srcs: shutil.copy2(s, wh/pathlib.Path(s).name)
names=[pathlib.Path(s).name for s in srcs]
print('SO_EXTRACTED',names)
assert len(names)==4, f'.so件数{len(names)}≠4（cuda_ops/lmcache_native/lmcache_fs/lmcache_redis）'
print('SO_COUNT_OK 4')
PY

echo "=== 阶段9 wheel base模块sha核（须909bc3bf未patch・补丁留安装期）＋.so在wheel否 ===" | tee -a "$LOG"
python3 - "$WHL" <<'PY' 2>&1 | tee -a "$LOG"
import sys,zipfile,hashlib
whl=sys.argv[1]
z=zipfile.ZipFile(whl)
names=z.namelist()
mod='lmcache/integration/vllm/kv_cache_group_edits.py'
data=z.read(mod)
sha=hashlib.sha256(data).hexdigest()
print('WHEEL_BASE_MODULE_SHA',sha)
assert sha=='909bc3bf5ef87741f623c19aedd12499bea3f399ea79e416911449cbea197b70','wheel base模块sha漂移（须未patch）'
print('WHEEL_BASE_MODULE_OK')
sos=[n for n in names if n.endswith('.so')]
print('WHEEL_SO_CONTAINED',sos,'（若空＝pip wheel打包缺陷・阶段8 .so补装兜底）')
PY

echo "=== 阶段10 bundle cuda13_core闭包wheel（离线・runtime --no-index用）===" | tee -a "$LOG"
python3 -m pip download -r requirements/cuda13_core.txt --only-binary=:all: --no-cache-dir -d "$WH" >> "$LOG" 2>&1
echo "BUNDLE_DEPS_RC=$?" | tee -a "$LOG"
cp requirements/cuda13_core.txt "$WH/cuda13_core.txt"

echo "=== 阶段11 sha清单＋枚举 ===" | tee -a "$LOG"
cd "$WH"
sha256sum *.whl *.so cuda13_core.txt > SHA256SUMS-prebuilt.txt
echo "=== wheelhouse 内容 ===" | tee -a "$LOG"
ls -la "$WH" | tee -a "$LOG"
cat SHA256SUMS-prebuilt.txt | tee -a "$LOG"
echo "=== PREBUILD GREEN END=$(date +%s) ===" | tee -a "$LOG"