# vLLM-SM75 × GPUStack 自定义后端 · 三引擎总览

把 SM75（NVIDIA Turing 老卡优化）推理引擎接入 GPUStack 自定义后端，让 Tesla T4 / T10 这类 Turing 卡在 GPUStack 里跑大模型。本仓是**纯源码交付仓**：推理能力来自上游——vLLM 0.35 与 [VLLM-SM75](https://github.com/fishensw/VLLM-SM75)（主线构建输入 v0.1.7；RT 线 Pure-RT 引擎＝同源 v0.2.0.0）、[fastllm](https://github.com/ztxz16/fastllm)（v1.9.3，社区四卡复现分支 [shenyan-008/fastllm](https://github.com/shenyan-008/fastllm) `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`）、官方基座镜像 `vllm/vllm-openai:v0.35.0`；本仓只做适配、打包与构建配方，不重新分发模型权重。

## 为什么是 GPUStack？为什么多引擎？

**为什么单机 8 卡还要上 GPUStack？** 直接起个引擎确实更快上手——跑通只是一天的事，但把它变成可管理、可复现、可回退的服务，才是长期在用的部分。GPUStack 的自定义后端可以直接接管任意定制镜像；建模、启停、路由全链路有 API，AI Agent 得以全程协作——每一步都留痕、可回读、可断言；多配置并存与配置历史回溯让 A/B 调试格外省事；统一路由网关对外始终只暴露一个模型名，底层引擎怎么切、怎么调优，调用方完全无感。本项目调优期间的几十次实验、十几条实验行的起停切换，没有一次是手点出来的。

**为什么三条引擎线？** 35B 的 MoE 要装进 8 张 16GB 的卡，必须靠张量并行/专家并行切分加定制内核才跑得动——vLLM 生态（含 SM75 适配链）是当前能同时承载这套并行策略与自定义 kernel 的推理栈，SM75 主线的全部优化都落在这条链上。Pure-RT 与 fastllm 是两条对照线：同一块硬件、同一个面板形态下，比较不同引擎的延迟与吞吐特征（RT 线无投机 4 并发长档更稳，FL 线四卡短上下文响应更快），也让面板与部署工具链在三种引擎形态上保持通用。

## 三引擎总览

| 引擎 | 性质 | 适用卡数 | 文档 | 代表读数（均带窗口注记） |
|---|---|---|---|---|
| **SM75 vLLM**（主线） | vLLM 0.35 SM75 定制链：门控优化包（HC 融合/DCP4/NVFP4 KV/DFlash2 投机）＋面板一体 | 8×T10（TP8＋EP8＋DCP4）；4×T10 兼容路径 | [docs/engines/sm75.md](docs/engines/sm75.md) | 面板九档 1c 均预填 6322.55、输出均值 109.84 tok/s；131072 档预填 6499.65（DF2 投机，2026-12-22 窗口） |
| **Pure-RT** | Pure-RT v0.2.0.0（fishensw/VLLM-SM75 同源 v0.2.0.0 源码）＋vision 999/413 补丁＋本仓面板合并层（P8 链/D2 修复随层） | 8×T10（TP8＋EP4＋DCP4） | [docs/engines/rt.md](docs/engines/rt.md) | 面板九档 1c 均预填 6916.28、输出 97.97 tok/s（无投机，2026-12-25 窗口） |
| **fastllm** | ftllm 1.9.3＋社区复现分支 v5（FP8×NVFP4×SSD prefix cache，一次编出）＋本仓面板合并层（`python -m ftllm.cli server`） | 4×T10（TP4） | [docs/engines/fl.md](docs/engines/fl.md) | 面板九档 1c 均预填 8932.82、输出 186.47 tok/s（2026-12-25 窗口） |

> 所有读数绑定各自「硬件＋镜像＋参数」窗口，换硬件或参数不可直接套用；三线现行镜像链均为 2026-12-26 真基线重建产物（上卡 smoke 已过，tag 与指纹见各引擎文档），九档性能读数出自重建前同尺配置窗口；完整九档表、里程碑与历史图见 [docs/perf-sm75.md](docs/perf-sm75.md)。

## 最小复现入口（SM75 主线，五步）

1. **取构建件**：基座 `vllm/vllm-openai:v0.35.0` 与 node 镜像构建者自取；两件离线构建件按 [docker/gpustack/vendor/README.md](docker/gpustack/vendor/README.md) 放置并校验 sha256（harness 包在 `pkg-v1.20` Release 资产里）。
2. **构建**：
   ```bash
   git -c core.autocrlf=false clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
   cd vllm-sm75-gpustack-backend
   python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx   # 仅组装白名单上下文（含 COPY 源解析断言）
   python3 docker/gpustack/build-gpustack.py --tag vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
   # --context / --tag / --iidfile 三选一互斥；--tag 只定 SM75_VERSION 版本串、不落 docker tag（防覆盖），按末尾「BUILT sha256:<iid>」手动打 tag：
   docker tag <iid> vllm-sm75-gpustack:v0.1.7-cn-rebuild-v1-panel-v5
   ```
   成功标志：日志尾 `GATE_SUMMARY fails=0` 与 `BUILT sha256:…`。构建后门自动校验上游链 seal、追加层数 ≤2、体积 ≤40 GB、父镜像 Id 钉定。境外环境覆盖 node 镜像为官方源：`--build-arg NODE_IMAGE=docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54`（digest 已在配方钉死，内容相同）。
3. **起 GPUStack 并注册后端版本**：server/worker 用官方 `quay.io/gpustack/gpustack:v2.3.1` 镜像；注册六字段逐项填法与为什么见 [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)（版本名带 `-custom` 后缀、镜像写完整 tag、入口覆盖 `python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve`、框架 CUDA、执行命令留空）。
4. **部署模型**：后端参数整块粘贴 [gpustack/args-paste-v1.txt](gpustack/args-paste-v1.txt)（30 行），环境变量整块粘贴 [gpustack/env-paste-v1.txt](gpustack/env-paste-v1.txt)（70 行，含显存/内存申报两项硬性值，换机器按实测重算）。`--speculative-config` 里草稿模型绝对路径按你的盘上位置改。手改后跑 `bash gpustack/lint-paste-v1.sh` 做结构护栏。逐项含义见 [docs/engines/sm75.md](docs/engines/sm75.md)。
5. **验证**：`GET /v1/models` 看 `max_model_len` 未被钳成 8192、对外名回显正确；面板端口（默认 1615，取 env）`/` 返回 200；详细门禁探针表见版本卡 §六。

RT／FL 线的后端注册形态同上（入口由后端版本键显式给出），参数块与 Release 说明见各自引擎文档。

## 运行环境

- 8×Tesla T10 16 GiB／卡（主线）；主机内存 ≥ 251 GiB（engram CPU 卸载硬门）；数据盘 ≥ 250 GB。
- Ubuntu 24.04、NVIDIA 驱动 580.178.04（CUDA 13.0；620.70.10 亦验证可用——启用宿主级 P-State 时 NVAPI 件须与驱动版本对齐）、Docker 29.x、NVIDIA Container Toolkit 1.2x、GPUStack v2.3.1。
- 构建宿主建议零 GPU 占用；`--memory`/`--cpu-quota` 封顶护生产宿主。

## 性能与台账

- **三档终态（SM75 线，配置维度）**：生产＝DF2 投机（FP8 权重 × NVFP4 KV × `SM75_NVFP4_MAX_LOCAL=8192`）、无投机档、FP8×FP8 回退档——该线现行镜像统一为 `v0.1.7-cn-rebuild-v1-panel-v5`（2026-12-26 真基线重建），档间只差参数/env；配置对照表与档间派生见 [docs/engines/sm75.md](docs/engines/sm75.md) §六。
- **九档全表 / 演进里程碑 / 历史图**：[docs/perf-sm75.md](docs/perf-sm75.md)
- **优化台账（在役 / 判负未采纳 / 候选，全量条目）**：[docs/ledger.md](docs/ledger.md)——8×T10 上评估过 56 项：在役 25 项、判负未采纳 27 项、候选未验证 4 项。
- **平台界面实拍（监控/会话/工作台/评测/拓扑）**：[docs/platform.md](docs/platform.md)
- **四卡 TP4 兼容路径**：[docs/tp4-4card.md](docs/tp4-4card.md)

## 仓库结构速览

```
├── README.md / README.en.md      本文（三引擎总览＋复现入口）
├── LICENSE / NOTICE               Apache-2.0 与上游归属清单
├── assets/                        性能图与面板截图（docs/ 内引用）
├── docs/                          引擎文档、全表、台账、重构方案、复现核对
│   └── engines/{sm75,rt,fl}.md    每引擎：参数表＋env 表＋注意事项＋性能摘要
├── gpustack/                      后端注册卡＋四块可粘贴配置＋lint 护栏
└── docker/
    ├── gpustack/                  交付构建链：engine 薄层 / payload 门控包 /
    │                              panel 负载 / rt-panel-v3 / fastllm / vendor / build 脚本
    ├── vllm-main-sm75/            上游 SM75 源码链输入（FlashQLA＋补丁，随仓原文）
    ├── vllm-sm75-beta7/           上游 overlay（补丁与四卡 profile 卡）
    └── v0.1.7/                    上游构建脚本片段
```

## 构建链说明（详版）

SM75 主线以官方 `vllm/vllm-openai:v0.35.0` 为基座（构建脚本钉父镜像 Id，不符即失败），叠加上游 VLLM-SM75 v0.1.7 构建输入、TP8 几何门、HC 融合、engine-lite 与门控包 `vllm_sm75`（镜像内 `payload/`，只新增不覆盖上游文件；`VLLM_SM75_OPT=auto` 只开已验证项，`0` 全关等于原基线）；第 10b–10p 步依次叠加构建期优化薄层（配置包绑定／E4 分片采样／FP8 窗口门／DCP FI AG/RS／面板端口取 env／起服预热／WMMA 预填／fused_fragments／Direct DCP／NVFP4 解锁与 MAX_LOCAL 门／DFlash2 深度适配）——全部 env 门控、可逐项回退。**终态镜像＝官方基座＋至多 2 层 COPY**。现行基线为 2026-12-26 真基线重建链：`vllm/vllm-openai:v0.35.0` → 本仓构建链＋优化层 → post-W12 面板合并层，产物 tag `v0.1.7-cn-rebuild-v1-panel-v5`。BenchLocal 验证器运行时层见 `docker/gpustack/Dockerfile.bench`；RT/FL 面板层见 `docker/gpustack/rt-panel-v3/`、`docker/gpustack/fastllm/`。

## 许可与归属

推理侧能力全部来自上游项目（vLLM、[VLLM-SM75](https://github.com/fishensw/VLLM-SM75)、[fastllm](https://github.com/ztxz16/fastllm)、FlashInfer 等），本仓只做适配与打包；上游文件保持原样、许可声明保留在文件头。详见 [NOTICE](NOTICE) 与 [LICENSE](LICENSE)。
