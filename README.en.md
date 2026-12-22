# vLLM-SM75 × GPUStack Custom Backend

Bring the SM75 build of vLLM (optimized for NVIDIA Turing cards) into GPUStack as a custom backend, so Turing-class cards such as the Tesla T4 / T10 can run large models inside GPUStack. This repository is a **source-only delivery repo**: inference capability comes from upstream vLLM and the VLLM-SM75 project; this repo only provides adaptation, packaging and build recipes, and does not redistribute model weights.

## Why GPUStack? Why vLLM?

**Why put a single 8-GPU node behind GPUStack?** Starting an engine directly is faster to get going — a day's work at most. But turning it into a service that is manageable, reproducible and rollback-able is what actually gets used long term. GPUStack's custom backend can take over any custom vLLM image; the full chain of create / start / stop / route is API-driven, so AI agents can collaborate end to end — every step is recorded, re-readable and assertable, keeping the probability of costly mis-operations very low; side-by-side configs and config history make A/B debugging painless; the unified routing gateway always exposes a single model name, so callers never notice which engine is behind it or how it was tuned. During this project's tuning period, dozens of experiments and over a dozen experimental rows were started, stopped and switched — none of it was done by hand-clicking.

**Why vLLM?** Squeezing a 35B MoE into 8×16 GB cards takes tensor/expert parallelism plus custom kernels — the vLLM ecosystem (including the Turing-facing SM75 adaptation chain) is the inference stack that can carry this matrix of parallelism and custom kernels today, and every optimization in this repo lives on that chain.

## What you get

- **One reproducible build route**: `docker/gpustack/` — official vllm-openai v0.35.0 base + SM75 adaptation + layered optimizations + panel layer in one image, producing the same terminal image the measured performance was taken on (official base + at most 2 COPY layers; every optimization is env-gated and individually revertible).
- **GPUStack custom backend**: run `vllm serve` inside a GPUStack model row, with 8×T10, NVFP4 KV cache, DFlash2 speculative decoding (DF2), prefix caching, expert parallel, etc.; validated against Qwen4-35B-A3B-FP8.
- **All-in-one panel form**: the same image carries the control panel, DSH workbench and BenchLocal verifiers (`panel-sidecar.py` starts them by env).
- **Gated optimization package `vllm_sm75`** (in-image `payload/`): adds files only, never overwrites upstream; `VLLM_SM75_OPT=auto` enables validated items only, `0` disables all and equals the upstream baseline.

## Measured performance (8× Tesla T10)

Hardware window: 8×Tesla T10 16 GB (SM75) · PCIe Gen3 x16 · no NVLink · 7000 MHz memory (OC) · 150 W power cap. **Each reading below is bound to the configuration window of its own subsection; do not transfer across hardware or parameters.**

### Current production final state (from 2026-12-22): FP8 weights × NVFP4 KV × DFlash2 n7 speculation

Window: model row `Qwen4-35B-A3B-FP8-opt-r33df3-df2` · image `vllm-sm75-gpustack:v0.1.7-cn-r33df3` · TP8 + EP8 + DCP4 · KV `nvfp4` · speculation DFlash2 (`dflash`, n7, draft model `Qwen4-35B-A3B-Dflash2`) · max-model-len 1,048,576 · max-num-seqs 4 · 7000 MHz memory.

- **Startup gates (2026-12-22)**: KV pool **3,613,279 tokens (3.45×)**; DFlash2 draft model and Eagle3 auxiliary layers (20/24/28/32/36) loaded; direct DCP merge active (max=32 rows); NVFP4 KV across 10 layers; startup warmup ok=6 fail=0; `Mean acceptance length 2.67`.
- **Speculation smoke gain (1-way 8192 tier, single smoke run — reference only)**: decode segment **~115.6 tok/s** (DF2 on) vs **~87.6 tok/s** (same-ruler non-speculative row), **+32%**; token acceptance rate **24.3%** (drafts 126 / draft_tokens 882 / accepted 214).
- **Numerical consistency**: short greedy answers (temperature=0 / top_p=1 / seed) are byte-identical with speculation on/off; long outputs at temperature=0 are non-deterministic both on and off (inherent engine non-determinism, not speculation-specific).
- **Panel nine-tier (1c/4c full table, 2026-12-22 panel window, row 170)**: 1c prefill 2759.33 (512) → 7629.59 (8192) → 5994.62 (131072) tok/s, output 98.57–128.36 tok/s; 4c prefill 4956.39 (512) → 7686.61 (8192) → 6121.84 (131072) tok/s, output 127.55–250.42 tok/s; all 9/9 tiers succeeded (full tables in the next section). ⚠ Panel ITL is per streaming chunk (each chunk carries multiple speculated tokens; not directly comparable with non-speculative rows); per-token equivalent ITL 1c 7.80–10.15 ms / 4c 15.99–31.39 ms. Leaderboard share_id: 1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac`, 4c `eceddd97-4602-4d78-9c87-3c89f00852a5` (link `https://gengchaogit.github.io/llm_speedtest/LLM_Speed_Test_v3_Leaderboard.html?id=<share_id>`).

### DF2 speculative panel nine-tier table (2026-12-22 window, row 170)

Window: `Qwen4-35B-A3B-FP8-opt-r33df3-df2` · TP8 + EP8 + DCP4 · KV `nvfp4` (pool 3,613,279 tokens, 3.45×) · **DF2 speculation on (dflash n7)** · max-num-seqs 4 · 7000 MHz memory. Panel speedtest (llm_speedtest v3.5, 1d_sweep nine tiers 512→131072, step 128×2, output 1024, temp 1, top_p 0.95, timeout 600000 ms; 1c concurrency=1, 4c concurrency=4).

**1-way nine tiers (DF2 speculation on)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 2759.33 | 5064.24 | 6767.55 | 7415.97 | **7629.59** | 7315.09 | 6739.97 | 5842.89 | 5994.62 |
| Output tok/s | 113.69 | 116.77 | 128.36 | 117.70 | 114.53 | 112.15 | 98.57 | 103.07 | 99.41 |
| TTFT ms | 188.07 | 205.14 | 305.72 | 555.48 | 1076.74 | 2242.82 | 4864.86 | 11219.50 | 21868.12 |
| ITL mean (chunk) ms | 18.92 | 19.06 | 19.41 | 19.55 | 20.00 | 20.99 | 22.68 | 23.49 | 25.18 |
| Per-token equivalent ITL ms | 8.8 | 8.57 | 7.8 | 8.5 | 8.74 | 8.93 | 10.15 | 9.71 | 10.07 |

**4-way nine tiers (DF2 speculation on)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 4956.39 | 6545.48 | 7583.64 | 7664.69 | **7686.61** | 7438.46 | 6973.04 | 6040.83 | 6121.84 |
| Output tok/s | 250.42 | 240.12 | 225.51 | 205.72 | 204.51 | 168.26 | 155.01 | 141.01 | 127.55 |
| TTFT ms | 359.38 | 524.30 | 892.92 | 1750.52 | 3480.66 | 7343.33 | 16943.65 | 40907.73 | 83375.31 |
| ITL mean (chunk) ms | 36.29 | 36.40 | 37.40 | 38.40 | 39.76 | 42.24 | 46.10 | 49.92 | 55.37 |
| Per-token equivalent ITL ms | 15.99 | 16.68 | 17.76 | 19.46 | 19.58 | 23.8 | 25.84 | 28.39 | 31.39 |

- 1c all tiers outTok 1024; 4c tiers 1024/4096/32768 hit EOS early (outTok 1015/954/1021), the rest 1024. All 9/9 tiers succeeded. Mean prefill 1c 6169.92 / 4c 6779.00; mean output 1c 111.58 / 4c 190.90.
- ⚠ **DF2 panel ITL definition**: the panel's "mean ITL" is per streaming chunk (each chunk carries multiple speculated tokens), so it is **not directly comparable** with non-speculative rows (per token); per-token equivalent ITL = output time/(outTok−1), consistent with output speed.
- Leaderboard share_id: 1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac` (https://gengchaogit.github.io/llm_speedtest/LLM_Speed_Test_v3_Leaderboard.html?id=aea434aa-0e2b-42b9-bc44-36f9e70b08ac); 4c `eceddd97-4602-4d78-9c87-3c89f00852a5` (https://gengchaogit.github.io/llm_speedtest/LLM_Speed_Test_v3_Leaderboard.html?id=eceddd97-4602-4d78-9c87-3c89f00852a5).

### Non-speculative panel nine-tier table (2026-12-19 window, configuration C)

Window: `Qwen4-35B-A3B-FP8` · TP8 + EP8 + **DCP4** · KV `fp8_e4m3` · **no speculation** · max-num-seqs 4 · `SM75_FP8_WINDOWS=0` · 5-shape GEMV M=1 overrides · max-model-len 1,048,576 · 7000 MHz memory. Panel speedtest (llm_speedtest, OpenAI-compatible API, general-mixed question set, 1024 output tokens per request).

**1-way nine-tier prefill tok/s** (ITL 10.85–11.56 ms, output 86.61–92.23 tok/s)

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 2975.6 | 5144.6 | 6749.9 | 7429.5 | 7603.9 | 7210.2 | 6510.2 | 6032.9 | **5454.7** |

**4-way nine-tier prefill tok/s**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 4884.6 | 6282.2 | 6704.5 | 6275.8 | 6448.4 | 6313.6 | 6111.0 | 5902.4 | **5424.1** |

- Tier 131072: 1-way prefill **5454.7** (TTFT 24.03 s vs 12-15 four-in-one 31.08 s, **−22.7%**; prefill **+29.3%**); 4-way prefill **5424.1** (TTFT 93.98 s vs 114.23 s, **−17.7%**; prefill **+22.4%**; 4-way aggregate Σ output 149.07 vs 124.50, **+19.7%**).
- Baseline is the same-ruler 12-15 four-in-one window; tier 65536 1c 6032.9 (+7.3%), tier 32768 6510.2 (−4.0%, known trade-off: W=0 for 131072 +29%).

### Milestones (in-chain comparisons, not simultaneous)

- **2026-12-05 first deployment**: Qwen4's first runnable state, 1-way average output **85.5 tok/s** (existing chain reused; HC fusion not effective).
- **2026-12-07 4-way long-context field record**: tier 131072 ITL **123.9 ms**, aggregate output only **17.0 tok/s**.
- **2026-12-15 four-in-one** (TP8 + DCP2, KV fp8_e4m3, seqs 8, KV pool 1,326,291): 4-way 131072 TTFT **114.0 s** (base chain 176.5 s, **−35%**), aggregate output **124 tok/s** (base chain 92 tok/s, **+35%**), ITL **21.0 ms (−83%)**; 1-way 86–92 tok/s, prefill peak ≈7.9k tok/s; single 1M request prefill **848 s**.
- **2026-12-19 configuration C** (DCP4 + EP8, W=0, seqs 4): see the nine-tier tables above.
- **2026-12-22 final state**: FP8 weights × NVFP4 KV × DFlash2 n7 speculation, KV pool 3.61M tokens (3.45×), 1c 8192 smoke +32%.

![First deployment: Qwen4's first runnable state, HC fusion not yet effective (1-way nine tiers)](assets/perf-baseline-1c-20261205.png)
![Problem found: 4-way long-context field record](assets/perf-baseline-4c-20261207.jpg)
![4-way nine-tier results (panel speedtest, 12-15 four-in-one window)](assets/perf-table-4c.png)
![4-way TTFT comparison](assets/perf-4c-ttft.png)
![4-way output throughput comparison](assets/perf-4c-decode.png)
![1-way nine-tier results (panel speedtest, 12-15 four-in-one window)](assets/perf-table-1c.png)
![1-way prefill comparison](assets/perf-1c-prefill.png)
![1-way output comparison](assets/perf-1c-decode.png)

> Note: the charts above are historical milestone readings from the 12-15 four-in-one window (TP8 + DCP2); 12-19 and 12-22 readings are the tables above and are not mixed into the old charts. The four-in-one charts are in-chain milestone comparisons (12-14 first build / 12-15 pre-four-in-one / 12-15 four-in-one); the first build used 512 output tokens, the others 1024 (rates remain comparable).

### Final configuration (three production tiers)

| Dimension | Final production (DF2 speculation) | Non-speculative | Rollback |
|---|---|---|---|
| Model row name | `Qwen4-35B-A3B-FP8-opt-r33df3-df2` | `Qwen4-35B-A3B-FP8-opt-r33dcdc3` | `Qwen4-35B-A3B-FP8-opt-r33dcdc2` |
| Backend version | `sm75-qwen4-v017cn-r33df3-custom` | `sm75-qwen4-v017cn-r33dcdc3-custom` | `sm75-qwen4-v017cn-r33dcdc2-custom` |
| Image | `vllm-sm75-gpustack:v0.1.7-cn-r33df3` | `vllm-sm75-gpustack:v0.1.7-cn-r33dcdc3` | `vllm-sm75-gpustack:v0.1.7-cn-r33dcdc2` |
| Engine | vLLM 0.35 (SM75 custom chain) | same | same |
| Parallelism | TP8 + EP8 + DCP4 (a2a, interleave 64) | same | same |
| Precision | FP8 weights · FP16 activations · **KV nvfp4** | same | FP8 weights · **KV fp8_e4m3** |
| Speculation | **DFlash2 dflash n7** (`--speculative-config`) | none (`VLLM_SPEC_DECODE=0`) | none |
| Context & batching | max-model-len 1,048,576 · block 64 · batched 8192 · seqs 4 · long-prefill threshold 2048 (adaptive) | same | same |
| Memory | gpu-memory-utilization 0.96 · **KV pool 3,613,279 tokens (3.45×)** | KV pool 4,562,540 tokens (4.35×) | KV pool 2,546,055 tokens (2.43×) |
| Known cost | none (DF2 panel nine-tier 1c/4c measured, see above; 2026-12-22 panel window) | 12-22 four-tier direct-test window: 131072 prefill −7%; `en_fact` segment ΔPPL +5.57%; greedy 2/3 differs from FP8×FP8 (signed off) | none (FP8×FP8 baseline) |

> KV pool readings in the table are from the 2026-12-22 startup-gate window; non-speculative cost readings are from the 2026-12-22 four-tier direct-test window (v3 ruler, 1c/4c × 8192/131072, out 1024).

**Final-state switch list (all validated, env-gated and individually revertible)**: DCP4 + EP8 (`--decode-context-parallel-size=4 --enable-expert-parallel`) / NVFP4 KV (`--kv-cache-dtype=nvfp4`) / DFlash2 n7 (`--speculative-config` + `VLLM_SM75_QWEN4_DFLASH=1` + `VLLM_SPEC_DECODE=1`) / Direct DCP (`VLLM_SM75_DIRECT_DCP=1`) / FI AG/RS selective routing (`VLLM_SM75_DCP_FI_AGRS=1`) / WMMA paged prefill (`VLLM_SM75_QSA_ATTN_CUDA=1`) / startup warmup (`VLLM_SM75_WARMUP_EXT` default on) / HC fusion BM=4 (`VLLM_SM75_HC_FUSION=1`, `VLLM_SM75_HC_FUSION_BM=4`) / HC-SP shape gate / QSA mixed prefill / 1M GEMM scoring and fp16 intermediates / 5-shape GEMV M=1 overrides (`VLLM_SM75_CONFIG`) / `SM75_FP8_WINDOWS=0` / seq 4 / batch-sharded sampling.

## Optimization work ledger

This ledger lists all optimization work item by item: **in production (adopted)**, **negative (evaluated, not adopted)**, **candidate (unverified / open)**. Candidate IDs (such as C09, C11, C4) are local experiment index IDs for cross-reference only; where an ID appears in more than one batch, the suffix/name disambiguates (e.g. C4 Direct DCP vs C4-512). Experiment/image codenames (such as r27win, r29wlim, r30warm, r31panel-v2, r33…, E3, E4) appear in image tags and config pack names and are version/config indices only. Every reading carries its configuration window; **a group gain is never attributed to a single mechanism** — single-item gains require a single-variable same-window A/B; without one, only the group/combination scope is stated.

### In production (adopted)

| Item | Type | Mechanism | Before → after (configuration window) | Criterion | Status |
|---|---|---|---|---|---|
| QSA FlashInfer fast path | upstream adaptation | QSA prefill via FlashInfer (not FA2 dense window) | 131072 TTFT 51.6→31.5 s, prefill 2541→4156 (+63.5%) | no regression + precision | in production |
| QSA mixed prefill | upstream adaptation | mixed-batch prefill | 4c 131072: TTFT 176.46→114.53 s (−35.1%), prefill 2862→4421 (+54.5%), Σ 92.10→120.91 (+31.3%) | same-window A/B | in production |
| GDN_TC tensor core | upstream adaptation | GDN on Tensor Cores | tiers 2048–131072 +2~5% | no regression | in production |
| RMSNorm Triton single kernel | upstream adaptation | rmsnorm regression fix | decode all tiers +3.1% (`_rms_norm_fwd` 43.2→9.91 ms) | no regression | in production |
| HC fusion / BLOCK_M=4 | repo-custom | Hyper-Connection fused kernel (M≤32) | 4c output +2.7~5.3%, ITL −3.9~−5.2% | same-window A/B | in production |
| HC-SP shape gate | repo-custom | prefill tensor-parallel shape gate (kept) | disabling HC-SP −10.2% → kept | same-window A/B | in production |
| 1M GEMM scoring | repo-custom | long-context scoring via GEMM + fp16 logits | 12-15 window: 1M single request prefill 848 s (>20 min extrapolated without it); scoring-only +25% / whole function +13% | precision + no regression | in production |
| GEMM fp16 intermediates | repo-custom | fp16 prefill GEMM intermediates | same window as 1M GEMM; row-level top-k overlap mean 99.94% | precision | in production |
| FI PCIe-IPC tactical cache (M=1) | repo-custom | pre-seeded FlashInfer autotune cache for M=1 | 1c output all tiers +0.71~0.85%, ITL −0.64~−0.82% (≈0.08–0.09 ms/step) | same-window A/B | in production |
| DCP4 (E3) | config + adaptation | decode context parallel 2→4 (EP kept) | 4c 131072 TTFT −16~−18%, 1c prefill +28.8%, KV pool +97.8%; tax: 4c steady ITL +0.55~0.65% | same-window A/B | in production |
| W=0 (`SM75_FP8_WINDOWS=0`) | config | windowed prefill off under DCP4 | under DCP4 W=1 makes 131072 prefill −16.3% → off; whole configuration C 131072 1c 5454.7 (vs 12-15 four-in-one +29.3%) | same-window A/B | in production |
| Config pack r27win + 5-shape overrides | repo-custom | config pack + bit-exact GEMV M=1 5-shape overrides | configuration C in production: 131072 1c 5454.7 / 4c 5424.1 | gates + bit-exact | in production |
| E4 batch-sharded sampling | repo-custom | batch-sharded sampling (auto via profile) | 4c steady ITL −1.2% (distribution separation), end-to-end Σ +0.65% (below 1% line, marginal); gate 8/8 `Batch-sharded sampling enabled.` | same-window A/B | in production |
| seq 4 | config | `--max-num-seqs=4` (real traffic concurrency ≤4) | Harness traffic analysis (12-20): equivalent to seq8 at ≤4 concurrent; on >4 bursts single-request ITL 15.1 vs 18.2 ms, aggregate −20%, KV pool fits | traffic analysis | in production |
| C09 DCP FI AG/RS selective routing | repo-custom | DCP-group q-gather/LSE/out AG/RS via FlashInfer PcieIpc (small packets), NCCL fallback | FI 16–18 µs vs NCCL 77 µs; 8c nine-tier in-production retest p50 −1.36~−4.54%, output +0.68~+4.10%, 131072 p50 −2.34% | same-window A/B + precision | in production |
| r31panel-v2 panel port robustness | repo-custom | sidecar delayed retry + ports from env + stale endpoint cleanup | fixes `EADDRINUSE` incident; panel/engine ports all from env | gates | in production |
| r30warm startup warmup | repo-custom | startup warmup of 8 first-request JIT kernels (incl. FA2 DCP prefill and thinking path) | 1c512 cold first-request ~586–603 ms → **192.41 ms** (v4, criterion ≤230 ms); residual JIT 0 after 1c512 and 4c131072; 4c131072 prefill 5453.57 / TTFT 94.20 s (same band) | same-window A/B | in production |
| C11 WMMA paged prefill | repo-custom (adapts upstream P1.1 kernel) | QSA WMMA paged prefill (prefill only) | panel 1c/4c 131072 prefill +19~21%; greedy 2/3 (p_c divergence, knowingly accepted) | same-window A/B + precision sign-off | in production |
| C4 Direct DCP | repo-custom (adapts upstream P1.2 idea) | decode DCP partial merge as single-step fp32 direct reduce | panel 1c/4c nine tiers (out512) ITL −0.19~−2.63%, output +0.26~+3.07% | same-window A/B | in production |
| NVFP4 KV (r33dcdc3) | config + adaptation | FP8 weights × NVFP4 KV (288 B/token vs 512 B) | KV pool 4,562,540 (4.35×, 1.79×); cost: 131072 prefill −7%, `en_fact` ΔPPL +5.57%, greedy 2/3 (signed off) | precision gate + sign-off | in production (non-speculative) |
| DF2 dflash n7 (r33df3) | repo-custom + config | DFlash2 draft model 7-token speculation (`--speculative-config`) | 1c 8192 smoke ~115.6 vs ~87.6 tok/s (+32%), acceptance 24.3%, Mean acceptance length 2.67, KV pool 3,613,279 (3.45×); panel nine-tier 1c/4c measured (2026-12-22 panel window): 1c 8192 prefill 7629.59 / output 114.53, 131072 5994.62 / 99.41; 4c 8192 7686.61 / 204.51, 131072 6121.84 / 127.55 (panel ITL per chunk) | gates + matrix | in production (final) |
| DF2 panel nine-tier (row 170) | final-production row measurement | final production row 1c/4c panel nine-tier (DF2 speculation on) | 1c prefill 2759.33→7629.59 (8192)→5994.62 (131072), output 98.57–128.36; 4c prefill 4956.39→7686.61→6121.84, output 127.55–250.42; panel ITL per chunk (per-token equivalent 1c 7.80–10.15 ms / 4c 15.99–31.39 ms) | panel speedtest | measured (2026-12-22 panel window) |

### Negative / not adopted (no gain or regression in measurements)

| Item | Mechanism | Measured (configuration window) | Criterion | Status |
|---|---|---|---|---|
| W=1 (under DCP4) | `SM75_FP8_WINDOWS=1` | 131072 prefill −16.3% (4522.6 vs 5400.3) | same-window A/B | negative |
| r29wlim length gate (FP8 window length-gate variant) | `SM75_FP8_WINDOWS_MAX_LOCAL` | 1c pass (5468.8); 4c 131072 5181.7/5176.7 (criterion 5325, −4.6%); greedy p_a flipped | same-window A/B | negative |
| C13 W=1 per-span decoupling | decouple prefill per-span loop | 1c131072 4550 / 4c131072 4665.59 (criterion ≥5325) | same-window A/B | negative |
| C23 HC fusion M>32 | `VLLM_SM75_HC_FUSION_MAX_M=1024` | effect PASS; 4c 131072 4813.26 vs 5453.57 (−11.74%), TTFT 106.8 vs 94.2 s | same-window A/B | negative |
| C24 FI_AGRS fallback majority | selective routing threshold | fallback 63% | by design | closed, unchanged |
| C14 EP-group MoE comm probe | — | MoE runs collective-free (`MoEPrepareAndFinalizeNoDPEPModular`); MoE reduce on tp group already FI PCIe-IPC (0.86 ms/step) | probe | not pursued |
| C15 logits all-gather 8c | FI AG vs NCCL | M=1 FI −52% (≈0.4% ITL only); M=4/8 reverses +34%/+27% | same-window A/B | not pursued |
| C19 NCCL large-packet knobs (4 arms) | BUFFSIZE/MEMCPY/CTAs/P2P_LEVEL | B1 +0.1%; B2 64KB −51.6%; A1 P2P_LEVEL unset 4.13MB −69.3% → SYS required | microbenchmark | all not pursued |
| C21 PLX topology / hier2 AG/RS | two-level AG/RS | semantic check 12/12 PASS; 4.13MB AG pipe −23.4% / RS −29.1% | microbenchmark | negative |
| D2 interleave 64→32 | `--cp-kv-cache-interleave-size` | 8 tiers neutral; tier 16384 output −15.1% (retest −24%), p99 ×1.3 | same-window A/B | negative |
| C4-512 mixed budget | `VLLM_SM75_NEXT_MIXED_TOKEN_BUDGET=512` | p90 15→163–180 ms, prefill −16.7~−50.1%, Σ −10~−58.6% | same-window A/B | negative |
| PARAM MAX_SEQ 40960 | relax FI sequence gate | tier 32768 prefill −1.29%, TTFT +1.74% | same-window A/B | negative |
| C05 NCCL_ALGO=Tree | — | NCCL 2.31.2 int8 AllGather has no Tree algorithm → startup failure | startup gate | negative |
| C2a batch 8192→9216 | `--max-num-batched-tokens` | long-tier tail improved but `/metrics` ITL>0.5s rose, 131072 p90 23.22→693.02 ms | same-window A/B | reverted |
| C2b threshold 2560 | `--long-prefill-token-threshold` | 32768/65536/131072 p99 +56.3%/+29.5%/+38.3%; aggregate output −9.6%/−11.1% | same-window A/B | negative |
| Disable HC-SP | — | −10.2% | same-window A/B | negative (HC-SP kept) |
| Drop EP (TP8 without EP) | — | 8c 131072 prefill −2.11%, 65536 −2.45%, 32768 −2.66%, 8192 output −16.3% | same-window A/B | negative (EP kept) |
| LL128 | `NCCL_PROTO=LL128` | 512 +0.34 ms, 131072 +0.29 ms slower | same-window A/B | negative |
| C20 prefill comm-compute overlap | SBO-style overlap | GEMM slowdown 1.358/1.549× | probe | closed, infeasible |
| C17/C18 tier 16384 8c anomaly | scheduling regime | stable scheduling regime (not a bug); 4+4 simultaneous admission is a race | read-only retest | not pursued |
| C06 Direct DCP original | upstream fp32 merge original | early world2/T=1 negative; later adapted as C4 in production | — | original not adopted |
| SELPG selected-pages | prefill fast path | hard gate `dcp_world_size==1`, unreachable under DCP4 | source | not pursued |
| C01 prefix-cache-eviction | — | gain unproven | — | not adopted |
| C03 mixed budget 2048 | — | −2.76% | same-window A/B | negative |
| C04 fused_fragments (early eval) | — | not pursued | — | not pursued |
| NVFP4 weights line (r34nvfp4) | NVFP4 weights × NVFP4 KV | 8c 131072 prefill +17.3%, output +16.3% (vs same-config FP8 baseline); math NaN (MarlinExperts fp16 overflow, weight side) → after humming backend fix, math ΔPPL +15.15% (signed off); 1c single-request decode fixed +0.56 ms/step; final state moved to FP8 weights × NVFP4 KV | precision gate | not adopted as final |
| C26 Humming FP8 dense | upstream FP8 W8A16 dense | image has no FP8 dense layers → zero hits (only MoE hit) | zero-GPU inventory | not applicable |

### Candidates / unverified

| Item | Mechanism | Status |
|---|---|---|
| C09b decode WMMA | WMMA in decode CUDA Graph | same `.so` as C11; C3/C5 combination GPU test perf-neutral (UNKNOWN), phase two |
| C3/C5 decode WMMA + fused_fragments | upstream P1.1 extension / P0.5b | gates PASS, perf neutral (ITL p50 Δ ≤0.53%), greedy 2/3 → UNKNOWN, not switched |
| NVFP4 weights line remaining | upstream P0.3 (routed output scale), w13 Stream-K, drop EP, etc. | not in image; drop-EP control FAIL (131072 prefill −2.11%); evaluate later if needed |
| C22 greedy first-round flip | p_a flips on first round after 4c 131072 | reproduces on baseline and experimental rows alike (pre-existing), mechanism unknown, open |

### Attribution layering (upstream generic vs repo-custom)

- **Model & algorithm**: Qwen4-35B-A3B weights, QSA (sparse attention) algorithm and indexer parameters come from the model checkpoint; the DFlash2 draft model comes from the upstream release. QSA is attributed in three layers: (1) algorithm and weights — from the model; (2) runtime implementation — upstream vLLM 0.35 native; (3) repo adaptation layer — QSA FlashInfer fast path / mixed prefill / WMMA paged prefill thin layers.
- **Upstream generic**: vLLM 0.35 engine (QSA runtime, scheduler, `--engram-config`/`--linear-backend`/`--moe-backend` etc.), VLLM-SM75 SM75 adaptation patches (QSA FlashInfer fast path, GDN_TC, WMMA paged prefill P1.1, Direct DCP P1.2 idea, etc.), FlashInfer PcieIpc communication primitives.
- **Repo-custom**: `docker/gpustack/` build chain and gated package `vllm_sm75`, `VLLM_SM75_*`/`SM75_*` env switches (not present in upstream vLLM), config pack and 5-shape overrides, thin layers C09/C4/C11/r30warm/E4, panel layer (console / DSH / BenchLocal / LMCache management).

## A glimpse of the platform forms

One image, several roles inside GPUStack (live screenshots: 8×T10 + GPUStack v2.3.1 + this repo's panel workbench):

**Performance monitor** — real-time 8-GPU status: P8 at idle (645/405 MHz, ~10 W per card), back to P0 on request

![Performance monitor](assets/panel-monitor.png)

**Quick chat** — single-stream interaction measured at **90.9 tok/s** average generation (0.53 s to first response)

![Quick chat](assets/panel-chat.png)

**DSH workbench** — a model-driven agent workbench (plugins / skills / sandbox, running on Qwen4-35B-A3B-FP8)

![DSH workbench](assets/panel-dsh.png)

**BenchLocal capability evaluation** — a 165-question, 9-category capability radar and per-question scores (comparable side-by-side with historical models)

![BenchLocal capability evaluation](assets/panel-benchlocal.png)

**Hardware topology** — 8-GPU P2P fully connected, PIX within groups and PHB across groups in the NUMA view

![Hardware topology](assets/panel-topology.png)

## Requirements

- 8× Tesla T10 16 GiB; host RAM ≥ 251 GiB; data disk ≥ 250 GB.
- Ubuntu 24.04, NVIDIA driver 580.178.04 (CUDA 13.0; 620.70.10 also verified — when host-side P-State power management is enabled, the NVAPI piece must match the driver version), Docker 29.x, NVIDIA Container Toolkit 1.2x, GPUStack v2.3.1.
- A GPU-free build host is recommended (the build never touches the GPUs); `--memory` / `--cpu-quota` caps protect a production host.

## Build (0.35 official-base chain — the terminal image behind the measured performance)

Starts from the official `vllm/vllm-openai:v0.35.0` base (the build script pins the parent image Id and fails closed), layers the upstream VLLM-SM75 v0.1.7 build inputs (`docker/vllm-main-sm75/`, `docker/vllm-sm75-beta7/`, verbatim), TP8 geometry gates, HC fusion, engine-lite and the gated package; steps 10b–10p layer in the build-time optimization thin layers in order (runtime optimization gate pack / config pack bind / E4 batch-sharded sampling / FP8 window DCP gate / C09 DCP FI AG/RS / panel ports from env / r30warm startup warmup / C11 WMMA prefill / decode WMMA + fused_fragments / C4 Direct DCP / NVFP4 KV unlock + MAX_LOCAL gate / DFlash2 deep adaptation + interleave attribute) — all env-gated, default-off or enabled by configuration, and individually revertible; the panel layer is part of the same image (console / DSH workbench / BenchLocal verifiers / LMCache management). **Terminal image = official base + at most 2 COPY layers.**

```bash
git clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
# Place the two required offline build items per docker/gpustack/vendor/README.md and verify their sha256
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx  # stage the whitelisted context only (with COPY-source assertions)
python3 docker/gpustack/build-gpustack.py --iidfile build.iid      # stage → build → post-build gates
# or produce a final tag: --tag vllm-sm75-gpustack:v0.1.7-cn-r33df3
```

Success markers: `GATE_SUMMARY fails=0` and `BUILT sha256:…` at the tail of the log.

**External sources are fetched by you** (not shipped): the base image `vllm/vllm-openai:v0.35.0` (36.4 GB) and the node image (pulled during the build); see `docker/gpustack/vendor/README.md` for how to obtain and verify the two offline build items (the harness package ships as a Release asset; the duckdb wheel comes from PyPI).

> Network note: the node image defaults to a China mirror (`docker.m.daocloud.io`); **outside mainland China** override it with `--build-arg NODE_IMAGE=docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54` (the digest is pinned in the recipe, so the content is identical).

Post-build gates (automatic): in-image self-checks (upstream chain seal, SM75 extension cubins, panel and sidecar present), `SM75_VERSION` echo, appended layers ≤2, image size ≤40 GB, pinned parent Id.

## Register the backend version in GPUStack

Run server / worker with the official `quay.io/gpustack/gpustack:v2.3.1` image (server control plane on :8180, workers with GPUs). When registering the custom backend version, fill in:

- **Version name**: `sm75-qwen4-v017cn-r33df3-custom` (numeric form plus the `-custom` suffix tells the platform the image has no Ray)
- **Image**: `vllm-sm75-gpustack:v0.1.7-cn-r33df3` (or your built tag)
- **Entrypoint override**: `python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve` (behaves like leaving it empty when the panel switch is off)
- **Framework**: CUDA

Per-field rationale: see [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md).

## Deploy a model

Paste whole blocks into the model row's "Backend parameters" and "Environment variables":

- Parameters: `gpustack/args-paste-v1.txt` (30 lines; Qwen4-35B-A3B-FP8 · 8×T10 · TP8+EP8+DCP4 · NVFP4 KV · DFlash2 n7 speculation · 1M context, live configuration with deployment-specific addresses/ports/names removed). One item per line; no spaces or tabs inside a line; values use the `=` form, JSON values must be `--flag={…}` with the brace glued to the equals sign. The last line `--speculative-config` is the DF2 speculation contract value (point the draft model absolute path at your disk location).
- Environment variables: `gpustack/env-paste-v1.txt` (69 lines, panel keys included). **`GPUSTACK_MODEL_VRAM_CLAIM` / `GPUSTACK_MODEL_RAM_CLAIM` are mandatory** — without them the platform estimates an oversized demand and the model stays queued with no error shown; recompute both on your hardware.
- Adjustments: `--max-model-len` / `--gpu-memory-utilization` per your VRAM and context needs; `--engram-config` `cpu_offload` needs a ~251 GiB host-RAM budget; DCP4 (`--decode-context-parallel-size=4`) is the 8-card long-context aggregation configuration (`tp % dcp == 0`); to turn DF2 speculation off drop the `--speculative-config` line and set `VLLM_SPEC_DECODE` / `VLLM_SM75_QWEN4_DFLASH` to 0; to run without the panel set `SM75_PANEL_AUTOSTART=0` and drop the `SM75_*CONSOLE*` / `SM75_EXTENSIONS` group; point `FIRECRAWL_URL` / `MINERU_URL` at your own search/parse services (leave empty if unused).
- Engine flags that follow upstream semantics (`--max-num-batched-tokens`, `--compilation-config`, …) are documented by upstream vLLM 0.35; the authoritative source for this repo's own switches is `docker/gpustack/engine/apply_*.py` and `docker/gpustack/payload/vllm_sm75/README.md`.

After editing a paste block, run `bash gpustack/lint-paste-v1.sh` for the structural guard (line form / key uniqueness / line counts / trailing-arg exclusion / ordered constant-table gates).

## 4-card (4×T10, TP4) start path (preserved compatibility path)

For 4× Tesla T10 16GB (SM75). This repo's measured primary configuration is 8×T10 (TP8 + EP8 + DCP4, see above). TP4 + DCP2 is the upstream VLLM-SM75 4-card recipe, kept here as a compatibility path. The values below come from the upstream 4-card config card shipped in this repo (`docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json`) and the upstream VLLM-SM75 v0.1.8 launch script (`docker/v0.1.8/run.sh`, **not shipped in this repo**, available with the upstream release); **this repo's image has been tested on 4×T10** (2026-12-19, direct `docker run`; ~2 min to serve, `/v1/models`, short-request smoke and 1c/4c nine tiers all passed; readings in the Notes section below). The 8-card paste blocks (`gpustack/args-paste-v1.txt` / `gpustack/env-paste-v1.txt`) are the 8-card final-state blocks (args 30 lines / env 69 lines); the two TP4 blocks are the 2026-12-19 4-card measured blocks (args 28 lines / env 53 lines) — the two sets are independent.

### Model-row parameters (change only these in the 8-card block)

Ready-made TP4 blocks ship in this repo: `gpustack/args-paste-tp4-v1.txt` (28 lines) and `gpustack/env-paste-tp4-v1.txt` (53 lines); the table below lists exactly how they differ from the 8-card blocks. `bash gpustack/lint-paste-v1.sh` now validates all four blocks (8-card and TP4; `--env`/`--args` still override the 8-card fixtures only) — run it after editing any block.

| Field | 8-card block (r33df3 final) | For TP4 use | Basis |
|---|---|---|---|
| `--tensor-parallel-size` | `8` | `4` | shipped upstream 4-card config card; upstream launch script `SM75_TP=4` |
| `--decode-context-parallel-size` | `4` | `2` | upstream 4-card config card (`tp % dcp == 0`) |
| `--enable-expert-parallel` | present | remove (conservative default; this repo's 4-card test ran this block; the upstream 4-card config card omits EP, while the upstream card rules default to EP4) | upstream 4-card config card; upstream EP4 is unverified on this image |
| `--max-num-batched-tokens` | `8192` | `4096` | upstream 4-card config card; also required by the four-way prefill gate (5120 does not trigger it) |
| `--long-prefill-token-threshold` | `2048` + `--long-prefill-token-threshold-adaptive` | `1920` (4 concurrent; 2560 for 2, see next row) | shipped upstream 4-card config card; upstream launch script uses 1920 for 4 cards |
| `--long-prefill-token-threshold-adaptive` | present | the upstream 4-card config card omits it: **drop it** to match; if kept, the adaptive floor is max(threshold, 4096 ÷ concurrency) → equals the threshold at both 4 concurrent (1920) and 2 concurrent (2560) (equivalent; the shipped block keeps the line and the 4-card test passed with it) | upstream 4-card config card omits the line; 0.35 semantics |
| `--max-num-seqs` | `4` | unchanged | upstream 4-card config card (the four-way gate requires `max_num_active_reqs == 4`) |
| `--max-model-len` | `1048576` | `262144` | upstream 4-card config card (less VRAM per card) |
| `--gpu-memory-utilization` | `0.96` | `0.91` | shipped upstream 4-card config card; upstream launch script same value |
| `--kv-cache-dtype` | `nvfp4` | `fp8_e4m3` | TP4 block keeps the 2026-12-19 4-card measured configuration (FP8 KV) |
| `--speculative-config` | present (DF2 dflash n7) | drop | TP4 block has no speculation (`VLLM_SPEC_DECODE=0`) |
| all other lines | 8-card values | keep as on 8 cards for now | `--block-size=64`, `--cp-kv-cache-interleave-size=64`, `--enable-hc-sp`, `--dcp-comm-backend=a2a`, `--scheduler-cls=…SM75Scheduler`, `--enable-mamba-shared-prefix-checkpoint`, `--linear-backend=marlin`, `--moe-backend=marlin`, `--engram-config=…`, template and parser lines; kept as-is and verified to start on 4 cards in this repo's test |

### Model-row environment variables (change only these in the 8-card block)

- Add `SM75_FOUR_WAY_PREFILL=1` (absent from the 8-card block; the upstream 4-card config card sets it).
- Set `PSTATE_GPUS=0,1,2,3` (the 8-card block has `0,1,2,3,4,5,6,7`).
- `GPUSTACK_MODEL_VRAM_CLAIM` / `GPUSTACK_MODEL_RAM_CLAIM`: the 8-card values `112000000000` / `60000000000` do not apply and must be recomputed for 4 cards. Both are mandatory — without correct 4-card values the model stays queued with no visible error (see [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)). The TP4 block now carries 4-card measured values: `56155439104` (measured per-card residency 13387–13393 MiB, mean 13388.5 × 4 × 1048576; +0.28% vs the initial 56000000000 provisional) and `50000000000` (container memory measured 43.67 GiB, scaled with the same headroom ratio as the 8-card block; the initial 30000000000 provisional was too low). Recompute on your own hardware.
- Already present, do not add twice: `SM75_FP8_WINDOWS=1` (TP4 block; the 8-card block has `0`), `VLLM_SM75_QSA_FLASHINFER_PREFILL=1`, `SM75_FIT_FP8_PER_SEQ=1` (only effective with `--max-model-len -1` auto-fit; inert with explicit `262144`), `VLLM_SM75_OPT=auto`, `VLLM_SPEC_DECODE=0` (TP4 block; the 8-card block has `1`), `VLLM_SM75_QSA_CUBLAS_INDEXER=1`.
- Drop the 8-card-only optimization switches (left off by default on TP4; this repo's 4-card test ran with them off): `VLLM_SM75_HCSP_SHAPED`, `VLLM_SM75_HC_FUSION`, `VLLM_SM75_HC_FUSION_BM`, `VLLM_SM75_HC_TP`, `VLLM_SM75_LAYERNORM_FUSED`, `VLLM_SM75_QSA_MIXED_PREFILL`, `VLLM_SM75_QSA_PREFILL_LOGITS_GEMM`, `VLLM_SM75_QSA_PREFILL_GEMM_FP16`, `VLLM_SM75_QSA_SELECTED_PAGES_PREFILL`, `VLLM_SM75_QWEN38_HC_GEMV`, `VLLM_SM75_QSA_FP8_MAIN_KV`, `VLLM_SM75_QSA_SHARED_TARGET_SCRATCH`, `VLLM_SM75_DCP_FI_AGRS`, `VLLM_SM75_DIRECT_DCP`, `VLLM_SM75_QSA_ATTN_CUDA`, `VLLM_SM75_QWEN4_DFLASH`, `VLLM_SM75_CONFIG`. Note that `VLLM_SM75_QSA_MIXED_PREFILL`'s target gate itself requires TP=8 and `VLLM_SM75_QSA_SELECTED_PAGES_PREFILL`'s branch requires DCP=1, so neither fires under TP4 + DCP2 anyway.
- Guard: `gpustack/lint-paste-v1.sh` now validates the two 8-card blocks (env 69 lines, args 30 lines) and the two TP4 blocks (env 53 lines, args 28 lines) by default, each against its own ordered constant table; the TP4 args block also has a value gate (TP=4, DCP=2, seqs=4, batch=4096, threshold=1920, util=0.91, max-model-len=262144, no EP). A block and the guard table must be changed together — changing only one always fails.

### Direct `docker run` (debugging)

The image `ENTRYPOINT` already carries `panel-sidecar.py … serve`, so pass the model path and flags directly after the image name (do not repeat `python3 -m vllm.entrypoints.cli.main serve`):

```bash
docker run --rm -d --name vllm-qwen4-tp4 \
  --gpus '"device=0,1,2,3"' --shm-size 32g -p 127.0.0.1:8000:8000 \
  -e VLLM_SM75_OPT=auto \
  -e SM75_FOUR_WAY_PREFILL=1 -e SM75_FP8_WINDOWS=1 \
  -e VLLM_SM75_QSA_FLASHINFER_PREFILL=1 \
  -e NCCL_P2P_LEVEL=SYS -e NCCL_IB_DISABLE=1 -e NCCL_P2P_DISABLE=0 \
  vllm-sm75-gpustack:v0.1.7-cn-r33df3 \
  /path/to/Qwen4-35B-A3B-FP8 \
    --trust-remote-code --dtype=float16 \
    --hf-overrides='{"dtype":"float16","architectures":["Qwen4ExpForConditionalGeneration"]}' \
    --tensor-parallel-size=4 --decode-context-parallel-size=2 \
    --kv-cache-dtype=fp8_e4m3 --block-size=64 --cp-kv-cache-interleave-size=64 \
    --gpu-memory-utilization=0.91 --max-num-seqs=4 \
    --max-num-batched-tokens=4096 --long-prefill-token-threshold=1920 \
    --max-model-len=262144 \
    --engram-config='{"cpu_offload":true,"use_thp":true}' \
    --linear-backend=marlin --moe-backend=marlin \
    --enable-mamba-shared-prefix-checkpoint --enable-hc-sp \
    --scheduler-cls=vllm.v1.core.sched.scheduler_sm75.SM75Scheduler \
    --dcp-comm-backend=a2a \
    --chat-template=/opt/vllm-sm75/templates/qwen38-next-high-compat.jinja \
    --reasoning-parser=qwen3 --async-scheduling \
    --enable-auto-tool-choice --tool-call-parser=qwen3_xml \
    --compilation-config='{"mode":0,"cudagraph_mode":"FULL_AND_PIECEWISE","cudagraph_capture_sizes":[1,2,4,8,16,32]}' \
    --host 0.0.0.0 --port 8000 --served-model-name Qwen4-35B-A3B-FP8
```

(`--shm-size 32g` matches the upstream launch script; `--compilation-config` keeps this repo's 8-card `FULL_AND_PIECEWISE`, while the upstream 4-card config card uses `FULL_DECODE_ONLY` — neither has been compared on 4 cards (untested). The TP4 block carries no `--speculative-config`: speculative decoding (DFlash2 n7) is the 8-card final-state configuration; the DFlash2-7 speculation in the upstream 4-card card is upstream-only. For cache/communication env, follow `env-paste-v1.txt`.)

### Differences from the 8-card path (quick reference)

1. GPUs and parallelism: TP8 → TP4; DCP 4 → 2; EP: 8 cards run EP8, TP4 conservatively omits EP.
2. Batch / threshold / context / VRAM: 8192 → 4096, 2048 → 1920, seqs 4 unchanged, 1M → 262144, util 0.96 → 0.91, KV nvfp4 → fp8_e4m3, DF2 speculation dropped, shm 64g → 32g, claim values recomputed.
3. Optimizations: 8-card-only switches are off by default on TP4; TP4 turns on the three upstream items (`SM75_FOUR_WAY_PREFILL=1`, `SM75_FP8_WINDOWS=1`, `VLLM_SM75_QSA_FLASHINFER_PREFILL=1`; the latter two are already on the 8-card block / FP8_WINDOWS is 0 on the 8-card block).
4. The full upstream 4-card recipe (NVFP4 main KV, DFlash2-7 speculation, EP4, `--max-model-len -1`, etc.) is in `docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json` and upstream VLLM-SM75's `docker/v0.1.8/run.sh` (`SM75_TP=4`) — upstream-image terms, not guaranteed to run as-is on this repo's image.

### Notes

- **The four-way prefill gate has additional conditions**: besides TP4, DCP2, `--max-num-batched-tokens=4096` and `max_num_active_reqs == 4`, `docker/vllm-sm75-beta7/0010-four-way.patch` also requires `enable_chunked_prefill` (on by default in 0.35), scheduler block size `cache_config.block_size == 640`, and `num_eligible_reqs >= 3`. The block size is derived from the model's mamba/attention page alignment: this repo's 8×T10 in the 12-19 window showed `Setting attention block size to 576 tokens`, and the **4×T10 run measured 1088** (`kv cache group sizes (1088, 1088, 1088, 1088, 4, 2176, 2176)`) — neither is 640, so `SM75_FOUR_WAY_PREFILL=1` does not error and four-way sharing (`fair_caps`) **does not activate**. Check the startup log lines `Setting attention block size` / `kv cache group sizes`.
- `block_size % cp_kv_cache_interleave_size == 0` (64 % 64 = 0) and `tp % dcp == 0` (4 % 2 = 0); the former is asserted for QSA DCP in `docker/vllm-main-sm75/apply_main_sm75.py`.
- `--max-model-len` must be present in the parameter block, otherwise the platform silently injects 8192 (see [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md)).
- The 4-card KV pool is small (4×16GB): `262144` context and 1M context are mutually exclusive. The 4-card run (util 0.91, `--max-model-len=262144`) gave a 410,178-token KV pool (`kv_cache_max_concurrency=1.56`) — 4 concurrent × 131,072 exceeds the pool and triggers preemption/recompute (4/4 requests still succeeded, with 105–322 s TTFT). Recompute `--gpu-memory-utilization` / `--max-model-len` from your VRAM needs.
- The upstream v0.1.8 launch script also passes `--enable-hc-sp` (the shipped upstream 4-card config card does not); the 4-card run with it served normally and produced normal output on all 1c/4c tiers (no removal A/B was run).
- **4-card measurement (2026-12-19, 4×T10, 7000 MHz memory)**: with this repo's image and the TP4 block above, the engine served in ~2 min; `/v1/models` returned `Qwen4-35B-A3B-FP8` with `max_model_len=262144`, short requests were normal, and the log had no ERROR/Traceback. Direct same-ruler tests (temp=1.0/top_p=0.95/seed=7/ignore_eos/stream, output=1024) completed all 1c/4c nine tiers: 1c prefill at 512/4096/32768/131072 = 3250/6895/5606/3100 tok/s, ITL 15.22–15.98 ms, output 62.6–65.7 tok/s; 4c aggregate prefill at 512/4096/32768/65536/131072 = 3332/9455/8192/5580/1641 tok/s (see the preemption note for 131072 above). Single host, single run, direct-test ruler — not directly comparable to the 8-card panel readings.

## License and attribution

All inference capability comes from upstream projects (vLLM, VLLM-SM75, FlashInfer, etc.); this repo only adapts and packages. Upstream files stay verbatim and their license headers are preserved. See [NOTICE](NOTICE) and [LICENSE](LICENSE).