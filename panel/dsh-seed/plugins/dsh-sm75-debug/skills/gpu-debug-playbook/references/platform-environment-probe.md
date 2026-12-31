# 平台环境探测方法论（8 卡 GPU 节点「体检」）

> 起源：2026-12-15 上游作者委托的 8×T10 探测实战（指南＋脚本存档与数据卡留在项目工作区，不随本插件分发；方法与判读口径全文收录于此）。
> 何时跑：**新机器上线 / 换驱动或卡 / 开超频 / 架构选型（TP/EP/DCP 形态决策）/ 通信调优前**——先有一次全量体检，后续所有「带宽/延迟」引用都从它取基线，避免每次微基准口径打架。

## 一、五层结构（按成本与信息量排序）

| 层 | 内容 | 工具 | 用途 |
|---|---|---|---|
| L1 宿主 | `lspci` 树/链路协商/ACS/NUMA/topo 矩阵/shm/内存 | bash（指南 §1） | 判定拓扑形态（switch 数/上行共享）、P2P 前提（ACS 关） |
| L2 P2P+IPC | 8×8 `can_device_access_peer`、32MiB 单向带宽矩阵、4KiB 延迟矩阵、跨进程 CUDA IPC 矩阵 | `02_p2p_ipc.py` | 分岛/弱链路判定；FI-IPC 与 Direct-DCP 的可行性前提 |
| L3 AllReduce | TP4/TP8 × NCCL(SYS/PHB/PIX) × FI-IPC 扫描（decode 小包+prefill 大包） | `03_allreduce_bench.py` | 通信器选型（FI vs NCCL 各档）、P2P_LEVEL 禁忌 |
| L4 All-to-All | DCP 组内（B1-B32）+ EP 全卡（decode 到 prefill 尺度） | `04_a2a_bench.py` | DCP 可行性；**EP 原生 A2A 是否秒级灾难（判死线）** |
| L5 算子+热 | 窄形状 GEMM 缩放（TP4/TP8/EP8 的 N/K 差异）+ N 秒满载 burn-in（温度/功耗/throttle） | `05_gemm_and_thermal.py` | 切分效率依据；散热/电墙是否触碰 |

## 二、执行要点（实战坑，全部亲历）

1. **窗口**：L2-L5 需独占 GPU（显存≈0）。生产行先停（replicas 0→等实例清→跑→起回），告知用户外部服务中断窗口。
2. **容器**：任意含 torch+CUDA+FlashInfer 的镜像即可（我们用生产定制镜像，版本与在役一致更佳）：`--gpus all --ipc=host --shm-size=64g --rm -v <产物目录>:/probe`。
3. **指南笔误修正**：`NCCL_SOCKET_IFNAME==lo` → `=lo`（双等号是笔误）；在报告里记录修正。
4. **FlashInfer API 版本差异**（0.7.6.post1 实测）：
   - `PcieIpcAllReduceWorkspace(dist.group.WORLD, max_numel=…, tune_batches=[…])`；`profile`/`ce_slow_hops` 是**构造参数**、无同名属性可读；`launch_config` 是方法非属性；
   - `probe_pcie_ipc_rank_topology()` 需 `rank` 参数（无参调用 TypeError）；
   - `tune(warmup/repeat)` 低于默认（10/50）会打「不持久化缓存」RuntimeWarning——进程内有效，报内注明；
   - workspace `max_numel` 限制大包 case 按设计跳过（非失败），报告中注明。
5. **torchrun**：容器自带 `/usr/local/bin/torchrun` 即可；`CUDA_VISIBLE_DEVICES` 子集＋`--nproc_per_node` 配对。
6. **热测口径**：25s 4096² 属带宽受限负载，功耗读数天然偏低（我们 8 卡仅 ~49W/卡）——结论只写「无 throttle」，不写「功耗墙安全」；要功耗墙数据得用混合负载（推理引擎本身）。
7. **IPC 释放告警**：spawn 子进程退出时的 `Producer process has been terminated before all shared CUDA tensors released` 属常规，矩阵正确性另验。
8. **产物全部落盘**（txt+json+脚本），报告模板化（硬件/W P2P/对照表/A2A/热/风险建议六节）。

## 三、结果判读速查（8×T10 + 4×Switchtec 参考值）

| 指标 | 健康值（本机） | 判读线 |
|---|---|---|
| can_access 矩阵 | 8×8 全 1 | 任何 0 → 分岛，FI-IPC/Direct-DCP 前提破坏 |
| P2P 单向带宽 | 13.0–13.1 GB/s 全对称 | ≈Gen3×16 线速 15.75 的 ~83%；掉档 → 查链路协商/switch 上行 |
| 4KiB 延迟 | 15–20 µs | 跨 switch 与组内几乎无差（单 NUMA） |
| TP8 FI-IPC 4KB | ~43 µs（eager）；**graph 内 ~10.6 µs** | eager 是台架口径，预算用 graph 口径 |
| TP8 NCCL 4KB | 70–80 µs（SYS≈PHB） | PIX 大包灾难（20MB 12.6ms，禁用） |
| 大包 AR busBW | 11.3–11.4 GB/s | 已贴近线速 87%，大包通信无优化余量 |
| DCP4 A2A | 43.5–55.1 µs | ~45µs 级→每步 10 次 0.44-0.55ms 可接受 |
| **EP8 A2A** | **pre_2048 186.9 ms** | **判死线**：原生 NCCL A2A 在此拓扑不可用于 prefill |
| 窄 GEMM TP8（K=64/N=128） | M≤32 与 TP4 同耗 | TP8 切窄无算子衰减（decode M 小） |
| 满载 25s | 45.5°C/394W/零 throttle | 记录口径（带宽受限负载） |

## 四、数据落地

- 原始产物：`工具/sm75-8gpu-probe/`（tar 存档＋指南）；生产使用拷到宿主 `/tmp/sm75-8gpu-probe/`。
- 事实卡：`sm75probe-8gpu-arch-survey-<日期>`（含「为后续优化提供的判据」节）。
- 对外交付：按六节模板脱敏（主机名代号化、去 IP/凭据/内部代号），附 sha 清单。

## 多机盘点（2026-12-16）

用户说「已经部署了」时，**已知 IP 清单上查无 ≠ 不成立**——先在网机器全清单核（本例主力 GPU 服务器查无，实际部署在 1Panel 管理机与 NAS 之外的第三台）。动作次序：问「在哪台」或列出全部已知设备逐个查；查无时先修正记录（机器/部署是长期资产，空白记录本身就是缺陷）。反面教训：据此写下「从未部署」结论，被用户截图推翻。

## 开发机内存红线（2026-12-16）

`du -sh`／全树内容扫描／大文件一次性 read() 在按需水合盘（同步盘/云盘挂载）上会触发真实大量读取——实测一次遍历读 29.4GB、python 进程峰值 32.9GB，两度拖死 64GB 开发机。纪律：
- 索引/清单类统计改**纯流式 stat**（os.scandir 累计、不读内容），超大目录直接给「—」，加件数上限保险丝；
- 多会话并行时尤其危险（两个遍历叠加直接卡死）；
- 判「哪个进程干的」看任务输入输出字节（读写量）而非印象。
