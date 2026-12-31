# SM75 × GPUStack 后端仓 · 三个自包含目录（panel / rt / sm75）

本仓是 8×Tesla T10（SM75）上的 vLLM 推理与配套独立面板。顶层只有三个**自包含**产品目录＋根文件（README / NOTICE / LICENSE / 忽略配置）；三个目录各自可独立使用——**部署/构建不依赖其它目录的代码或脚本**——文档中的跨产品指引仅为可选纯文本提示（整仓克隆时可见；历史发布说明按当时目录口径保留）。

## 三个目录，按需取用

| 目录 | 是什么 | 什么时候拉它 | 入口文档 |
|---|---|---|---|
| [`panel/`](panel/README.md) | 独立面板（`sm75-panel:v54`）：面板/工作台/监控/插件，搜索栈编排（Firecrawl＋SearXNG），BenchLocal 验证器，探针源码，构建与部署脚本 | 部署面板；接引擎监控；需要探针/部署脚本 | [panel/README.md](panel/README.md) · [从零教程](panel/docs/panel-deploy-from-zero.md) · [English](panel/docs/panel-deploy-from-zero.en.md) · [agent 提示词](panel/docs/agent-deploy-prompt.md) |
| [`rt/`](rt/README.md) | Pure-RT 引擎线（上游 fishensw/VLLM-SM75 v0.2.1）：探针薄层镜像 `vllm-sm75-rt:v0.2.1-clean-probe-r6c`、探针源码副本、后端注册卡副本、行 env 摘要、历史发布说明 | 使用 Pure-RT 引擎（TP8＋EP4＋DCP4）＋探针 | [rt/README.md](rt/README.md) |
| [`sm75/`](sm75/README.md) | SM75 vLLM 主线（0.35 基座链）：白名单构建器 `build-gpustack.py`＋构建输入＋`bake/` 面板输入快照、行参数/环境变量粘贴块与护栏 | 自建或使用 SM75 vLLM 合并镜像（`vllm-sm75-gpustack:*`）；自建面板层 | [sm75/README.md](sm75/README.md) |

## 想部署什么，拉哪些

| 目标 | 需要的目录 | 备注 |
|---|---|---|
| 只部署面板（1 容器） | `panel/` | Release `panel-v54` 面板镜像分卷；`--panel-only` |
| 面板＋搜索栈（7 容器，默认推荐） | `panel/` | Release `panel-v54` 面板分卷＋搜索栈 6 镜像包（**0 公开拉取**） |
| 面板＋搜索＋BenchLocal（10 容器） | `panel/` | 另需 BenchLocal 验证器镜像 `sm75-bench:20261228-v1`（约 4.1 GB，非公开 registry） |
| RT 引擎＋面板 | `panel/` + `rt/` | 探针薄层镜像接管引擎行，面板看监控 |
| SM75 主线引擎＋面板 | `panel/` + `sm75/` | SM75 合并镜像自带面板层入口；独立面板另起 |
| 只做 SM75 引擎构建 | `sm75/` | `python3 sm75/build-gpustack.py --context <空目录>` 可干跑自检（`COPY_SOURCES_OK`） |

## 获取方式

```bash
# 整仓（三个目录全有）；发布 tag 为 panel-v54
git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend && git checkout panel-v54

# 只要某几个目录（sparse-checkout；仅建议网络良好时使用）
#   旁注：panel/ 约 15,029 个文件 / 约 284 MB；弱网（约 35 KB/s）实测 600 s 仍未完成 —— 弱网请直接用下方「部署包」
git clone --filter=blob:none --sparse https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
git sparse-checkout set panel rt     # 或 "panel"、"panel sm75"
git checkout panel-v54

# 弱网/无 git：直接下部署包（panel-v54-deploy-bundle.tar.gz，1.4 MB，58 文件，解包得 panel/）
BASE=https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend/releases/download/panel-v54
curl -fLO $BASE/panel-v54-deploy-bundle.tar.gz && tar -xzf panel-v54-deploy-bundle.tar.gz
# 大件（镜像分卷）下载/断点续传/最少件校验对照见 panel/docs/panel-deploy-from-zero.md §三
```

- 面板部署另有 **部署包资产** `panel-v54-deploy-bundle.tar.gz`（`panel/` 部署必需件＋`panel/vendor/README.md`、`panel/offline/README.md`；**弱网首选**，1.4 MB）与 Release `panel-v54` 的其它资产，见 [panel/README.md](panel/README.md) 与 [从零教程 §三/§十二](panel/docs/panel-deploy-from-zero.md)（含弱网下载/断点续传/最少件校验对照）。
- 引擎发布说明：SM75 线 [sm75/releases/](sm75/releases/) · RT 线 [rt/releases/](rt/releases/)。
- **公开拉取镜像清单**：见各目录 README —— [panel](panel/README.md) · [rt](rt/README.md) · [sm75](sm75/README.md)。默认面板部署（panel+search）**0 公开拉取**；RT 用已构好的探针薄层镜像时 **0 公开拉取**；SM75 自建需公开基座 `vllm/vllm-openai:v0.35.0`（约 36.4 GB）与 node 镜像。

## 实测摘要（读数四标：模型·配置·日期·来源）

| 面 | 读数（均值，tok/s） | 配置 / 日期 | 详见 |
|---|---|---|---|
| 面板独立版 | `sm75-panel:v54`（`sha256:e574058b…`，14 层；参考 Size 4,925,378,413 B，Docker 29 containerd 实测可能 4,925,357,933，以 Id 为准） | 2026-12-31 | [panel/README.md](panel/README.md) |
| SM75 vLLM 主线 预填 | 1c 6322.55 / 4c 6935.18；131072 档 1c 6499.65 / 4c 6564.16 | DF2 生产档；llm_speedtest v3.5，output 1024，8×T10 | [sm75/docs/perf.md](sm75/docs/perf.md) |
| RT 线（历史读数） | 1c 均预填 6,916.28 / 输出 97.97 | v0.2.0.0 链，8×T10，面板九档，512→131072；v0.2.1 未复测 | [rt/README.md](rt/README.md) §四 |

> 各读数绑定其测试日期与配置，换硬件或参数不可直接套用；完整实验表与图表见各自文档。

## 核心特性

- **独立面板（panel/）**：面板与引擎解耦（`sm75-panel:v54` 独立容器）；不接引擎也能用（工作台/设置/监控，无引擎文案如实）；组件化一键部署（panel/search/bench）；`SM75_DISABLE_BROWSER` 可选关浏览器插件；搜索栈与 BenchLocal 验证器编排；探针源码与部署脚本随目录；从零教程＋AI agent 部署提示词。
- **探针薄层（rt/ 提供镜像）**：帧顶层 `host` 17 键、`engine.startup` 白名单、上报间隔钳制 [0.5, 4] s、P8 降档件（`nvidia-pstated`）、兼容无 curl 容器。
- **SM75 vLLM 主线（sm75/）**：0.35 官方基座链白名单构建（`build-gpustack.py`），构建期闸门（`gate-post-build.py`），引擎补丁链与门控包随目录；`bake/` 为面板输入快照（v54）。
- **可复现**：镜像 Id 与 Release 资产 sha256 全部钉定；脚本 fail-closed 校验。

## 旧版路径迁移（v53 → 当前三目录）

| 旧路径（v53 及更早） | 新位置 |
|---|---|
| `docker/gpustack/panel/*` | `panel/*` |
| `docker/gpustack/scripts/*` | `panel/scripts/*` |
| `docker/gpustack/vendor/*` | `panel/vendor/*` |
| `docker/gpustack/Dockerfile.bench`、`benchlocal-entrypoint.py` | `panel/bench/` |
| `docs/panel-deploy*.md`、`docs/platform.md`、`assets/panel-*.png` | `panel/docs/`、`panel/assets/` |
| `docs/engines/rt.md`、`docs/releases/*-rt*` | `rt/README.md`、`rt/releases/` |
| `docs/engines/sm75.md`、`docs/perf-sm75.md`、`docs/tp4-4card.md`、`docs/engines/fl.md` | `sm75/README.md`、`sm75/docs/` |
| `docker/gpustack/{Dockerfile.gpustack,build-gpustack.py,gate-post-build.py,mk_out_diff.py,engine,payload}`、`docker/{v0.1.7,vllm-main-sm75,vllm-sm75-beta7}`、`gpustack/*` | `sm75/*`、`sm75/gpustack/*` |
| `docs/releases/*-sm75*`、`assets/perf-*` | `sm75/releases/`、`sm75/assets/` |

## 文档 / 致谢 / 许可

- 各目录 README 与文档见上表；上游归属与许可清单见 [NOTICE.md](NOTICE.md)；许可见 [LICENSE](LICENSE)。
- 英文总览：[README.en.md](README.en.md)。

### 致谢

- **vLLM** 与 **GPUStack**：推理引擎与服务管理层。
- **VLLM-SM75（fishensw）**：SM75 适配链上游；本项目在 8×T10 上验证并回传数据。
- **DeepSeek Harness（DSH）**：面板工作台与插件运行时。
- **Firecrawl**、**SearXNG**、**BenchLocal**：搜索栈与评测套件。
- **nvidia-pstated**：P8 降档守护（未修改发行二进制）。
- **SQL_LLM_benchmark**、**llm_speedtest**：面板评测扩展的上游页面/后端（本地只做集成）。
- 以及 NOTICE.md 列出的全部上游作者与依赖。

### 许可

本仓自有部分许可见 [LICENSE](LICENSE)；各上游组件与第三方依赖的归属与许可见 [NOTICE.md](NOTICE.md)。
