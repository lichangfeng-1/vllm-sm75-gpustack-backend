# 面板测速保活／视频多模态门／功耗合并漏件（第五轮增补，2026-12-25）

> 来源：8×T10 SM75 实战 12-19～12-25（RT-G3 九档、VD-183 NVDEC A/B 测量、MM 多模态验收）。每条带"现象/机制/漏检原因/预防门"；证据文件（读数/raw）留在项目工作区，不随本文件分发。

## 一、面板托管测速：跨回合标签页回收 → WS 断（TAB_NOT_OWNED）

- **现象**：九档批量测速中途停在部分档位（实证两轮均停 6/9），页面报 WebSocket 断开，而服务端引擎仍正常。
- **机制**：自动化连接器持有的浏览器标签页在回合结束时被回收，页面 WS 随之断开——面板测速任务挂在**页面会话**上，不挂在服务端。有效轮是用户手动轮；服务端日志冻结行已留 raw。
- **与旧坑区分**：`gpustack-ops.md` §九的"sidecar token 失效（端点 401）→ 刷新工作台页恢复"是**服务端换行层**；本坑是**浏览器标签页所有权层**。同族不同层，修法不同。
- **预防门**：
  1. 九档连续一轮跑完，中途不切回合、不触发标签页回收；确需跨回合时先做页面保活。
  2. 断连后第一动作＝抓服务端日志冻结行 raw 判"引擎死活"，禁止拿页面断开直接判引擎挂死。
  3. 补跑轮补齐备注/上传；轮次完整性按**档位 CSV 条数**判定，不按页面显示状态。

## 二、视频/图片多模态：参数分层与尺寸门

- **分层链**：请求素材 →（A）解码抽帧段（`--media-io-kwargs`：backend/fps/max_frames）→（B）预处理段（模型 processor，Qwen3VLVideoProcessor 默认 fps=2 二次抽帧）→（C）尺寸门（`VLLM_MAX_MEDIA_REQUEST_DECODE_BYTES`，默认 715827880≈682.7MiB）→ 最终进模型 token。
- **铁律 3 变体**：**配置回显 ≠ 解码生效 ≠ 模型吃到**。实证：fps=30/max_frames=768 在 A 段生效（768 帧解码字节 2,123,366,400），但 video tokens=3080 只能被 20 帧（10 时间对×308）整除解释 ⇒ B 段仍按 processor 默认 fps=2。
- **判读法**：token 级指纹整除检查（tokens ÷ 每帧组 tokens）区分"假设帧数 vs 实吃帧数"；单次抽样不算，须配 usage 回读。
- **400 ≠ 解码错误**：≥245 帧@720p 素材在 C 段被校验层直接拒绝；错误体带门名与字节数，raw 留证即可分"尺寸门"与"解码失败"两类。
- **request 级覆盖**：不带 `--trust-request-mm-kwargs`（默认关）时，请求级 `mm_processor_kwargs` **直接 400**——比"静默 strip"更严格，反而是好事（快速失败可见）。
- **修哪段**：要真正提高进模型帧数＝动 B 段（`--mm-processor-kwargs` 或 preprocessor_config）＋同步抬 C 段门；只动 A 段会"配置全绿、B/C 档实测不可达"。

## 三、功耗/合并镜像：功能消失先查配套件，禁用不是修法

- **现象**：RT 合并镜像后 P8 功耗按钮功能异常；起服日志 nvapi=0、无 `[pstate] started`；容器探针证实 env 带 `SM75_PSTATE_DISABLE=1`。
- **机制**：镜像合并漏了 P8 链配套件——console 的 `standalone.mjs` 需要 `/usr/local/nvidia/lib64/libnvidia-api.so.1` 与 `pstate-supervisor.sh`；用环境变量把 NvAPI 报错压掉＝遮蔽症状、功能本体丢失。用户批注定性：「合并漏件，应补回配套件而非禁用」。
- **预防门**：
  1. 镜像变更跑 **sha 链门**（§铁律 2 与门 2）核对配套件齐套；缺件报红走补件，不许用 disable 类开关降级。
  2. 任何 `*_DISABLE`/force 类非默认 env：加之前先答"开了会丢什么功能、回退面是什么"。
  3. 功能存在性判定＝实测读数（pstate 档位、按钮可用），不是"日志没报错"。

> **2026-12-26 更正**：本节「补件」的具体形态已随独立面板架构更新——**不再把 `libnvidia-api.so.1` 烘进镜像**（合并层构建断言 `find / -xdev -name 'libnvidia-api*'` 为空）；改为**宿主数据卷只读注入**（宿主数据卷 `<宿主数据卷>/nvapi/libnvidia-api.so.1` → 容器内 `/var/lib/gpustack/nvapi`）＋行 env `LD_LIBRARY_PATH` 前缀 `/var/lib/gpustack/nvapi`。原因：GPUStack EE 强制重写容器 `NVIDIA_VISIBLE_DEVICES` → CDI 多 kind（nvapi）注入无效。且独立面板容器架构（`sm75-panel:v2/v3`，1615）下 console 已与引擎分容器（无 GPU）；P8 命令经探针队列到行容器，行容器内 `pstate-supervisor.sh`/`nvidia-pstated` 仍需 dlopen libnvidia-api → 走上述注入。原判据「功能消失先查配套件、禁用不是修法」仍成立。

## 四、与既有门的挂钩

- 铁律 3（存在≠接线三层验证）：第二节是其"参数分层"变体——回显→真解码→真消费。
- 铁律 4（缺席不能当证据）：第一节的服务端冻结行、第三节的 nvapi=0 都必须配正向指纹。
- `shape-and-phase-gating.md`：解码段 vs 进模型段是"同参数名、不同层生效"的分层问题同款。
- `false-signals-catalog.md`：三条都是"看起来绿（配置回显/日志无错/页面在跑）其实没干活"实录。
