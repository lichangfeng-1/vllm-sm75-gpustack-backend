# 优化工作台账（全量）

> 本页从 README「优化工作台账（摘要）」节迁出，条目未删。本仓在 8×T10（SM75）上评估过的优化项按结论分三类（主要读数见 [perf-sm75.md](perf-sm75.md) 各节表格与里程碑）。

## 在役（已采纳）

QSA FlashInfer 快路径、QSA mixed prefill、GDN_TC 张量核、RMSNorm Triton 单核、HC 融合 / BLOCK_M=4、HC-SP 形状门、1M GEMM 打分、GEMM fp16 中间体、FI PCIe-IPC 战术缓存（M=1）、DCP4、W=0（`SM75_FP8_WINDOWS=0`）、配置包 r27win＋5 形状 overrides、E4 batch-sharded sampling、seq 4、C09 DCP FI AG/RS 选择性路由、r31panel-v2 面板端口健壮性、r30warm 起服 warmup、C11 WMMA paged 预填、C4 Direct DCP、NVFP4 KV（r33dcdc3）、DF2 dflash n7（r33df3）、DF2 面板九档（12-22 首版窗口）、NVFP4 KV 预填窗口门（`SM75_NVFP4_MAX_LOCAL=8192`，65536 预填 +17%；生产档）、r33df5 平台升级（DSH 0.3.0-rc.4／SQL benchmark d580／hermes 验证器 pin／DSH 本地插件标准安装）、r33df6 平台修复（SQL 页 `reasoning_effort` 选项对齐 Qwen4 值域、console 同源代理解浏览器 CORS、行参数 `--reasoning-effort-map`）。

## 判负 / 未采纳

W=1（DCP4 下）、r29wlim 长度门（FP8 窗口长度门变体）、C13 W=1 per-span 解耦、C23 HC 融合 M>32、C24 FI_AGRS fallback 占多数、C14 EP 组 MoE 通信探针、C15 logits all-gather 8c、C19 NCCL 大包旋钮四臂、C21 PLX 拓扑/hier2 AG/RS、D2 interleave 64→32、C4-512 mixed budget、PARAM MAX_SEQ 40960、C05 NCCL_ALGO=Tree、C2a batch 8192→9216、C2b threshold 2560、关 HC-SP、去 EP（TP8 关 EP）、LL128、C20 预填通信-计算重叠、C17/C18 16384 档 8c 异常、C06 Direct DCP 原版、SELPG selected-pages、C01 prefix-cache-eviction、C03 mixed budget 2048、C04 fused_fragments（早期评估）、NVFP4 权重线（r34nvfp4）、C26 FP8 MoE humming（单并发 decode +6.3% 但整链未采纳）。

## 候选 / 未验证

C09b decode WMMA、C3/C5 decode WMMA + fused_fragments、NVFP4 权重线剩余项、C22 greedy 首轮翻转。

> 归属：QSA 算法与权重来自模型 checkpoint、运行时实现为 vLLM 0.35 上游原生；本仓定制为 `docker/gpustack/` 构建链、门控包与各薄层适配。门控包逐项登记见 `docker/gpustack/payload/vllm_sm75/README.md`（`manifest.json` 是唯一真源）。
