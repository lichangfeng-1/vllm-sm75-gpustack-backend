# vllm_sm75 — SM75 (Turing) 可选优化包

本包在 vLLM 0.35 的 SM75 链上以独立开关方式启用已验证优化项，默认全关时与基线镜像行为一致（`VLLM_SM75_OPT=0` 一行子模块都不加载）。

## 门控顺序（严格短路）

```
compute capability == (7, 5)
  → VLLM_SM75_OPT ∈ {auto, 0, 1}
    → 逐项 VLLM_SM75_<ITEM> ∈ {auto, 0, 1}
      → 启动参数（优先级最高）
```

- 非法 `VLLM_SM75_OPT` 值按 `0` 处理（失败关闭）。
- CC 判定是延迟的：`install()` 在 `import vllm` 期间触发，那时 CUDA 可能未初始化。
- 每项默认 **off**；只有通过数值、logprob 与同尺 A/B 门禁的项才会进入 `registry.AUTO_ENABLED`。门控只在 `registry.py` 一处，item 模块内不得再读自己的开关。

## 启用项（`manifest.json` 是唯一真源）

| 项 | 状态 | 说明 |
|---|---|---|
| `gemv_m1` | verified / auto | M=1 逐形状 Triton GEMV；解码吞吐有正收益（同尺 A/B 通过门禁） |
| `gdn_tc` | verified / auto | 张量核 GDN chunk 预填；**需 `--gdn-prefill-backend=triton`**；预填在 8K/32K/126K 档均有收益 |

其余登记项默认关闭；`manifest.json` 中 `status` 为 `already_fused_upstream` 的项永不加载，`implemented_pending_gate` 的项仅在显式开启对应 env 时按开关加载。

## 加一个优化项

1. 新建 `vllm_sm75/<name>.py`，暴露 `install()`（注册 hook / 替换 dispatch，不改上游文件）。
2. 在 `manifest.json` 的 `items` 登记（`status`：`implemented_pending_gate` → `verified`）。
3. 通过门禁后填 `l4_gain_pct`，再决定是否加入 `auto_enabled`。
4. 安装器失败要降级不要 500：`install()` 里的第三方编译/自检失败必须回退原生实现（`gdn_tc` 的 install 预检就是范例）。

## 配置包：`VLLM_SM75_CONFIG`

单个 env JSON 装整份优化配置，按启动模型自动选 profile（`config.py` + `profiles/*.json`）：

```
VLLM_SM75_CONFIG={"version":1,"profile":"auto"}
```

- `profile`: `"auto"`＝按 `model_type`（辅 `architectures`）× `tensor_parallel_size` 匹配 `profiles/<family>-tp<tp>.json`；`"off"`＝不套 profile；或显式 id。
- `profiles`: 可选内联覆盖；`overrides`: 扁平覆盖（未知键/类型错/`version≠1` → `ValueError("SM75_CONFIG_INVALID ...")` fail-fast）。
- 优先级：显式启动参数 > 逐项 env > `overrides` > profile > 内置默认；回填只 `setdefault`（已存在的 env 一律不动）。
- `VLLM_SM75_OPT=0`：总闸，强制受管开关 env 全 `0`，不解析 JSON、不 import `vllm_sm75.config`。
- 绑定：`vllm_sm75.bind(vllm_config)` 由构建期注入的 `sm75_config_hook` 在 worker / engine-core `/` `arg_utils.create_engine_config` 调 `load_general_plugins()` 之前触发；日志 `SM75_CONFIG_ACTIVE profile=... family=... tp=... source=... override_n=... pid=...`。
- 未设 `VLLM_SM75_CONFIG`：完全 no-op，行为与基线一致。

## FP8 预填窗口 DCP4 适配与 KV 门测试开关

- `SM75_FP8_WINDOWS=1` 的预填窗口路径门为「DCP2 或 DCP4」（构建期 post-seal 脚本 `engine/apply_fp8w_dcp4.py`：`qsa.py` 两处、`ops/qsa_prefill_sm75.py` 一处；NVFP4 专用 DCP2 门不动）。启动日志带一次性 `SM75_FP8_WINDOWS_ACTIVE`（builder / impl 各一行）供门禁 grep。
- `qwen4_exp-tp8.json` 的 `launch.decode_context_parallel_size` 为 `4`（与现役 DCP4 一致，`SM75_CONFIG_LAUNCH_DIFF` 不告警）；`params.gemv_m1_plans` 为 7 形状全表（`2176x2048`/`2048x64` 为 L2≠0 两形状，按既有裁定使用；`config.py` 内置默认仍为原 3 形状）。
- **测试专用开关**：`VLLM_SM75_SKIP_KV_MEMORY_CHECK=1` 时 `kv_cache_planning.py` 的 `_check_enough_kv_cache_memory` 在顶部打印一行 `SM75_KV_MEMORY_CHECK_SKIPPED ...` 并直接返回（跳过 KV 显存门）。默认不设＝行为不变；**最终配置必须保持门开启，并以启动日志确认无 `SM75_KV_MEMORY_CHECK_SKIPPED`**。

## 设计约束

- 只新增、不覆盖镜像里已有文件；全关等价基线；每项独立开关、独立回退。
- 不做精度换速度：量化/8-bit 集合通信/MTP 不在本包范围内。
