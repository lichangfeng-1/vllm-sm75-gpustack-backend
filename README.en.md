# vLLM-SM75 × GPUStack Custom Backend

Bring the SM75 build of vLLM (optimized for NVIDIA Turing cards) into GPUStack as a custom backend, so Turing-class cards such as the Tesla T4 / T10 can run large models inside GPUStack. This repository is a **source-only delivery repo**: inference capability comes from upstream vLLM and the [VLLM-SM75](https://github.com/fishensw/VLLM-SM75) project (v0.1.7, by fishensw); this repo only provides adaptation, packaging and build recipes, and does not redistribute model weights.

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

### Current production final state (from 2026-12-24): FP8 weights × NVFP4 KV × DFlash2 n7 speculation × NVFP4 prefill window gate (ml8192)

Window: model row `Qwen4-35B-A3B-FP8-opt-r33df6-df2-ml8192` · image `vllm-sm75-gpustack:v0.1.7-cn-r33df6` · backend version `sm75-qwen4-v017cn-r33df6-custom` · TP8 + EP8 + DCP4 · KV `nvfp4` · speculation DFlash2 (`dflash`, n7, draft model `Qwen4-35B-A3B-Dflash2`) · env `SM75_NVFP4_MAX_LOCAL=8192` (NVFP4 KV prefill window gate: prefill local length > 8192 falls back to WMMA paged; 65536 tier prefill +17%) · max-model-len 1,048,576 · max-num-seqs 4 · 7000 MHz memory.

- **Startup gates (2026-12-24, row 178)**: KV pool **3,613,279 tokens (3.45×)**; DFlash2 draft model and Eagle3 auxiliary layers (20/24/28/32/36) loaded; direct DCP merge active (7 rows, no warnings); NVFP4 KV across 10 layers; startup warmup ok=6 fail=0; DSH workbench **0.3.0-rc.4**; `SM75_NVFP4_MAX_LOCAL=8192`; args 31 (including `--reasoning-effort-map`, no `--allowed-origins`) / env 73; in-container assertions original-tests.mjs `91509b6f…` / SQL page `75da4f09…`; 1615 page injection gives the SQL/speedtest endpoint as the same-origin relative path `/bench-app/<type>/model/v1/chat/completions`; same-origin proxy smoke 200 (models lists the new row name, `max` returns reasoning, `enable_thinking:false` returns reasoning=null).
- **r33df6 vs r33df3**: the inference engine line is unchanged (r33df3), with r33df4/r33df5 platform upgrades layered on — DSH workbench 0.3.0-rc.4, SQL benchmark d580, hermes verifier pin d10a544c, DSH local plugins installed as standard packages (npm tgz + `dsh plugin add`); **r33df6 = r33df5 + ① SQL benchmark page `reasoning_effort` options aligned to the Qwen4 value set** (`""` / `off` / `low` / `high` / `xhigh`; OFF goes through `chat_template_kwargs.enable_thinking=false`; old `none` / `medium` / `max` removed) **+ ② console same-origin proxy** (SQL/speedtest page endpoint changed to the same-origin relative path `/bench-app/<type>/model/v1/chat/completions`, no longer a cross-origin browser fetch to the engine port; the console server forwards via the `SM75_ENGINE_URL` env, fixing the browser CORS `Failed to fetch` under vLLM 0.35's default `allowed_origins=[]`) **+ ③ `--reasoning-effort-map`** (`{"max":"xhigh","medium":"high"}`, compatibility mapping for legacy `max` / `medium` reasoning levels; the new pages send `xhigh` / `high` / `low` directly or take the OFF path). Inference configuration = the 30 args of row 174 + that map line (args 31 / env 73, byte-identical to row 177); the three-tier panel nine-tier data carries over on the same ruler from each row's own table (174 / 175 / 165).
- **Speculation smoke gain (1-way 8192 tier, row 170 window 12-22, single smoke run — reference only)**: decode segment **~115.6 tok/s** (DF2 on) vs **~87.6 tok/s** (same-ruler non-speculative row), **+32%**; token acceptance rate **24.3%** (drafts 126 / draft_tokens 882 / accepted 214).
- **Numerical consistency (row 170 window 12-22)**: short greedy answers (temperature=0 / top_p=1 / seed) are byte-identical with speculation on/off; long outputs at temperature=0 are non-deterministic both on and off (inherent engine non-determinism, not speculation-specific).
- **Panel nine-tier (1c/4c full table, 2026-12-22 panel window, row 174; carried over to row 178 same config)**: 1c prefill 2833.64 (512) → 7580.72 (8192) → 6499.65 (131072) tok/s, output 89.24–124.63 tok/s; 4c prefill 4954.56 (512) → 7711.98 (8192) → 6564.16 (131072) tok/s, output 121.59–257.10 tok/s; all 9/9 tiers succeeded (full tables in the next section). ⚠ Panel ITL is per streaming chunk (each chunk carries multiple speculated tokens; not directly comparable with non-speculative rows); per-token equivalent ITL 1c 8.03–11.22 ms / 4c 15.57–32.91 ms. Not uploaded to the leaderboard this time (row 174 data stays in panel history 1c id `1797949453983`, 4c id `1797950019623`; the row 170 first version had uploaded 1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac`, 4c `eceddd97-4602-4d78-9c87-3c89f00852a5`).

### DF2 speculative panel nine-tier table (2026-12-22 window, row 174)

Window: `Qwen4-35B-A3B-FP8-opt-r33df3-df2-ml8192` · TP8 + EP8 + DCP4 · KV `nvfp4` (pool 3,613,279 tokens, 3.45×) · **DF2 speculation on (dflash n7)** · `SM75_NVFP4_MAX_LOCAL=8192` · max-num-seqs 4 · 7000 MHz memory. Panel speedtest (llm_speedtest v3.5, 1d_sweep nine tiers 512→131072, step 128×2, output 1024, temp 1, top_p 0.95, timeout 600000 ms; 1c concurrency=1, 4c concurrency=4).

**1-way nine tiers (DF2 speculation on)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 2833.64 | 4964.30 | 6690.28 | 7552.75 | **7580.72** | 7180.40 | 6728.40 | **6872.77** | 6499.65 |
| Output tok/s | 122.25 | 124.63 | 116.95 | 117.09 | 110.54 | 100.33 | 102.43 | 105.06 | 89.24 |
| TTFT ms | 183.38 | 209.14 | 309.17 | 545.46 | 1083.81 | 2284.95 | 4873.30 | 9538.82 | 20169.25 |
| ITL mean (chunk) ms | 18.95 | 19.06 | 19.41 | 19.56 | 20.01 | 20.93 | 22.67 | 23.60 | 25.27 |
| Per-token equivalent ITL ms | 8.19 | 8.03 | 8.56 | 8.55 | 9.05 | 9.98 | 9.77 | 9.53 | 11.22 |

**4-way nine tiers (DF2 speculation on)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 4954.56 | 6490.48 | 7694.23 | 7497.48 | **7711.98** | 7435.50 | 6988.46 | **7079.80** | 6564.16 |
| Output tok/s | 257.10 | 246.89 | 211.77 | 225.29 | 198.89 | 167.38 | 158.59 | 150.49 | 121.59 |
| TTFT ms | 359.35 | 529.83 | 877.87 | 1788.75 | 3468.09 | 7347.15 | 16900.51 | 35208.27 | 77611.86 |
| ITL mean (chunk) ms | 35.91 | 36.50 | 37.20 | 38.16 | 39.99 | 42.45 | 46.49 | 48.19 | 55.24 |
| Per-token equivalent ITL ms | 15.57 | 16.22 | 18.91 | 17.77 | 20.13 | 23.91 | 25.25 | 26.61 | 32.91 |

- 1c tier 16384 outTok 1023, the rest 1024; 4c tiers 16384/131072 hit EOS early (outTok 1014/945), the rest 1024. All 9/9 tiers succeeded. Mean prefill 1c 6322.55 / 4c 6935.18; mean output 1c 109.84 / 4c 193.11.
- Versus row 170 (12-22 first version, `SM75_NVFP4_MAX_LOCAL` default 16384), same ruler: tiers 512–32768 within ±2.7% (noise); **65536 1c 6872.77 vs 5842.89 (+17.63%), 4c 7079.80 vs 6040.83 (+17.20%)**; 131072 +8.42%/+7.23% (weak evidence, same path).
- ⚠ **DF2 panel ITL definition**: the panel's "mean ITL" is per streaming chunk (each chunk carries multiple speculated tokens), so it is **not directly comparable** with non-speculative rows (per token); per-token equivalent ITL = output time/(outTok−1), consistent with output speed.
- Row 170 first-version nine tiers (12-22, 1c 8192 7629.59 / 131072 5994.62, 4c 7686.61 / 6121.84; share_id 1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac`, 4c `eceddd97-4602-4d78-9c87-3c89f00852a5`) are superseded by row 174; readings kept in Milestones; row 174 not uploaded to the leaderboard.

![Row 170 (12-22 first version) DF2 panel nine-tier comparison: 1-way vs 4-way](assets/perf-df2-compare-20261222.png)
![Row 170 (12-22 first version) DF2 vs configuration C (12-19) panel nine-tier comparison](assets/perf-df2-vs-configc-compare-20261222.png)

> The two charts above are exported verbatim from the panel for the 12-22 row 170 first-version window ("import CSV → generate comparison chart → export comparison chart"; Prefill / Decode / TTFT / ITL curves; percentile sub-charts omitted because CSV carries no per-token samples); row 174 nine tiers are in the tables above; comparison charts not regenerated.

### Non-speculative panel nine-tier table (2026-12-23 window, row 175: NVFP4 KV × ml8192)

Window: `Qwen4-35B-A3B-FP8-opt-r33dcdc3-ml8192` · TP8 + EP8 + **DCP4** · KV `nvfp4` (pool 4,562,540 tokens, 4.35×) · **no speculation** · `SM75_NVFP4_MAX_LOCAL=8192` · `SM75_FP8_WINDOWS=0` · 5-shape GEMV M=1 overrides · max-num-seqs 4 · max-model-len 1,048,576 · 7000 MHz memory. Panel speedtest (llm_speedtest v3.5, 1d_sweep nine tiers 512→131072, step 128×2, output 1024, temp 1, top_p 0.95, timeout 600000 ms; 1c concurrency=1, 4c concurrency=4).

**1-way nine tiers (no speculation)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 2752.33 | 4981.75 | 6894.63 | 7395.29 | **7530.00** | 7123.45 | 6792.59 | 6944.69 | 6511.19 |
| Output tok/s | 94.87 | 94.80 | 94.22 | 94.23 | 94.03 | 93.46 | 92.80 | 91.60 | 89.05 |
| TTFT ms | 189.34 | 208.84 | 300.27 | 557.14 | 1091.17 | 2303.31 | 4827.40 | 9440.14 | 20133.55 |
| ITL mean ms | 10.55 | 10.56 | 10.62 | 10.62 | 10.64 | 10.71 | 10.79 | 10.93 | 11.24 |

**4-way nine tiers (no speculation)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 5187.60 | 6728.76 | 7535.29 | 7493.83 | **7613.82** | 7451.77 | 7036.74 | 7089.26 | 6644.83 |
| Output tok/s | 280.47 | 275.93 | 261.21 | 248.32 | 225.99 | 194.94 | 180.36 | 178.84 | 161.58 |
| TTFT ms | 342.67 | 509.21 | 898.71 | 1792.36 | 3522.68 | 7331.61 | 16779.94 | 35157.57 | 76646.93 |
| ITL mean ms | 14.09 | 14.19 | 14.77 | 14.97 | 15.43 | 16.28 | 16.91 | 17.36 | 18.87 |

- 1c tier 32768 outTok 1023, the rest 1024; 4c all tiers 1024. All 9/9 tiers succeeded. Mean prefill 1c 6325.10 / 4c 6975.77; mean output 1c 93.23 / 4c 223.07. Non-speculative ITL is per token.
- Tier 65536 1c 6944.69 / 4c 7089.26 (panel); same-config direct-test window (cached=0) 1c mean 6853.69 vs old 5855.28 (**+17.05%**), 4c 7137.31 vs 6064.12 (**+17.70%**); 131072 direct 1c 6407.71 (+3.11%, single sample).
- Versus production row 174 (same ruler, 12-22 window): prefill per tier 1c −2.87%~+3.05% / 4c −2.07%~+4.70%; non-speculative 175 1c output 89.05–94.87 vs 174's 89.24–124.63 (DF2 speculation is faster for 1-way decode).

### Rollback (FP8×FP8 KV) panel nine-tier table (2026-12-23 window, row 165)

Window: `Qwen4-35B-A3B-FP8-opt-r33dcdc2` · TP8 + EP8 + **DCP4** · KV `fp8_e4m3` (pool 2,546,055 tokens, 2.43×) · **no speculation** · `SM75_FP8_WINDOWS=0` · 5-shape GEMV M=1 overrides · max-num-seqs 4 · max-model-len 1,048,576 · 7000 MHz memory. Panel speedtest (llm_speedtest v3.5, 1d_sweep nine tiers 512→131072, step 128×2, output 1024, temp 1, top_p 0.95, timeout 600000 ms; 1c concurrency=1, 4c concurrency=4).

**1-way nine tiers (no speculation)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 2854.29 | 5033.59 | 6783.67 | 7465.84 | **7792.14** | 7312.96 | 7360.64 | 7142.93 | 6555.19 |
| Output tok/s | 96.48 | 96.49 | 95.72 | 95.80 | 95.59 | 94.98 | 94.34 | 93.06 | 90.50 |
| TTFT ms | 182.69 | 207.01 | 305.47 | 552.15 | 1054.81 | 2243.92 | 4455.27 | 9178.39 | 19998.59 |
| ITL mean ms | 10.37 | 10.37 | 10.46 | 10.45 | 10.47 | 10.54 | 10.61 | 10.76 | 11.06 |

**4-way nine tiers (no speculation)**

| Tier | 512 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 65536 | 131072 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Prefill tok/s | 5198.04 | 6614.35 | 7381.04 | 7330.20 | **7463.25** | 7436.88 | 7464.66 | 7247.68 | 6608.98 |
| Output tok/s | 284.85 | 278.85 | 266.07 | 252.12 | 228.44 | 181.69 | 189.05 | 180.37 | 162.62 |
| TTFT ms | 341.19 | 517.05 | 916.07 | 1825.04 | 3574.68 | 7330.43 | 15908.30 | 34326.62 | 77045.13 |
| ITL mean ms | 13.87 | 14.03 | 14.46 | 14.69 | 15.16 | 15.83 | 16.46 | 17.11 | 18.61 |

- 1c all tiers outTok 1024; 4c tier 16384 outTok 928, the rest 1024. All 9/9 tiers succeeded. Mean prefill 1c 6477.92 / 4c 6971.68; mean output 1c 94.77 / 4c 224.90. Non-speculative ITL is per token.
- Versus 175 (same ruler, 12-23 window, NVFP4 KV + ml8192): prefill per tier 1c −1.61%~+8.36% / 4c −2.18%~+6.08% (tier 32768 165 is higher by +8.36%/+6.08%, the rest within ±3.7%); 165 and 175 are both non-speculative; the main difference is KV precision (fp8_e4m3 pool 2.43× vs nvfp4 pool 4.35×).

### Historical: non-speculative fp8 KV line (2026-12-19 window, configuration C)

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
- **2026-12-19 configuration C** (DCP4 + EP8, W=0, seqs 4): tier 131072 1-way prefill **5454.7** / 4-way **5424.1** tok/s (full nine-tier tables in the "Historical: non-speculative fp8 KV line" section above).
- **2026-12-22 final state first version (row 170)**: FP8 weights × NVFP4 KV × DFlash2 n7 speculation, KV pool 3.61M tokens (3.45×), 1c 8192 smoke +32%; panel nine-tier (row 170) 1-way prefill **7629.59** (8192) / **5994.62** (131072), output 98.57–128.36 tok/s; 4-way prefill **7686.61** / **6121.84**, output 127.55–250.42 tok/s (share_id: 1c `aea434aa-0e2b-42b9-bc44-36f9e70b08ac`, 4c `eceddd97-4602-4d78-9c87-3c89f00852a5`; comparison charts above). Tier 65536 1c 5842.89 / 4c 6040.83 showed a dip (NVFP4 KV prefill window gate default 16384 exactly equal → not triggered, FA2 window path).
- **2026-12-23 three-tier final state (row 174 in production)**: NVFP4 KV prefill window gate `SM75_NVFP4_MAX_LOCAL=8192` — prefill local length > 8192 switches to WMMA paged; tier 65536 panel prefill 1c **6872.77** (+17.63%) / 4c **7079.80** (+17.20%), 131072 +8.42%/+7.23%, tiers 512–32768 within ±2.7%; precision S3 −0.26%/−0.46%, long-context NLL +0.13%/−0.20%, greedy three questions byte-identical; **row 174 `…-r33df3-df2-ml8192` in production**. Non-speculative best **row 175 `…-r33dcdc3-ml8192`** (65536 direct 1c +17.05% / 4c +17.70%) and **row 165 `…-r33dcdc2`** (FP8×FP8 KV rollback) kept as well; full nine-tier tables for all three tiers above.
- **2026-12-24 r33df5 in production (row 177)**: main image `vllm-sm75-gpustack:v0.1.7-cn-r33df5` (`sha256:93f362a6a7af…`) = r33df3 inference engine line + platform upgrades (DSH workbench 0.3.0-rc.4, SQL benchmark d580, hermes verifier pin d10a544c, DSH local plugins installed as standard packages); **row 177 `…-r33df5-df2-ml8192` in production** (KV pool 3,613,279 tokens / 3.45×; inference config byte-identical to row 174; the three-tier nine-tier data carried over on the same ruler from each row's own table; row 177 later gained one `--reasoning-effort-map` line, args 31, inherited by row 178); BenchLocal verifier image `vllm-sm75-gpustack:v0.1.7-cn-r33df5-bench` (`sha256:41b9efe59545…`, CPU-only); rollback rows 176 (r33df4) / 174 (r33df3).
- **2026-12-24 r33df6 in production (row 178)**: main image `vllm-sm75-gpustack:v0.1.7-cn-r33df6` (`sha256:d40a4b7b0ee2…`, 37.91 GB, build-time GATE 196/0) = r33df5 + SQL benchmark page `reasoning_effort` options aligned to Qwen4 (OFF via `chat_template_kwargs.enable_thinking=false`) + console same-origin proxy (SQL/speedtest page endpoint changed to the relative path `/bench-app/<type>/model/v1/chat/completions`, forwarded by the console server via `SM75_ENGINE_URL`, fixing CORS); **row 178 `…-r33df6-df2-ml8192` in production** (KV pool 3,613,279 tokens / 3.45×; args 31 = row 174's args + `--reasoning-effort-map={"max":"xhigh","medium":"high"}`; env 73 byte-identical to rows 174/177; the three-tier nine-tier data carried over on the same ruler from each row's own table); rollback rows 177 (r33df5) / 176 (r33df4) / 174 (r33df3).

The 8 charts below are 12-15 four-in-one historical charts:

![Historical (12-15 four-in-one): first deployment, Qwen4's first runnable state, HC fusion not yet effective (1-way nine tiers)](assets/perf-baseline-1c-20261205.png)
![Historical (12-15 four-in-one): problem found, 4-way long-context field record](assets/perf-baseline-4c-20261207.jpg)
![Historical (12-15 four-in-one): 4-way nine-tier results (panel speedtest)](assets/perf-table-4c.png)
![Historical (12-15 four-in-one): 4-way TTFT comparison](assets/perf-4c-ttft.png)
![Historical (12-15 four-in-one): 4-way output throughput comparison](assets/perf-4c-decode.png)
![Historical (12-15 four-in-one): 1-way nine-tier results (panel speedtest)](assets/perf-table-1c.png)
![Historical (12-15 four-in-one): 1-way prefill comparison](assets/perf-1c-prefill.png)
![Historical (12-15 four-in-one): 1-way output comparison](assets/perf-1c-decode.png)

> Note: the 8 charts above are historical 12-15 four-in-one window (TP8 + DCP2) charts; 12-19 and 12-22 readings are the tables above and the latest comparison charts, not mixed into the old charts. The four-in-one charts are in-chain milestone comparisons (12-14 first build / 12-15 pre-four-in-one / 12-15 four-in-one); the first build used 512 output tokens, the others 1024 (rates remain comparable).

### Final configuration (three production tiers)

| Dimension | Final production (DF2 speculation) | Non-speculative | Rollback |
|---|---|---|---|
| Model row name | `Qwen4-35B-A3B-FP8-opt-r33df6-df2-ml8192` | `Qwen4-35B-A3B-FP8-opt-r33dcdc3-ml8192` | `Qwen4-35B-A3B-FP8-opt-r33dcdc2` |
| Backend version | `sm75-qwen4-v017cn-r33df6-custom` | `sm75-qwen4-v017cn-r33dcdc3-custom` | `sm75-qwen4-v017cn-r33dcdc2-custom` |
| Image | `vllm-sm75-gpustack:v0.1.7-cn-r33df6` | `vllm-sm75-gpustack:v0.1.7-cn-r33dcdc3` | `vllm-sm75-gpustack:v0.1.7-cn-r33dcdc2` |
| Engine | vLLM 0.35 (SM75 custom chain) | same | same |
| Parallelism | TP8 + EP8 + DCP4 (a2a, interleave 64) | same | same |
| Precision | FP8 weights · FP16 activations · **KV nvfp4** | same | FP8 weights · **KV fp8_e4m3** |
| Speculation | **DFlash2 dflash n7** (`--speculative-config`) | none (`VLLM_SPEC_DECODE=0`) | none |
| Context & batching | max-model-len 1,048,576 · block 64 · batched 8192 · seqs 4 · long-prefill threshold 2048 (adaptive) | same | same |
| Memory | gpu-memory-utilization 0.96 · **KV pool 3,613,279 tokens (3.45×)** | KV pool 4,562,540 tokens (4.35×) | KV pool 2,546,055 tokens (2.43×) |
| Known cost | none (DF2 panel nine-tier 1c/4c measured, see above; 2026-12-22 panel window, row 174 / 178 same inference config; row 178 also carries the `--reasoning-effort-map` compatibility mapping) | 12-22 four-tier direct-test window: `en_fact` segment ΔPPL +5.57%; greedy 2/3 differs from FP8×FP8 (signed off); tier 65536 fixed by ml8192 | none (FP8×FP8 baseline; KV pool 2.43× smaller than the NVFP4 KV line 4.35×) |

> KV pool readings in the table are from the 2026-12-22 startup-gate window (row 178 has the same value, 2026-12-24 startup gates row 178); three-tier nine-tier tables are in the sections above (174 = 12-22 panel window, 175/165 = 12-23 panel window); non-speculative cost readings are from the 2026-12-22 four-tier direct-test window (v3 ruler, 1c/4c × 8192/131072, out 1024).
>
> Production rollback rows: row 177 `Qwen4-35B-A3B-FP8-opt-r33df5-df2-ml8192` (r33df5, byte-identical to 178: args 31 / env 73), row 176 `Qwen4-35B-A3B-FP8-opt-r33df4-df2-ml8192` (r33df4) and row 174 `Qwen4-35B-A3B-FP8-opt-r33df3-df2-ml8192` (r33df3, earlier tiers on the same engine line: args 30 / env 73), kept at replicas 0.

**Final-state switch list (all validated, env-gated and individually revertible)**: DCP4 + EP8 (`--decode-context-parallel-size=4 --enable-expert-parallel`) / NVFP4 KV (`--kv-cache-dtype=nvfp4`) / DFlash2 n7 (`--speculative-config` + `VLLM_SM75_QWEN4_DFLASH=1` + `VLLM_SPEC_DECODE=1`) / **NVFP4 KV prefill window gate `SM75_NVFP4_MAX_LOCAL=8192` (long prefill tiers 49152/65536 use WMMA paged, 65536 prefill +17%)** / Direct DCP (`VLLM_SM75_DIRECT_DCP=1`) / FI AG/RS selective routing (`VLLM_SM75_DCP_FI_AGRS=1`) / WMMA paged prefill (`VLLM_SM75_QSA_ATTN_CUDA=1`) / startup warmup (`VLLM_SM75_WARMUP_EXT` default on) / HC fusion BM=4 (`VLLM_SM75_HC_FUSION=1`, `VLLM_SM75_HC_FUSION_BM=4`) / HC-SP shape gate / QSA mixed prefill / 1M GEMM scoring and fp16 intermediates / 5-shape GEMV M=1 overrides (`VLLM_SM75_CONFIG`) / `SM75_FP8_WINDOWS=0` / seq 4 / batch-sharded sampling.

## Optimization work ledger (summary)

Optimization items evaluated in this repo on 8×T10 (SM75), grouped by conclusion (key readings in the tables and milestones above):

- **In production (adopted)**: QSA FlashInfer fast path, QSA mixed prefill, GDN_TC tensor core, RMSNorm Triton single kernel, HC fusion / BLOCK_M=4, HC-SP shape gate, 1M GEMM scoring, GEMM fp16 intermediates, FI PCIe-IPC tactical cache (M=1), DCP4 (E3), W=0 (`SM75_FP8_WINDOWS=0`), Config pack r27win + 5-shape overrides, E4 batch-sharded sampling, seq 4, C09 DCP FI AG/RS selective routing, r31panel-v2 panel port robustness, r30warm startup warmup, C11 WMMA paged prefill, C4 Direct DCP, NVFP4 KV (r33dcdc3), DF2 dflash n7 (r33df3), DF2 panel nine-tier (row 170), NVFP4 KV prefill window gate (`SM75_NVFP4_MAX_LOCAL=8192`, 65536 prefill +17%; rows 174/177/178 production), r33df5 platform upgrade (DSH 0.3.0-rc.4 / SQL benchmark d580 / hermes verifier pin d10a544c / DSH local plugins standard install; rows 177/178 production), r33df6 platform fixes (SQL page `reasoning_effort` options aligned to the Qwen4 value set, console same-origin proxy fixing browser CORS, row arg `--reasoning-effort-map`; row 178 production).
- **Negative / not adopted**: W=1 (under DCP4), r29wlim length gate (FP8 window length-gate variant), C13 W=1 per-span decoupling, C23 HC fusion M>32, C24 FI_AGRS fallback majority, C14 EP-group MoE comm probe, C15 logits all-gather 8c, C19 NCCL large-packet knobs (4 arms), C21 PLX topology / hier2 AG/RS, D2 interleave 64→32, C4-512 mixed budget, PARAM MAX_SEQ 40960, C05 NCCL_ALGO=Tree, C2a batch 8192→9216, C2b threshold 2560, Disable HC-SP, Drop EP (TP8 without EP), LL128, C20 prefill comm-compute overlap, C17/C18 tier 16384 8c anomaly, C06 Direct DCP original, SELPG selected-pages, C01 prefix-cache-eviction, C03 mixed budget 2048, C04 fused_fragments (early eval), NVFP4 weights line (r34nvfp4), C26 FP8 MoE humming (single-way decode +6.3%).
- **Candidates / unverified**: C09b decode WMMA, C3/C5 decode WMMA + fused_fragments, NVFP4 weights line remaining, C22 greedy first-round flip.

> Attribution: QSA algorithm and weights come from the model checkpoint, runtime implementation is upstream vLLM 0.35 native; this repo customizes the `docker/gpustack/` build chain, the gated package and thin adaptation layers.

## A glimpse of the platform forms

One image, several roles inside GPUStack (live screenshots: 8×T10 + GPUStack v2.3.1 + this repo's panel workbench):

**Performance monitor** — real-time 8-GPU status: P8 at idle (645/405 MHz, ~10 W per card), back to P0 on request

![Performance monitor](assets/panel-monitor.png)

**Quick chat** — single-stream interaction measured at **90.9 tok/s** average generation (0.53 s to first response)

![Quick chat](assets/panel-chat.png)

**DSH workbench** — a model-driven agent workbench (DSH 0.3.0-rc.4; plugins / skills / sandbox, running on Qwen4-35B-A3B-FP8)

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

Starts from the official `vllm/vllm-openai:v0.35.0` base (the build script pins the parent image Id and fails closed), layers the upstream VLLM-SM75 v0.1.7 build inputs (`docker/vllm-main-sm75/`, `docker/vllm-sm75-beta7/`, verbatim), TP8 geometry gates, HC fusion, engine-lite and the gated package; steps 10b–10p layer in the build-time optimization thin layers in order (runtime optimization gate pack / config pack bind / E4 batch-sharded sampling / FP8 window DCP gate / C09 DCP FI AG/RS / panel ports from env / r30warm startup warmup / C11 WMMA prefill / decode WMMA + fused_fragments / C4 Direct DCP / NVFP4 KV unlock + MAX_LOCAL gate / DFlash2 deep adaptation + interleave attribute) — all env-gated, default-off or enabled by configuration, and individually revertible; the panel layer is part of the same image (console / DSH 0.3.0-rc.4 workbench / BenchLocal verifiers / LMCache management). **Terminal image = official base + at most 2 COPY layers.**

```bash
git clone https://github.com/lichangfeng-1/vllm-sm75-gpustack-backend.git
cd vllm-sm75-gpustack-backend
# Place the two required offline build items per docker/gpustack/vendor/README.md and verify their sha256
python3 docker/gpustack/build-gpustack.py --context /tmp/sm75-ctx  # stage the whitelisted context only (with COPY-source assertions)
python3 docker/gpustack/build-gpustack.py --iidfile build.iid      # stage → build → post-build gates
# or produce a final tag: --tag vllm-sm75-gpustack:v0.1.7-cn-r33df6
# (script default TAG is vllm-sm75-gpustack:v0.1.7-cn-r33df4; pass --tag for the final image)
```

Success markers: `GATE_SUMMARY fails=0` and `BUILT sha256:…` at the tail of the log.

BenchLocal verifier runtime layer: `docker/gpustack/Dockerfile.bench` builds on the main image (`--build-arg BASE_TAG=vllm-sm75-gpustack:v0.1.7-cn-r33df6`; the Dockerfile's default ARG is `r33df5`; the built-and-archived verifier image is `vllm-sm75-gpustack:v0.1.7-cn-r33df5-bench`, `sha256:41b9efe59545…`) adding the Go / Rust / Chrome / hermes verifier runtime, producing the CPU-only `vllm-sm75-gpustack:v0.1.7-cn-r33df6-bench`; the build context needs only `benchlocal-verifiers/`, `benchlocal-entrypoint.py`, `Dockerfile.bench`.

**External sources are fetched by you** (not shipped): the base image `vllm/vllm-openai:v0.35.0` (36.4 GB) and the node image (pulled during the build); see `docker/gpustack/vendor/README.md` for how to obtain and verify the two offline build items (the harness 0.3.0-rc.4 package ships as the `vendor-harness-0.3.0-rc.4.tar.gz` asset of the `pkg-v1.20` Release; the duckdb wheel comes from PyPI).

> Network note: the node image defaults to a China mirror (`docker.m.daocloud.io`); **outside mainland China** override it with `--build-arg NODE_IMAGE=docker.io/library/node@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54` (the digest is pinned in the recipe, so the content is identical).

Post-build gates (automatic): in-image self-checks (upstream chain seal, SM75 extension cubins, panel and sidecar present), `SM75_VERSION` echo, appended layers ≤2, image size ≤40 GB, pinned parent Id.

## Register the backend version in GPUStack

Run server / worker with the official `quay.io/gpustack/gpustack:v2.3.1` image (server control plane on :8180, workers with GPUs). When registering the custom backend version, fill in:

- **Version name**: `sm75-qwen4-v017cn-r33df6-custom` (numeric form plus the `-custom` suffix tells the platform the image has no Ray)
- **Image**: `vllm-sm75-gpustack:v0.1.7-cn-r33df6` (or your built tag)
- **Entrypoint override**: `python3 /opt/vllm-sm75/panel-sidecar.py python3 -m vllm.entrypoints.cli.main serve` (behaves like leaving it empty when the panel switch is off)
- **Framework**: CUDA

Per-field rationale: see [gpustack/backend-version-card-v1.md](gpustack/backend-version-card-v1.md).

## Deploy a model

Paste whole blocks into the model row's "Backend parameters" and "Environment variables":

- Parameters: `gpustack/args-paste-v1.txt` (30 lines; Qwen4-35B-A3B-FP8 · 8×T10 · TP8+EP8+DCP4 · NVFP4 KV · DFlash2 n7 speculation · 1M context, live configuration with deployment-specific addresses/ports/names removed). One item per line; no spaces or tabs inside a line; values use the `=` form, JSON values must be `--flag={…}` with the brace glued to the equals sign. The last line `--speculative-config` is the DF2 speculation contract value (point the draft model absolute path at your disk location). Production row 178 additionally carries `--reasoning-effort-map={"max":"xhigh","medium":"high"}` (compatibility mapping for legacy `max` / `medium` reasoning levels; the new SQL page and workbench send `xhigh` / `high` / `low` directly or take the OFF path, so it is optional — if you add it by hand, update the 30-line contract and constant table in `gpustack/lint-paste-v1.sh` together, or the guard fails).
- Environment variables: `gpustack/env-paste-v1.txt` (70 lines, panel keys and the `SM75_NVFP4_MAX_LOCAL=8192` prefill window gate included). **`GPUSTACK_MODEL_VRAM_CLAIM` / `GPUSTACK_MODEL_RAM_CLAIM` are mandatory** — without them the platform estimates an oversized demand and the model stays queued with no error shown; recompute both on your hardware.
- Adjustments: `--max-model-len` / `--gpu-memory-utilization` per your VRAM and context needs; `--engram-config` `cpu_offload` needs a ~251 GiB host-RAM budget; DCP4 (`--decode-context-parallel-size=4`) is the 8-card long-context aggregation configuration (`tp % dcp == 0`); to turn DF2 speculation off drop the `--speculative-config` line and set `VLLM_SPEC_DECODE` / `VLLM_SM75_QWEN4_DFLASH` to 0; to run without the panel set `SM75_PANEL_AUTOSTART=0` and drop the `SM75_*CONSOLE*` / `SM75_EXTENSIONS` group; point `FIRECRAWL_URL` / `MINERU_URL` at your own search/parse services (leave empty if unused).
- Engine flags that follow upstream semantics (`--max-num-batched-tokens`, `--compilation-config`, …) are documented by upstream vLLM 0.35; the authoritative source for this repo's own switches is `docker/gpustack/engine/apply_*.py` and `docker/gpustack/payload/vllm_sm75/README.md`.

After editing a paste block, run `bash gpustack/lint-paste-v1.sh` for the structural guard (line form / key uniqueness / line counts / trailing-arg exclusion / ordered constant-table gates).

## 4-card (4×T10, TP4) start path (preserved compatibility path)

For 4× Tesla T10 16GB (SM75). This repo's measured primary configuration is 8×T10 (TP8 + EP8 + DCP4, see above). TP4 + DCP2 is the upstream VLLM-SM75 4-card recipe, kept here as a compatibility path. The values below come from the upstream 4-card config card shipped in this repo (`docker/vllm-sm75-beta7/profiles/qwen4-35b-a3b-fp8-tp4-dflash2-256k.json`) and the upstream VLLM-SM75 v0.1.8 launch script (`docker/v0.1.8/run.sh`, **not shipped in this repo**, available with the upstream release); **this repo's image has been tested on 4×T10** (2026-12-19, direct `docker run`; ~2 min to serve, `/v1/models`, short-request smoke and 1c/4c nine tiers all passed; readings in the Notes section below). The 8-card paste blocks (`gpustack/args-paste-v1.txt` / `gpustack/env-paste-v1.txt`) are the 8-card final-state blocks (args 30 lines / env 70 lines; production row 178 additionally carries one `--reasoning-effort-map` compatibility line, see above); the two TP4 blocks are the 2026-12-19 4-card measured blocks (args 28 lines / env 53 lines) — the two sets are independent.

### Model-row parameters (change only these in the 8-card block)

Ready-made TP4 blocks ship in this repo: `gpustack/args-paste-tp4-v1.txt` (28 lines) and `gpustack/env-paste-tp4-v1.txt` (53 lines); the table below lists exactly how they differ from the 8-card blocks. `bash gpustack/lint-paste-v1.sh` now validates all four blocks (8-card and TP4; `--env`/`--args` still override the 8-card fixtures only) — run it after editing any block.

| Field | 8-card block (r33df6 final) | For TP4 use | Basis |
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
- Guard: `gpustack/lint-paste-v1.sh` now validates the two 8-card blocks (env 70 lines, args 30 lines) and the two TP4 blocks (env 53 lines, args 28 lines) by default, each against its own ordered constant table; the TP4 args block also has a value gate (TP=4, DCP=2, seqs=4, batch=4096, threshold=1920, util=0.91, max-model-len=262144, no EP). A block and the guard table must be changed together — changing only one always fails.

### Direct `docker run` (debugging)

The image `ENTRYPOINT` already carries `panel-sidecar.py … serve`, so pass the model path and flags directly after the image name (do not repeat `python3 -m vllm.entrypoints.cli.main serve`):

```bash
docker run --rm -d --name vllm-qwen4-tp4 \
  --gpus '"device=0,1,2,3"' --shm-size 32g -p 127.0.0.1:8000:8000 \
  -e VLLM_SM75_OPT=auto \
  -e SM75_FOUR_WAY_PREFILL=1 -e SM75_FP8_WINDOWS=1 \
  -e VLLM_SM75_QSA_FLASHINFER_PREFILL=1 \
  -e NCCL_P2P_LEVEL=SYS -e NCCL_IB_DISABLE=1 -e NCCL_P2P_DISABLE=0 \
  vllm-sm75-gpustack:v0.1.7-cn-r33df6 \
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

All inference capability comes from upstream projects (vLLM, [VLLM-SM75](https://github.com/fishensw/VLLM-SM75), FlashInfer, etc.); this repo only adapts and packages. Upstream files stay verbatim and their license headers are preserved. See [NOTICE](NOTICE) and [LICENSE](LICENSE).