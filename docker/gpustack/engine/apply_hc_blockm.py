#!/usr/bin/env python3
"""r24bkm: HC fusion BLOCK_M kernels (W reuse across m; env-gated).

Patches two installed vllm files (pure insert of new kernels/helpers plus a
gated dispatch in the two launchers; the original kernels are untouched):

* vllm/models/qwen4_exp/nvidia/hc_fusion.py
  - adds _blockm_size(): gate helper for VLLM_SM75_HC_FUSION_BM /
    VLLM_SM75_HC_FUSION_BM_SIZE.
  - adds _down_silu_kernel_bm: one CTA reads its W row once and loops BM m
    rows serially; each m reduces a (1,BK) block exactly like
    _down_silu_kernel, so outputs are bit-identical (torch.equal).
  - down_silu() dispatches to it only when the gate is on and M >= 2.
* vllm/models/qwen4_exp/nvidia/hc_up_fusion.py
  - adds _up_mix_kernel_bm: m-outer loop that replays the _up_mix body per m
    row (the per-m W reload hits the CTA's L1; DRAM still reads W once per
    CTA), so the dataflow and reduction tree are statement-for-statement
    identical to _up_mix and outputs are bit-identical (torch.equal).
    (An earlier stream-outer reusing-W form drifted 1-3 elements by 1 ulp at
    M>=4 through layout propagation; see r24bkm variant experiment.)
  - up_mix() dispatches likewise.

Gates (all required, else the original Triton path runs unchanged):
* VLLM_SM75_HC_FUSION=1 (existing channel gate) and the HC fusion gates.
* VLLM_SM75_HC_FUSION_BM: unset/"0" = off (default). Any other value =
  on (row 108 sets "4" for intent; the effective size comes from
  VLLM_SM75_HC_FUSION_BM_SIZE, default 4, clamped to 2..8 and <= M).
* M >= 2 (M == 1 has no reuse room and always uses the original kernels,
  gate or not).

Usage: python3 apply_hc_blockm.py <site_packages_dir>
"""
import hashlib
import py_compile
import sys
from pathlib import Path

MARKER = "HC_BLOCKM_PATCH_APPLIED"

DOWN_OLD_INSERT = '''\
    tl.store(Y + m * N + rows, tl.where(rows < R, activated, rounded), rows < N)


def _linear_is_unquantized(layer, layer_type):
'''

DOWN_NEW_INSERT = '''\
    tl.store(Y + m * N + rows, tl.where(rows < R, activated, rounded), rows < N)


# HC_BLOCKM_PATCH_APPLIED
def _blockm_size(m):
    """BLOCK_M 批量变体（W 跨 m 复用）的有效 BM；0＝关（走原 kernel）。

    VLLM_SM75_HC_FUSION_BM 门：缺省/0 关（行内用 =4 表意，任何非 0 值开启）；
    VLLM_SM75_HC_FUSION_BM_SIZE 尺寸：缺省 4、夹取 2-8；BM 不超过 M；
    M<2 无复用空间，无论门控一律回原路径。
    """
    gate = os.environ.get("VLLM_SM75_HC_FUSION_BM", "0")
    if gate in ("", "0"):
        return 0
    if m < 2:
        return 0
    try:
        size = int(os.environ.get("VLLM_SM75_HC_FUSION_BM_SIZE", "4"))
    except ValueError:
        size = 4
    return min(max(size, 2), 8, m)


@triton.jit
def _down_silu_kernel_bm(
    X, W, Y, M, N: tl.constexpr, K: tl.constexpr, HC: tl.constexpr,
    R: tl.constexpr, BK: tl.constexpr, BM: tl.constexpr,
):
    # W 行只读一次，CTA 内 BM 个 m 串行复用；每 m 的归约形状 (1,BK) 与原
    # kernel 相同 ⇒ 逐位等价（bit-exact）。
    rows = tl.program_id(0) + tl.arange(0, 1)
    m0 = tl.program_id(1) * BM
    cols = tl.arange(0, BK)
    w = tl.load(
        W + rows[:, None] * K + cols[None, :],
        (rows[:, None] < N) & (cols[None, :] < K), 0,
    ).to(tl.float32)
    for j in tl.static_range(BM):
        m = m0 + j
        x = tl.load(X + m * K + cols, (cols < K) & (m < M), 0).to(tl.float32)
        values = tl.sum(w * x[None, :], axis=1)
        rounded = values.to(tl.float16).to(tl.float32)
        scaled = rounded / HC
        activated = scaled * tl.sigmoid(scaled)
        tl.store(
            Y + m * N + rows,
            tl.where(rows < R, activated, rounded),
            (rows < N) & (m < M),
        )


def _linear_is_unquantized(layer, layer_type):
'''

DOWN_OLD_LAUNCH = '''\
    output = x.new_empty((m, n))
    _down_silu_kernel[(n, m)](
        x, weight, output, n, k, hc_count, lowrank, _next_pow2(k), num_warps=8,
    )
'''

DOWN_NEW_LAUNCH = '''\
    output = x.new_empty((m, n))
    bm = _blockm_size(m)
    if bm:
        _down_silu_kernel_bm[(n, (m + bm - 1) // bm)](
            x, weight, output, m, n, k, hc_count, lowrank, _next_pow2(k), bm,
            num_warps=8,
        )
    else:
        _down_silu_kernel[(n, m)](
            x, weight, output, n, k, hc_count, lowrank, _next_pow2(k), num_warps=8,
        )
'''

DOWN_OLD_LOG = '''\
    if (n, m) not in _seen:
        _seen.add((n, m))
        print(f"SM75_HC_FUSED_DOWN_ACTIVE N={n} K={k} R={lowrank} M={m}", flush=True)
'''

DOWN_NEW_LOG = '''\
    if (n, m, bm) not in _seen:
        _seen.add((n, m, bm))
        print(
            f"SM75_HC_FUSED_DOWN_ACTIVE N={n} K={k} R={lowrank} M={m} BM={bm}",
            flush=True,
        )
'''

UP_OLD_IMPORT = '''\
import triton.language as tl

_logged = set()
'''

UP_NEW_IMPORT = '''\
import triton.language as tl

from .hc_fusion import _blockm_size  # HC_BLOCKM_PATCH_APPLIED

_logged = set()
'''

UP_OLD_INSERT = '''\
    tl.store(OUT + m * H + rows, result / C)


@torch.library.custom_op("sm75_hc::up_mix", mutates_args=())
'''

UP_NEW_INSERT = '''\
    tl.store(OUT + m * H + rows, result / C)


# HC_BLOCKM_PATCH_APPLIED
@triton.jit
def _up_mix_kernel_bm(
    X, W, NORM, OUT, M, ROWS: tl.constexpr, H: tl.constexpr, R: tl.constexpr,
    C: tl.constexpr, BR: tl.constexpr, BM: tl.constexpr,
):
    # m 外层、逐 j 复刻 _up_mix 体内核：每 j 的 W 重读命中 CTA 的 L1（DRAM
    # 仍每 CTA 一读），数据流与归约树和原 kernel 逐语句同构 ⇒ 逐位等价。
    # （r24bkm 归因：stream 外层 + where 选取累加的 U0 形态因布局传播令门
    # 归约树漂移，M>=4 出现 1-3 元素 1 ulp；本形态实测 diff=0。）
    rows = tl.program_id(0) * ROWS + tl.arange(0, ROWS)
    m0 = tl.program_id(1) * BM
    cols = tl.arange(0, BR)
    for j in tl.static_range(BM):
        m = m0 + j
        mc = tl.minimum(m, M - 1)
        x = tl.load(X + mc * R + cols, cols < R, 0).to(tl.float32)
        result = tl.full((ROWS,), 0, tl.float32)
        for stream in tl.static_range(C):
            index = stream * H + rows
            weight = tl.load(
                W + index[:, None] * R + cols[None, :],
                cols[None, :] < R, 0,
            ).to(tl.float32)
            gate = tl.sum(weight * x[None, :], axis=1).to(tl.float16).to(tl.float32)
            norm = tl.load(NORM + mc * (C * H) + index).to(tl.float32)
            result += tl.sigmoid(gate) * norm
        tl.store(OUT + m * H + rows, result / C, m < M)


@torch.library.custom_op("sm75_hc::up_mix", mutates_args=())
'''

UP_OLD_LAUNCH = '''\
    output = norm.new_empty((m, hidden))
    _up_mix[(hidden // _ROWS, m)](
        x, weight, norm, output, _ROWS, hidden, lowrank, hc_count,
        triton.next_power_of_2(lowrank), num_warps=4,
    )
'''

UP_NEW_LAUNCH = '''\
    output = norm.new_empty((m, hidden))
    bm = _blockm_size(m)
    if bm:
        _up_mix_kernel_bm[(hidden // _ROWS, (m + bm - 1) // bm)](
            x, weight, norm, output, m, _ROWS, hidden, lowrank, hc_count,
            triton.next_power_of_2(lowrank), bm, num_warps=4,
        )
    else:
        _up_mix[(hidden // _ROWS, m)](
            x, weight, norm, output, _ROWS, hidden, lowrank, hc_count,
            triton.next_power_of_2(lowrank), num_warps=4,
        )
'''

UP_OLD_LOG = '''\
    if m not in _logged:
        _logged.add(m)
        print(
            "SM75_HC_FUSED_UP_ACTIVE N=%d K=%d H=%d M=%d"
            % (hc_count * hidden, lowrank, hidden, m),
            flush=True,
        )
'''

UP_NEW_LOG = '''\
    if (m, bm) not in _logged:
        _logged.add((m, bm))
        print(
            "SM75_HC_FUSED_UP_ACTIVE N=%d K=%d H=%d M=%d BM=%d"
            % (hc_count * hidden, lowrank, hidden, m, bm),
            flush=True,
        )
'''

EDITS = {
    "vllm/models/qwen4_exp/nvidia/hc_fusion.py": [
        ("down_bm_kernel", DOWN_OLD_INSERT, DOWN_NEW_INSERT),
        ("down_launch", DOWN_OLD_LAUNCH, DOWN_NEW_LAUNCH),
        ("down_log", DOWN_OLD_LOG, DOWN_NEW_LOG),
    ],
    "vllm/models/qwen4_exp/nvidia/hc_up_fusion.py": [
        ("up_import", UP_OLD_IMPORT, UP_NEW_IMPORT),
        ("up_bm_kernel", UP_OLD_INSERT, UP_NEW_INSERT),
        ("up_launch", UP_OLD_LAUNCH, UP_NEW_LAUNCH),
        ("up_log", UP_OLD_LOG, UP_NEW_LOG),
    ],
}


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_hc_blockm.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    for rel, items in EDITS.items():
        target = site / rel
        if not target.is_file():
            print("BKM_MISS %s" % rel)
            return 1
        text = target.read_text(encoding="utf-8")
        if MARKER in text:
            print("BKM_ALREADY file=%s sha256=%s" % (rel, sha256(target)))
            continue
        for name, old, new in items:
            hits = text.count(old)
            if hits != 1:
                print("BKM_EDIT_MISS file=%s marker=%s hits=%d" % (rel, name, hits))
                return 1
            text = text.replace(old, new)
            print("BKM_EDIT_OK file=%s marker=%s" % (rel, name))
        target.write_bytes(text.encode("utf-8"))
        try:
            py_compile.compile(str(target), doraise=True)
        except py_compile.PyCompileError as exc:
            print("BKM_PYCOMPILE_FAIL file=%s err=%s" % (rel, exc))
            return 1
        print("BKM_APPLIED file=%s marker=1 edits=%d sha256=%s"
              % (rel, len(items), sha256(target)))
    print("HC_BLOCKM_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
