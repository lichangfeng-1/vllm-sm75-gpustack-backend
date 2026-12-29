# NOTICE — vllm-sm75-gpustack-backend

本仓是 SM75（Turing 老卡优化版 vLLM）对接 GPUStack 自定义后端的**纯源码交付仓**。推理侧能力全部来自上游项目，本仓只做适配与打包，不重新分发模型权重。下表汇总各组件归属与许可，逐项细节见后文。

## 一、上游归属一览

| 组件 | 用途 / 仓内位置 | 上游来源与版本 | 许可 | 链接 |
|---|---|---|---|---|
| **VLLM-SM75** | 上游基座与 SM75 适配输入：`docker/vllm-main-sm75`、`docker/vllm-sm75-beta7`、`docker/v0.1.7`；Pure-RT 上游源码 | 标签 v0.1.7-beta2（上游自述预发布版）；0.35 构建以 v0.1.7 构建线为输入；Pure-RT 上游 v0.2.1（commit `de34a498`） | Apache-2.0 | https://github.com/fishensw/VLLM-SM75 |
| **vLLM** | 官方 0.35 基座镜像（构建期由构建者自取，本仓不随附镜像） | v0.35.0 | Apache-2.0 | https://github.com/vllm-project/vllm |
| **FlashInfer** | PCIe-IPC allreduce 回填（`VLLM_ALLREDUCE_USE_FLASHINFER_PCIE_IPC`） | 上游主线 | Apache-2.0 | https://github.com/flashinfer-ai/flashinfer |
| **FlashQLA SM75** | 构建期编译的 CUDA GDN 实现（`docker/vllm-main-sm75/flashqla-sm75/`，vendored） | commit `187b932dbd11940f0bcf52fb3675dd47fd69f313` | MIT | https://github.com/1CatAI/1Cat-vLLM |
| **vllm-turing** | 门控包 `gdn_tc` 的张量核 GDN chunk 内核来源（`docker/gpustack/payload/vllm_sm75/gdn_tc/`） | 内核本体未修改，仅改包路径与环境变量名（见 `gdn_tc/SOURCE.md`） | 见上游仓 | https://github.com/cookjohn/vllm-turing |
| **LMCache** | 面板层 `lmcache/` 的集成与兼容补丁（含 packed-KV 本地 backport） | 基线 tag v0.5.5-cu129 | Apache-2.0 | https://github.com/LMCache/LMCache |
| **SQL_LLM_benchmark** | 面板 SQL 判分扩展的上游页面（`docker/gpustack/panel/extensions/sql/`） | pin commit `2aa49062f411928acd02d90ac8dddffe1b77a00e`（V1.2.4，见 `UPSTREAM-v20261029.md`）；现行页面 V1.2.6-sm75.2（`manifest.json` 记 commit `d580a09d…`） | 见上游仓 | https://github.com/wangxian001/SQL_LLM_benchmark |
| **llm_speedtest** | 面板测速扩展的上游页面与后端（`docker/gpustack/panel/extensions/speedtest/`） | v3.5（提交 `07895cffd90bb9ff4847695ed7f90d097832518c`） | 见上游仓 | https://github.com/gengchaogit/llm_speedtest |
| **fastllm** | FL 线后端引擎上游（已归档，仅探针保留 `adapters_fastllm.py`） | 基线 tag v1.9.3 | Apache-2.0 | https://github.com/ztxz16/fastllm |
| **shenyan-008/fastllm** | FL 线 v2 社区复现分支（FL 构建输入基线，承上游 ztxz16/fastllm） | 分支 `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`（commit `1c5ffcf8a`） | Apache-2.0 | https://github.com/shenyan-008/fastllm |
| **DeepSeek DSH** | 面板/工作台运行时 `@deepseek-ai/dsh`（镜像内分发未修改的 node_modules 构建件） | v0.3.0-rc.4 | MIT | — |
| **Node.js** | 面板 sidecar 运行时（构建期从官方分发源获取未修改的 Linux x64 发布件） | 官方发布件 | MIT | https://nodejs.org/ |
| **pnpm** | 随 DSH node_modules 分发的包管理器（仅工作台内部使用） | 随 DSH 分发 | MIT | https://pnpm.io/ |
| **nvidia-pstated** | P8 容器侧降档守护（`docker/gpustack/panel/probe/p8/`） | v1.0.9，未修改发行二进制（sha256 `4bf5b5eba202…`） | GPL-3.0-only | https://github.com/sasha0552/nvidia-pstated |
| **DuckDB** | 面板 SQL 判分扩展内嵌引擎（cp314 轮子随构建上下文提供） | 1.5.6 | MIT | https://duckdb.org/ |
| **GSD Core** | 面板 dsh-seed 预置插件 `dsh-gsd` 的捆绑引擎（`docker/gpustack/panel/dsh-seed/plugins/dsh-gsd/gsd-core/`，上游原件保留） | 1.26.0（npm `@opengsd/gsd-core`） | MIT | https://github.com/open-gsd/gsd-core |
| **PPT Master** | 面板 dsh-seed 预置插件 `dsh-ppt-master`（本地 fork＋vendored upstream，`dsh-seed/plugins-pkg/dsh-ppt-master-1.4.1-local.2.tgz`） | fork 1.4.1-local.2；上游范围见插件 `upstream/VENDOR.json` | MIT | https://github.com/xt230/dsh-ppt-master |
| **LibreOffice** | 镜像内 `/opt/libreoffice26.8` 独立安装；`vendor/lo26` 物料随 Release 资产 | 26.8.4（26.8.4.1） | MPL-2.0 等（TDF 等） | https://www.libreoffice.org/ |
| **ipsenav-browser / ipsenav-browser-core** | 面板 dsh-seed `plugins-pkg/ipsenav-browser-0.13.0.tgz`、`ipsenav-browser-core-0.24.0.tgz` 与镜像 `/opt/ipsenav` | 0.13.0 / 0.24.0 | GPL-3.0-or-later | https://github.com/42ans/dsh-plugin-ipsenav-browser ・ https://github.com/42ans/Ipsenav-browser |
| **社区 DSH 插件 7 件** | `docker/gpustack/panel/dsh-seed/plugins-pkg/community/`（默认 off；来源见 `manifest-v1.json`） | notify-me 1.28.19 / manage-session 2.1.76 / archive-manager 1.12.2 / agent-teams 0.1.34 / thinking-levels 4.17.27 / context 0.101.2 / ppt 1.3.5 | MIT ×5、Apache-2.0 ×2 | npm 页面（见 `manifest-v1.json`） |
| **SM75 自研 DSH 插件** | `dsh-firecrawl`、`dsh-mineru`、`dsh-lo26`、`dsh-gsd`（GSD Core 的 DSH 包装插件，包装代码沿用本仓许可）、`dsh-sm75-debug`、`dsh-zh-first`（`docker/gpustack/panel/dsh-seed/plugins/` 与 `plugins-pkg/`） | — | Apache-2.0（本仓；`dsh-gsd` 捆绑引擎与随包 LICENSE 为上游 MIT，见上 GSD Core 行） | 本仓 |
| **Firecrawl** | 面板搜索栈（Firecrawl API 及其依赖编排） | v2.11.987／commit `f9f78be…`（版本/commit 见 `docker/gpustack/panel/README-stack.md`「上游版本」） | AGPL-3.0 | https://firecrawl.dev |
| **SearXNG** | 面板搜索栈的搜索后端（`docker/gpustack/panel/searxng/`，含本地三引擎补丁） | 2026.12.26-34c1913／commit `34c1913…` | AGPL-3.0-or-later | https://github.com/searxng/searxng |
| **BenchLocal 验证器** | 面板 BenchLocal 扩展与 3 套题包（`docker/gpustack/panel/benchlocal-verifiers/`、`docker/gpustack/panel/benchlocal-native/`） | 镜像与题包说明见 `README-stack.md`「BenchLocal 雷达图 3 套验证器」节 | MIT | 见仓内路径 |

## 二、逐项归属与说明

- **VLLM-SM75**（上游基座与 SM75 适配）：https://github.com/fishensw/VLLM-SM75 ，标签 v0.1.7-beta2（上游自述预发布版），Apache License 2.0（全文见仓根 LICENSE）。
  - 本仓 0.35 构建以该仓 **v0.1.7** 构建线为上游输入：`docker/vllm-main-sm75`（源码编译 FlashQLA 与补丁 0001/0002/0005/0006）、`docker/vllm-sm75-beta7` overlay（补丁 0007–0011 等）与 `docker/v0.1.7` 构建脚本片段，均按上游原文使用、未改写；README「实测」节读数即在该构建线（SM75 定制链）上测得。本仓另有基于 v0.1.7 / v0.1.8-beta 构建线的实测工作与验证记录。
  - Pure-RT 线以上游 `v0.2.1` clean 树（commit `de34a498`）为引擎本体，本仓只提供探针薄层镜像与面板栈。
- **vLLM**（0.35 官方基座镜像）：官方 `vllm/vllm-openai:v0.35.0`，构建期由构建者自取（本仓不随附镜像），Apache License 2.0。
- **FlashInfer**（pcieipc PCIe-IPC allreduce 回填）：https://github.com/flashinfer-ai/flashinfer ，Apache License 2.0。
- **FlashQLA SM75**（`docker/vllm-main-sm75/flashqla-sm75/`，构建期编译的 CUDA GDN 实现）：vendored 自 https://github.com/1CatAI/1Cat-vLLM ，commit 187b932dbd11940f0bcf52fb3675dd47fd69f313，MIT License（声明见 `docker/vllm-main-sm75/notices/`）。
- **vllm-turing**（门控包 `gdn_tc` 的张量核 GDN chunk 内核来源）：https://github.com/cookjohn/vllm-turing ，内核本体未修改，仅改包路径与环境变量名（见 `docker/gpustack/payload/vllm_sm75/gdn_tc/SOURCE.md`）。
- **LMCache**（面板层 `lmcache/` 的集成与兼容补丁）：https://github.com/LMCache/LMCache ，基线 tag v0.5.5-cu129，Apache License 2.0；packed-KV 兼容补丁为本地 backport（非上游已发布修复，见 `docker/gpustack/panel/lmcache/patches/README.md`）。
- **SQL_LLM_benchmark**（面板 SQL 判分扩展的上游页面）：https://github.com/wangxian001/SQL_LLM_benchmark ，上游 pin 记录 commit `2aa49062f411928acd02d90ac8dddffe1b77a00e`（V1.2.4，见 `docker/gpustack/panel/extensions/sql/UPSTREAM-v20261029.md`）；现行页面 `V1.2.6-sm75.2` 的 `manifest.json` 记录 commit `d580a09dcd7b82c59fe955200716cf35af684d65`。本地补丁只改判分器选查询逻辑与页面使用体验，不改题面与判分口径（见 `docker/gpustack/panel/extensions/sql/UPSTREAM-*.md`）。
- **llm_speedtest**（面板测速扩展的上游页面与后端）：https://github.com/gengchaogit/llm_speedtest ，v3.5（提交 `07895cffd90bb9ff4847695ed7f90d097832518c`）；本地集成不改页面字节（见 `docker/gpustack/panel/extensions/speedtest/UPSTREAM.md`）。
- **fastllm**（FL 线后端引擎上游，已归档）：https://github.com/ztxz16/fastllm ，master（基线 tag v1.9.3），Apache License 2.0；FL 线已归档，本仓不再随附其构建层与适配脚本（仅探针含 `docker/gpustack/panel/probe/adapters_fastllm.py`；历史说明见 `docs/engines/fl.md`）。
- **shenyan-008/fastllm**（FL 线 v2 社区复现分支，FL 构建输入基线）：https://github.com/shenyan-008/fastllm ，分支 `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`（commit `1c5ffcf8a`），Apache License 2.0（承上游 ztxz16/fastllm）。
- **DeepSeek DSH**（`@deepseek-ai/dsh`，面板/工作台运行时）：v0.3.0-rc.4，**MIT License**（随包 LICENSE 声明；镜像内分发其未修改的 node_modules 构建件）。
- **Node.js**（面板 sidecar 运行时，构建期从官方分发源获取未修改的 Linux x64 发布件）：https://nodejs.org/ ，MIT License。
- **pnpm**（随 DSH node_modules 分发的包管理器，仅工作台内部使用）：https://pnpm.io/ ，MIT License。
- **nvidia-pstated**（P8 容器侧降档守护，面板链使用；GPL-3.0-only，https://github.com/sasha0552/nvidia-pstated ）：未修改发行二进制（v1.0.9，sha256 `4bf5b5eba202…`），声明见 `docker/gpustack/panel/probe/p8/NOTICE` 与 `docker/gpustack/panel/probe/p8/nvidia-pstated.NOTICE`（GPL-3.0 全文见 `docker/gpustack/panel/probe/p8/LICENSE-GPL-3.0.txt`）。
- **DuckDB**（面板 SQL 判分扩展内嵌引擎，cp314 轮子随构建上下文提供）：https://duckdb.org/ ，MIT License。
- **Firecrawl**（面板搜索栈，上游 v2.11.987／commit `f9f78be…`，AGPL-3.0）与 **SearXNG**（上游 2026.12.26-34c1913／commit `34c1913…`，AGPL-3.0-or-later；含本地三引擎补丁）：版本、提交与镜像 tag 见 `docker/gpustack/panel/README-stack.md`「上游版本」节；SearXNG 上游源码地址 https://github.com/searxng/searxng 。
- **BenchLocal 验证器**（面板 BenchLocal 扩展与 3 套题包，MIT）：脚本见 `docker/gpustack/panel/benchlocal-verifiers/`、`docker/gpustack/panel/benchlocal-native/`；镜像与题包说明见 README-stack「BenchLocal 雷达图 3 套验证器」节。
- **GSD Core**（`@opengsd/gsd-core` 1.26.0，MIT，https://github.com/open-gsd/gsd-core ）：`dsh-seed/plugins/dsh-gsd/gsd-core/` 为上游 npm 包原件（727 上游文件＋2 安装标记 `VERSION`/`.gsd-runtime`）；LICENSE（MIT）见 `dsh-seed/plugins/dsh-gsd/LICENSE`；73 个 `gsd-*` skill 仅在 frontmatter 后追加一段 DSH 宿主说明。
- **PPT Master**（本地 fork © 2026 xt230，MIT；vendored upstream © 2025-2026 Hugo He，MIT）：`dsh-seed/plugins/dsh-ppt-master/`（`upstream/LICENSE`、`upstream/VENDOR.json` 白名单 13,261 条）。
- **LibreOffice 26.8.4**（MPL-2.0 等，TDF 等）：镜像内 `/opt/libreoffice26.8/` 独立安装（其 LICENSE/NOTICE/CREDITS 随镜像）；`vendor/lo26/` 物料经 Release 资产分发。
- **ipsenav-browser 0.13.0 / ipsenav-browser-core 0.24.0**（GPL-3.0-or-later；https://github.com/42ans/dsh-plugin-ipsenav-browser 、https://github.com/42ans/Ipsenav-browser ）：npm 原包随仓（`docker/gpustack/panel/dsh-seed/plugins-pkg/ipsenav-browser-0.13.0.tgz`、`ipsenav-browser-core-0.24.0.tgz`，含 `package/LICENSE` 与源码）；许可全文随仓：`docker/gpustack/panel/licenses/LICENSE-ipsenav-browser-GPL-3.0.txt`、`LICENSE-ipsenav-browser-core-GPL-3.0.txt`；源码可得性声明：对应源码即上述两个 npm 包原件（core 含 `package/src/`；browser 为包根 JS，如 index.js/client.js/scripts.js）及镜像内 `/opt/ipsenav/materials/` 与 `/opt/ipsenav/app/node_modules/`；构建期同时装入镜像 `/opt/ipsenav`。
- **社区 DSH 插件 7 件**（MIT ×5：dsh-notify-me、dsh-manage-session、@nanmicoder/dsh-agent-teams、dsh-thinking-levels、dsh-ppt；Apache-2.0 ×2：@michengai/dsh-archive-manager、dsh-context）：`docker/gpustack/panel/dsh-seed/plugins-pkg/community/`，各包内 `package/LICENSE` 随包；默认 off。
- **SM75 自研 DSH 插件**（dsh-firecrawl、dsh-mineru、dsh-lo26、dsh-gsd 包装插件、dsh-sm75-debug、dsh-zh-first）：Apache-2.0（本仓；`dsh-gsd` 为 GSD Core 的 DSH 包装插件，包装代码沿用本仓许可，捆绑引擎 `gsd-core` 与随包 LICENSE 为上游 MIT，见上）；`dsh-sm75-debug` 的 `skills/gpu-debug-playbook/` 为自研判据手册。
- 针对 SM75／T10 硬件的运行期优化（Firefly、QSA 系列、HC 融合等）来自上游树，不属本仓二次开发。
- 上游作者与其第三方依赖的原始许可声明保留在各文件头部，本仓不移除、不改写。

## 三、本仓自研范围

本仓在自研作用域内做适配与打包，上游文件保持原样：

- `gpustack/`：GPUStack 对接层——参数／环境变量粘贴块与结构护栏、后端注册卡。
- `docker/gpustack/`：0.35 官方基座链构建器——`Dockerfile.gpustack`、白名单构建器 `build-gpustack.py`、引擎补丁链 `engine/`、门控包 `payload/`、面板层 `panel/`（含 `dsh-seed/` 预置插件树、`licenses/` 许可文本、`scripts/` 辅助脚本）、离线件清单 `vendor/`。
- `docker/vllm-main-sm75/`、`docker/vllm-sm75-beta7/`、`docker/v0.1.7/`（构建输入三件）：上游 VLLM-SM75 v0.1.7 构建输入原文。

构建与运行期的完整步骤见仓根 README；后端注册字段逐项说明见 `gpustack/backend-version-card-v1.md`；独立面板与探针部署见 `docs/panel-deploy.md`。

## 四、致谢

- **VLLM-SM75 作者（fishensw）**：其 SM75 适配链是本项目 0.35 构建线的前提；本项目在 8×T10 上完成环境探测并回传数据后，作者据此发布 v0.1.8-beta（TP8/DCP4 原生支持、Direct DCP、融合 MoE token_alpha 等），本项目完成其 8 卡验证——一次上下游协作闭环，特此致谢。
- **llm_speedtest（gengchaogit）与 SQL_LLM_benchmark（wangxian001）**：面板测速与 SQL 判分扩展的上游实现。
- **fastllm（ztxz16）**：FL 线后端引擎的上游实现。
- **FlashQLA-SM75（1CatAI）、vllm-turing（cookjohn）**：GDN/张量核相关内核来源。
- **LMCache 社区**：缓存分离与管理的上游实现。
- **DeepSeek（DSH）、vLLM 项目与 FlashInfer 团队、Qwen 模型团队**：工作台运行时、推理引擎与内核库、验证模型的基础设施。

上述组件的原始许可声明保留在各文件头部与随包 LICENSE 中，本仓不移除、不改写。
