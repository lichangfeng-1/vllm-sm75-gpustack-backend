# vendor/ — 离线构建物料（0.35 官方基座链 ＋ 面板构建备用件）

`sm75/build-gpustack.py` 在组装引擎构建上下文时会读取本目录。下表按**来源**分三档：

- **随仓**：已提交在本仓（sha256 与本目录 `SHA256SUMS` 一致）；
- **Release 资产**：体积大不随仓，从 GitHub Releases 下载后放到表中路径（`panel/scripts/prefetch-panel-assets-v1.sh` 会自动下载、改名并解包）；
- **外部源**：仅用于自行重建/校验（本仓已随仓对应文件）。

## 必需件

| 件（放置路径） | 字节 | sha256 | 来源 | 获取 |
|---|---:|---|---|---|
| `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` | 234,022,569 | `0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce` | **Release 资产**（`panel-v58`） | 见下方「harness 资产（改名）」。或按 `harness/package.json`＋`harness/package-lock.json` 在 `node:24-bookworm-slim` 内 `npm ci --omit=dev` 后把生成的 `node_modules/` 打包为 `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`（tar 顶层为 `node_modules/`；预取脚本钉定上表 sha256，自打包字节若不同仅作离线还原参考，不能通过默认校验） |
| `python/duckdb-1.5.6-cp314-cp314-manylinux_2_26_x86_64.manylinux_2_28_x86_64.whl` | 21,575,132 | `19c5e485e59613b8878d1670bcaa7a010f53c5a4da5ae8e08863e5e529ca6182` | **随仓**（附外部源重建） | 已在本仓；自行重建/校验参考见下方「duckdb 轮子」 |

`harness/package.json` 与 `harness/package-lock.json` 随仓提供（依赖树定义，738 条 resolved）。

### harness 资产（改名）

Release `panel-v58` 的资产名是 `vendor-harness-0.3.0-rc.4.tar.gz`，放置名是 `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz`（**字节相同 234,022,569 B，sha `0cd7fb6d…`**）。手工获取：

```sh
curl -fL -o panel/vendor/harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz \
  https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v58/vendor-harness-0.3.0-rc.4.tar.gz
```

`panel/scripts/prefetch-panel-assets-v1.sh` 已自动完成上述下载、改名、sha 校验与解包到构建上下文 `harness/`。

> 更早的 0.2.3-alpha.4 harness 包已随旧发布归档、不再提供下载；当前构建使用上面的 0.3.0-rc.4 包。

### duckdb 轮子（自行重建/校验参考）

随仓轮子可直接使用；若要重新下载（须与上表文件名、字节、sha256 一致）：

```sh
pip download --only-binary=:all: --no-deps --python-version 3.14 --implementation cp \
  --abi cp314 --platform manylinux_2_28_x86_64 "duckdb==1.5.6" -d panel/vendor/python
# 产物应恰为 duckdb-1.5.6-cp314-cp314-manylinux_2_26_x86_64.manylinux_2_28_x86_64.whl（21,575,132 B）
```

若 pip 版本不支持跨 ABI 下载，退 `curl -fL` PyPI 文件 URL（文件列表以 `https://pypi.org/pypi/duckdb/1.5.6/json` 实读为准）。

## 备用件（变体 B 用）

| 件 | 字节 | sha256 | 来源 | 获取 |
|---|---:|---|---|---|
| `node/node-v24.24.0-linux-x64.tar.xz` | 32,331,820 | `e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17` | **随仓** | 已在本仓（nodejs.org 官方 v24.24.0，与 `node/SHASUMS256.txt` 校验单一致） |
| `node/SHASUMS256.txt` | 3,171 | `b32739fdcdf461db1b6a446350f9fbc8fe147e65bc38976015c6553181de21cb` | **随仓** | 已在本仓（nodejs.org 官方校验单） |
| `pnpm/pnpm-11.7.0.tgz` | 4,590,455 | `deafa7ec98a1218b6a047289b92fbe2395c1e22d3495bb711653013218ee15ee` | **随仓** | 已在本仓（npm registry `pnpm@11.7.0`） |

## 基座镜像与 `--base-id`

`build-gpustack.py` 默认基座 `BASE = vllm/vllm-openai:v0.35.0`，默认钉 `BASE_ID = sha256:626d4b152473e627bf5e90e91e4e37a654e9e3701c27926e89acec55a6cc3c56`（基座 image Id／config digest，非 registry manifest 摘要）。若本地 tag 与服务端 Id 漂移（上游重推/换源）导致校验失败：先 `docker pull vllm/vllm-openai:v0.35.0`，再 `docker image inspect vllm/vllm-openai:v0.35.0 --format '{{.Id}}'` 取实际 Id，用 `--base-id sha256:<实际 Id>` 显式钉（默认期望 `626d4b15…`）；也可用 `--base <img>` 换基座镜像。

## 校验

```sh
cd panel/vendor && sha256sum -c --ignore-missing SHA256SUMS
```

`--ignore-missing` 会忽略未放置的 Release 资产（harness 包）；已随仓 6 条（`python/`、`pnpm/`、`node/`×2、`harness/package.json`、`harness/package-lock.json`）缺失或失配会报错（rc=1）。

`SHA256SUMS` 与上表同步维护；构建脚本本身在 Dockerfile 内联复核 harness 包 sha，不一致即构建失败（fail-closed）。
