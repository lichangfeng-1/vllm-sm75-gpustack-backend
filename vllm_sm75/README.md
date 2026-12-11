# vllm_sm75 — SM75 (Turing) 可选优化包

门控优化包：只新增文件、不覆盖上游 vLLM 文件。全部默认关时与基线镜像行为一致
（`VLLM_SM75_OPT=0` 一行子模块都不加载）；`VLLM_SM75_OPT=auto` 只开已验证项。

## 门控顺序（严格短路）

```
compute capability == (7, 5)
  → VLLM_SM75_OPT ∈ {auto, 0, 1}
    → 逐项 VLLM_SM75_<ITEM> ∈ {auto, 0, 1}
      → 启动参数（优先级最高）
```

- 非法 `VLLM_SM75_OPT` 值按 `0` 处理（失败关闭）。
- CC 判定是延迟的：`install()` 在 `import vllm` 期间触发，那时 CUDA 可能未初始化。
- 每项默认 **off**；只有通过数值/logprob/同尺 A/B 验收的项才会进入 `registry.AUTO_ENABLED`。
  门控只在 `registry.py` 一处，item 模块内不得再读自己的开关。

## 生效项（`manifest.json` 是唯一真源）

| 项 | 状态 | 说明 |
|---|---|---|
| `gemv_m1` | verified / auto | M=1 逐形状 Triton GEMV，解码侧小幅增益 |
| `gdn_tc` | verified / auto | 张量核 GDN chunk 预填；**需 `--gdn-prefill-backend=triton` 才生效**。本仓 0.34 线默认粘贴块用 `--gdn-prefill-backend=flashqla_sm75`，故默认不触发该项 |

其余登记项（判负留档／只测量探针／上游已融合）见 `manifest.json`，均不会在 `auto` 下加载。

## 加一个优化项

1. 新建 `vllm_sm75/<name>.py`，暴露 `install()`（注册 hook / 替换 dispatch，不改上游文件）。
2. 在 `manifest.json` 的 `items` 登记（`status`：`implemented_pending_gate` → `verified` / `rejected` / `probe`）。
3. 过验收后填 `l4_gain_pct`，再决定是否加入 `auto_enabled`；
   `verified` 但增益不足阈值的项不得进 `auto`（L1 测试会拦）。
4. 安装器失败要降级不要 500：`install()` 里的第三方编译/自检失败必须回退原生实现。

## 设计约束

- 只新增、不覆盖镜像里已有文件；全关等价基线；每项独立开关、独立回退。
- 不做精度换速度：量化/8-bit 集合通信/MTP 不在本包范围内。