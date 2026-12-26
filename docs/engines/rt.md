# 引擎文档 · Pure-RT 线（vllm-sm75-rt）

Pure-RT 引擎线（现役 **v0.2.0.0**）与 GPUStack 面板合并形态。现行镜像链为 2026-12-26 真基线重建：`fishensw/VLLM-SM75` v0.2.0.0（commit `a46fdb7`）clean 树按 `rt/docker/Dockerfile.rt-standard` 构建 ＋ vision 999/413 补丁 ＋ 本仓面板合并层 = **`vllm-sm75-rt:v0.2.0.1-rebuild-vision-v1-panel-v5`**（`sha256:c1cf641af093…`，约 3.64 GB），上卡 smoke 过（health 回显 `engine_runtime=sm75-rt`，2026-12-26 窗口）。历史链 `vllm-sm75-rt:v0.2.0.0-standard` → `…-gpustack` → `…-panel-v1/v2/v3` 各 tag 保留不删；**本仓随附面板层源码**（`docker/gpustack/rt-panel-v3/`），引擎镜像构建配方与模型行参数块见对应 Release 说明。

## 一、基本盘

| 项 | 值 |
|---|---|
| 引擎 | Pure-RT v0.2.0.0（源码＝fishensw/VLLM-SM75 v0.2.0.0 clean 树，commit `a46fdb7`；RT 主线，非 SM75 vLLM 定制链） |
| 镜像（现行） | `vllm-sm75-rt:v0.2.0.1-rebuild-vision-v1-panel-v5`＝上游 clean 树＋vision 999/413 补丁＋本仓面板合并层（P8 链/D2 修复随层；`sha256:c1cf641af093…`，约 3.64 GB，2026-12-26 重建，上卡 smoke 过） |
| 推荐硬件 | 8×Tesla T10 16 GiB（TP8＋EP4＋DCP4 部署形态，2026-12-25 实测窗口） |
| 后端注册 | 字段形态同 [gpustack/backend-version-card-v1.md](../../gpustack/backend-version-card-v1.md)（版本名数字形态＋`-custom`；镜像名写完整 tag；入口覆盖由后端版本键显式给出——**面板层 Dockerfile 不设 ENTRYPOINT**）；具体值见 `pkg-v1.21-rt` Release 说明 |
| 面板 | 与 SM75 线同源控制台（1615 形态，端口取 env；DSH 工作台/测速/SQL 扩展） |

## 二、关键环境变量（面板层实证，`docker/gpustack/rt-panel-v3/`）

| 键 | 含义 | 默认／回退 |
|---|---|---|
| `POWER_MODE=pstate` | 启用容器内 P-State 链（面板 P8 按钮依赖） | 置 `SM75_PSTATE_DISABLE=1`＝显式回退（v3 层已**取消强制置 1**，行 env 显式 1 仍可禁用） |
| `PSTATE_GPUS`／`GPU_IDS`／`CUDA_VISIBLE_DEVICES` | 受管卡集 | 按部署卡数 |
| `PSTATE_LOW`／`PSTATE_HIGH` | 空闲/活动目标 P-State（8↔16 切换） | v3 supervisor 按流量自动切 |
| `PSTATE_UTIL`／`PSTATE_POLL_MS`／`PSTATE_IBS` | 活动判定阈值／轮询间隔／空闲回切 | 默认值见 `rt-pstate-entrypoint-v3.sh` |
| `PSTATE_METRICS_URL` | 引擎 metrics 地址（活动判定源） | v3 由引擎 argv 端口推导，无需手填 |
| `PSTATE_LIB`／`PSTATE_PID`／`PSTATE_LOG` | `libnvidia-api.so.1` 路径／pid 文件／日志 | 层内默认 |
| `SM75_ENGINE_URL`／`SM75_ENGINE_PORT`／`SM75_EXTERNAL_ENGINE` | 面板对引擎的回源地址与外部引擎模式 | console 服务端同源代理按此转发 |
| `/tmp/pstate-command.json`／`/tmp/pstate-state.json` | P8 按钮命令通道／状态回显（顶栏徽标） | supervisor 写读 |

启动参数块（`--tensor-parallel-size=8`／EP4／DCP4 等）与模型行 env 全表：仓内未随附 RT 专用 paste 块，以 `pkg-v1.21-rt` Release 资产与说明为准。

## 三、注意事项

1. **P8 链缺件根因与修复**：external-engine 模式下 `server.mjs` 启动路径抛「GPUStack 托管模型由平台启停」，`pstate-supervisor.sh` 不被拉起；且 `nvidia-pstated` dlopen `libnvidia-api.so.1`（NvAPI shim）镜像原本不带。v3 修复＝烘入宿主驱动同版 `libnvidia-api.so.1`（构建期按 `DRIVER_VERSION` 断言内嵌版本，不匹配即失败）＋ supervisor 接线＋取消强制禁用。**修复走补件路线，不用禁用按钮顶替。**
2. **与宿主常驻 P-State 服务冲突**：若宿主已有 `pstate-host` 类守护同写 P-state，容器内 supervisor 启用前两方会互相覆盖——二选一（停宿主 unit，或行 env `SM75_PSTATE_DISABLE=1` 回退面）。容器内链的真卡验收见 Release 记录。
3. **D2 修复随层携带**：external speedtest 注入绝对引擎 URL（`original-tests.mjs` 单文件 overlay，与 SM75 线 cb0bd3c 同判据）；SQL 页保持同源相对路径。
4. **多模态**：RT 线为图片输入（无 `video_url`）。重建链携带 vision 999/413 补丁（单请求图片张数上限提至 999、超限回 413）；「上限 8」为重建前 2026-12-25 窗口实测，重建后以该补丁口径为准。模型侧采样/尺寸限制以模型卡为准。
5. **验证脚本零卡可跑**：`verify-v4.sh`／`verify-v5.sh`＋`mockbin/` 为构建后 mock 断言（页面 200/WS 101/同源代理/pynvml/D2 正负控/P8 链状态流转），不占 GPU。

## 四、性能摘要

8×T10 面板九档（llm_speedtest v3.5，1d_sweep 512→131072，output 1024，2026-12-25 窗口＝重建前 panel-v2/v3 链）：**1c 均预填 6916.28 tok/s、输出 97.97 tok/s**（排行榜 share `3b78ee1d`）；**4c 均预填 7603.45／输出 285.26**（share `e68061d2`），65536 及以上档无降速凹陷；无投机解码。**读数为该窗口该配置，换参数不可直接套用；重建镜像（panel-v5）已过 8 卡 smoke（health `engine_runtime=sm75-rt`，2026-12-26 窗口），同尺九档复测读数以 Release 记录为准。**

## 五、回退与开关

- 面板层回退：现行 `…rebuild-vision-v1-panel-v5` → 历史 panel-v3/v2/v1（旧 tag 保留不删）。
- P8 功能回退：行 env `SM75_PSTATE_DISABLE=1`（supervisor 不拉起，负控已验证）。
- 引擎线回退：历史 `vllm-sm75-rt:v0.2.0.0-standard` 系各 tag 与重建 tag 并存，切换＝改模型行镜像字段（只走平台 API，见 Release 说明）。

## 六、上游引用

- Pure-RT 引擎本体：[fishensw/VLLM-SM75](https://github.com/fishensw/VLLM-SM75) v0.2.0.0（commit `a46fdb7`，`rt/` 路径即 Pure-RT，Apache-2.0）；本仓不重新分发引擎源码，构建配方与镜像链说明见对应 Release。
- 面板负载与 SM75 线同源（上游归属见 [NOTICE](../../NOTICE)：DSH、Node.js、llm_speedtest、SQL_LLM_benchmark 等）。
- `nvidia-pstated` v1.0.9（GPL-3.0-only，https://github.com/sasha0552/nvidia-pstated ）：未修改发行二进制，声明见 `docker/gpustack/rt-panel-v3/nvidia-pstated.NOTICE`。

> 本页中文为主；三引擎英文总览见 `README.en.md`，docs 全量英文化列为重构方案后续项。
