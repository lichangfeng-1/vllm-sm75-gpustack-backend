# 引擎文档 · fastllm 线（sm75-fastllm，FL）

[fastllm](https://github.com/ztxz16/fastllm)（`ftllm` 官方模块名，Apache-2.0）在 SM75 多卡上的 GPUStack 面板合并形态。现行镜像为 2026-12-26 真基线重建：社区复现分支 `shenyan-008/fastllm` 的 `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`（commit `1c5ffcf8a`，上游 ztxz16/fastllm v1.9.3）一次编译出 SSD prefix cache ＋ post-W12 面板合并层 = **`sm75-fastllm:v2-rebuild-v1-panel-v5`**（`sha256:0fc5908e494e…`，约 47.1 GB），上卡 smoke 过（2026-12-26 窗口；**FL 引擎无 `/health` 路由，活体探测用 `/v1/models` 或 `/metrics`**）。**本仓随附面板适配层源码**（`docker/gpustack/fastllm/`），详见 `docker/gpustack/fastllm/README.md`。

## 一、基本盘

| 项 | 值 |
|---|---|
| 引擎 | fastllm（上游 ztxz16/fastllm v1.9.3；复现基线＝社区分支 `shenyan-008/fastllm` 的 `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`@`1c5ffcf8a`，含 FP8×NVFP4／SSD prefix cache；入口 `python -m ftllm.cli server`） |
| 镜像（现行） | `sm75-fastllm:v2-rebuild-v1-panel-v5`（`sha256:0fc5908e494e…`，约 47.1 GB；v5 分支一次编译＋post-W12 面板合并层，2026-12-26 重建、上卡 smoke 过）。历史链 `sm75-fastllm:v1-gpustack`（源码编译 ftllm＋`fl-entrypoint.sh`，`FLP_MODULE=ftllm.cli`）→ `…-panel-v1`（并入 SM75 面板）→ `…-panel-v2/v3`（本仓 `Dockerfile.fastllm-panel-v3`）tag 保留不删 |
| 推荐硬件 | 4×Tesla T10 16 GiB（TP4 复现形态，2026-12-25 实测窗口）；TP8 适配列为路线 |
| 后端注册 | 字段形态同 [gpustack/backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md)；**面板层不设 ENTRYPOINT，由后端版本键显式给入口**；具体版本名/镜像 tag 见 `pkg-v1.21-fl`／`pkg-v1.22-fl` Release 说明 |
| 面板 | 与 SM75/RT 线同源控制台（`SM75_ENGINE_URL` 指向 FL 引擎端口） |

## 二、启动参数与环境变量

- **引擎侧**：社区复现分支 `shenyan-008/fastllm`（`pr/qwen4-sm75-fp8-nvfp4-ssd-v5`，重建基线 commit `1c5ffcf8a`；首版四卡复现记录 `ea62074e`）含 34 个 `FASTLLM_*`／`FT_*` env 与 args（含 `--gpu_mem_ratio 0.96`；`--tp 0,1,2,3` 映射为行参数 `--tensor-parallel-size=4`＋适配器 `--tp auto`）。**注意**：`FASTLLM_QWEN4_*`／`PSTATE_*`／`PREFIX_V5_*` 为社区私有旋钮，官方上游无这些键。完整可跑参数块见对应 Release 说明，仓内未随附 FL 专用 paste 块。
- **适配层 env（仓内实证，`fl-runtime-entrypoint-v3.py`）**：

| 键 | 含义 | 默认／回退 |
|---|---|---|
| `FLP_MODULE` | 引擎模块名（`ftllm.cli`） | 层内固定 |
| `FLP_PYTHON`／`FLP_TRANSLATE_ONLY` | 解释器选择／仅翻译参数不启进程（调试） | 默认引擎自起 |
| `POWER_MODE=pstate`＋`PSTATE_*` | 同 RT 线 P8 链（supervisor 消费 `/tmp/pstate-command.json`、写 `/tmp/pstate-state.json`，`PSTATE_METRICS_URL` 由引擎端口推导） | `SM75_PSTATE_DISABLE=1`＝不拉 supervisor（负控已验证） |
| `SM75_ENGINE_URL`／`SM75_ENGINE_PORT` | 面板回源引擎地址 | external 模式必填 |

## 三、注意事项

1. **P8 链缺件根因与修复同 RT 线**：external 模式 `server.mjs` 启动路径不拉 `pstate-supervisor.sh`；`nvidia-pstated` 依赖的 `libnvidia-api.so.1` 镜像原本不带。panel-v2 修复＝COPY 宿主驱动同版 NvAPI shim＋适配器起 supervisor（Dec-14 版脚本已在 panel-v1）。
2. **console 语义 known gap（非镜像缺陷）**：新面板 store 里 external profile 不会被运行时 env 导入自动切成 `power.mode=pstate`，此时 POST `/console-api/power/p8` 返回「当前运行配置不是 P-State 模式」——与生产 SM75 档「P8待生效」观察同源；生产 P8 目前由宿主侧 `pstate-host` 守护驱动，容器内链真卡验收留档 Release。
3. **D2 修复随层携带**：external speedtest 注入绝对 `engineUrl+'/v1/chat/completions'`（`original-tests.mjs` = 公开仓 cb0bd3c 单文件 overlay，sha `d38e79b1…`，RT 线同判据）；SQL 页保持同源相对。
4. **零卡终验**：`脚本-零卡终验-fl面板镜像-v3.py`（镜像内跑，假引擎只读 bind）20/21 PASS——基线 11 项＋D2 绝对/相对 18001 正负控＋P8 链 5 项＋负控 `SM75_PSTATE_DISABLE=1` 不拉 supervisor；唯一未过项为真卡项，留档。
5. **两二进制不入库**（宿主/上游来源＋体积）：构建时按 `docker/gpustack/fastllm/README.md` 现取。
6. **活体探测无 `/health`**：FL 引擎不挂 `/health` 路由（与 SM75/RT 线不同），面板与脚本判活一律用 `/v1/models` 或 `/metrics`。

## 四、性能摘要

4×T10 面板九档（2026-12-25 窗口＝重建前 `v1` 链）：**1c 均预填 8932.82 tok/s、输出 186.47 tok/s**（九档 9/9，无 65536+ 凹陷；上传记录见 Release 说明）。直测口径与 SM75 线 8 卡面板读数**不可直接比较**；FL 为 fp16 权重＋CPU 卸载形态，吞吐特征与 vLLM 链不同（短上下文优势明显）。重建镜像（panel-v5，v5 分支含 SSD prefix cache）已过 4 卡 smoke（2026-12-26 窗口），同尺九档复测读数以 Release 记录为准。

## 五、回退与开关

- 面板层回退：现行 `v2-rebuild-v1-panel-v5` → 历史 panel-v2/v3 → panel-v1（旧 tag 不删）。
- P8 功能回退：行 env `SM75_PSTATE_DISABLE=1`。
- 引擎回退：`sm75-fastllm:v1-gpustack` 无面板形态仍在链上；不用面板时删 `SM75_PANEL_AUTOSTART`／`SM75_CONSOLE_*`／`SM75_EXTENSIONS` 组。

## 六、上游引用

- **ztxz16/fastllm**：https://github.com/ztxz16/fastllm ，master（基线 tag v1.9.3），Apache License 2.0（NOTICE 已登记归属；`pkg-v1.21-fl` 起发布包显式署名）。
- **shenyan-008/fastllm**：https://github.com/shenyan-008/fastllm ——社区四卡复现分支（首版记录 `ea62074e`；现行重建基线 `pr/qwen4-sm75-fp8-nvfp4-ssd-v5`@`1c5ffcf8a`），含官方无的私有旋钮；本线按该记录认领 TP4 形态。
- 面板负载与 SM75 线同源（DSH、llm_speedtest、SQL_LLM_benchmark 等，见 [NOTICE](../../NOTICE)）。
