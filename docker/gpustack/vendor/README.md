# vendor/ — 离线构建物料（0.35 官方基座链）

`docker/gpustack/build-gpustack.py` 要求本目录内置 **2 件必需**构建期下载件（另有 3 件备用，可不放），构建全程 `--network=none`
（除基座/节点镜像拉取外不再联网）。**本目录的二进制实体不随仓提供**（单件超 GitHub 文件上限），
按下面两种方式之一自取后放置，再以文件表里的 sha256 核对。

## 必需件（构建必用）

| 件（放置路径） | 字节 | sha256 | 获取 |
|---|---|---|---|
| `harness/dsh-node_modules-0.3.0-rc.4-linux-x64.tar.gz` | 234,022,569 | `0cd7fb6dfb4bd822220b4bfba54234991dab2c08a8fda1b53a8d6583cfb552ce` | **本仓 Releases 的 `vendor-harness-0.3.0-rc.4.tar.gz` 资产**（`pkg-v1.20` 起携带）；或按 `harness/package.json`＋`harness/package-lock.json` 在 `node:24-bookworm-slim` 内 `npm ci --omit=dev` 后按 `harness/REBUILD.md` 打包 |
| `python/duckdb-1.5.6-cp314-cp314-manylinux_2_26_x86_64.manylinux_2_28_x86_64.whl` | 21,575,132 | `19c5e485e59613b8878d1670bcaa7a010f53c5a4da5ae8e08863e5e529ca6182` | PyPI `duckdb==1.5.6`（cp314 manylinux x86_64 轮子） |

`harness/package.json` 与 `harness/package-lock.json` 随仓提供（依赖树定义，738 条 resolved）。

> 旧版 harness 包（0.2.3-alpha.4）仍在旧 Release（`pkg-v1.15`／`pkg-v1.16`）的资产里；r33df5 起构建改用上面的 0.3.0-rc.4 包。

## 备用件（变体 B 用；当前配方用 node 镜像内的运行时，可不放）

| 件 | 字节 | sha256 | 获取 |
|---|---|---|---|
| `node/node-v24.24.0-linux-x64.tar.xz` | 32,331,820 | `e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17` | nodejs.org 官方 v24.24.0（与 `node/SHASUMS256.txt` 校验单一致） |
| `node/SHASUMS256.txt` | 3,171 | `b32739fdcdf461db1b6a446350f9fbc8fe147e65bc38976015c6553181de21cb` | nodejs.org 官方校验单 |
| `pnpm/pnpm-11.7.0.tgz` | 4,590,455 | `deafa7ec98a1218b6a047289b92fbe2395c1e22d3495bb711653013218ee15ee` | npm registry `pnpm@11.7.0` |

## 校验

```sh
cd docker/gpustack/vendor && sha256sum -c --ignore-missing SHA256SUMS
```

`--ignore-missing` 会忽略未放置的备用件；必需 2 件缺失或失配仍会报错（rc=1）。

`SHA256SUMS` 与上表同步维护；构建脚本本身在 Dockerfile 内联复核 harness 包 sha，
不一致即构建失败（fail-closed）。
