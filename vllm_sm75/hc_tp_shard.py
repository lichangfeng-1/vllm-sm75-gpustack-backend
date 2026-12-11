"""HC 分片数学（纯函数，无副作用）。甲：up 按输出行切 N、down 按输入列切 K。"""
import torch

ANALYTIC_SAVING_B = 1139998720      # = 1087.1875 MiB = 1.0617 GiB（探针窗口2，8 卡逐位一致）
CLAIMABLE_GIB = ANALYTIC_SAVING_B / 1073741824.0
FULL_HC_B = 1302855680              # 完整份 1242.5 MiB
INCREMENT_BUDGET_MI = 182           # 实测增量（含分配器粒度），告警线
SAFETY_BOUND_MI = 502               # 硬停线
HEADROOM_MI = SAFETY_BOUND_MI - INCREMENT_BUDGET_MI   # 320

SPLIT_DIM = {
    "input_mix_weight_up": 0,
    "input_mix_weight_down_block_inject": 1,
    "input_mix_weight_down": 1,
}
FULL_SHAPES = {
    "input_mix_weight_up": (10240, 320),
    "input_mix_weight_down_block_inject": (336, 10240),
    "input_mix_weight_down": (320, 10240),
}
SHARD_SHAPES = {
    "input_mix_weight_up": (1280, 320),
    "input_mix_weight_down_block_inject": (336, 1280),
    "input_mix_weight_down": (320, 1280),
}


def _check(attr, w):
    if attr not in SPLIT_DIM:
        raise RuntimeError(f"hc_tp: unknown attr {attr}")
    if tuple(w.shape) != FULL_SHAPES[attr]:
        raise RuntimeError(
            f"hc_tp: {attr} shape {tuple(w.shape)} != census {FULL_SHAPES[attr]}"
        )


def slice_weight(w, attr, rank, tp):
    """取本 rank 的分片；**恰一次物化**（输出不得与输入共享 storage），不做第二次拷贝。

    ★修批（裁甲・flag-on 起服阻断根因）：`.contiguous()` 对「本已连续之切片」是**空操作**
      （返回自身视图・共享原 storage）。dim0 之行切片对连续 2D 张量恒连续⇒原实现下分片是视图
      ⇒全量权重未被释放⇒`hc_tp.shard_all` 之「full weights still held … refusing to serve」
      fail-closed 守卫正确拒起服。故此处补**storage 身份判定**：若 contiguous 后仍共享输入
      storage（即未拷贝），则补一次 clone——此时合计仍**恰一次物化**；dim1 列切片非连续，
      contiguous 已真拷贝⇒不触发补拷贝⇒亦恰一次。判据是「已物化」而非「无 clone 字样」。
    """
    _check(attr, w)
    dim = SPLIT_DIM[attr]
    if w.shape[dim] % tp != 0:
        raise RuntimeError(f"hc_tp: {attr} dim {dim} not divisible by {tp}")
    n = w.shape[dim] // tp
    if dim == 0:
        out = w[rank * n:(rank + 1) * n, :].contiguous()
    else:
        out = w[:, rank * n:(rank + 1) * n].contiguous()
    if out.untyped_storage().data_ptr() == w.untyped_storage().data_ptr():
        out = out.clone()
    if tuple(out.shape) != SHARD_SHAPES[attr]:
        raise RuntimeError(f"hc_tp: shard shape {tuple(out.shape)} != {SHARD_SHAPES[attr]}")
    return out


def slice_input(x, attr, rank, tp):
    """切 K 的 down 类须把输入沿最后一维切成本 rank 段；切 N 的 up 原样返回。"""
    if SPLIT_DIM[attr] == 0:
        return x
    k = FULL_SHAPES[attr][1]
    if x.shape[-1] != k:
        raise RuntimeError(f"hc_tp: input last dim {x.shape[-1]} != {k}")
    n = k // tp
    return x[..., rank * n:(rank + 1) * n]
