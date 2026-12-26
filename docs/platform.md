# 平台形态一瞥

> 本页从 README「平台形态一瞥」节迁出。同一枚镜像在 GPUStack 里承担的形态（实机截图，8×T10 ＋ GPUStack v2.3.1 ＋本仓面板工作台）。

**性能监控**——八卡实时状态：空闲 P8（645/405 MHz、~10 W/卡），请求到达自动升 P0

![性能监控](../assets/panel-monitor.png)

**快速会话**——单路交互实测平均生成 **90.9 tok/s**（首响应 0.53 s）

![快速会话](../assets/panel-chat.png)

**DSH 工作台**——模型驱动的 agent 工作台（DSH 0.3.0-rc.4；插件/技能/沙箱，运行在 Qwen4-35B-A3B-FP8 之上）

![DSH 工作台](../assets/panel-dsh.png)

**BenchLocal 能力评测**——9 类共 165 题的能力雷达与逐题得分（可与历史模型并排对比）

![BenchLocal 能力评测](../assets/panel-benchlocal.png)

**硬件拓扑**——八卡 P2P 全通、组内 PIX ＋ 跨组 PHB 的 NUMA 视图

![硬件拓扑](../assets/panel-topology.png)
