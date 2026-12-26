# SPDX-License-Identifier: Apache-2.0
"""SM75 warmup extension: dummy warmup for kernels missed by upstream warmup.

Covers the SM75 first-request JIT kernels that upstream does not warm:
  * _ple_conv_kernel            (prefill + decode)
  * _compress_qsa_groups_kernel (rows 16 / 1 / 17, reqs 1 / D16 / generic)
  * _relu_sum_heads             (via warmup_qsa_cublas_indexer)
  * _pack_qsa_local_mask        (packed + DCP-local layouts)
  * _update_committed_marker_cache_kernel / _thinking_budget_kernel
  * SM75 QSA FlashInfer FA2 DCP prefill path (first-use module load)

Env gates (all default "1"):
  VLLM_SM75_WARMUP_EXT            master switch
  VLLM_SM75_WARMUP_EXT_PLE        _ple_conv_kernel
  VLLM_SM75_WARMUP_EXT_QSA_COMPRESS  _compress_qsa_groups_kernel
  VLLM_SM75_WARMUP_EXT_PACK_MASK  _pack_qsa_local_mask
  VLLM_SM75_WARMUP_EXT_RELU_SUM   _relu_sum_heads / warmup_qsa_cublas_indexer
  VLLM_SM75_WARMUP_EXT_THINKING   _update_committed_marker_cache_kernel / _thinking_budget_kernel
  VLLM_SM75_WARMUP_EXT_FA2        SM75 QSA FlashInfer FA2 DCP prefill path

Every item is independent (`try/except Exception`), logs
`SM75WARMUP ext <name> OK/FAIL <sec>` and a summary line
`SM75 warmup ext: ok=... fail=... in ...s`. Dummy tensors are private
fresh allocations; real caches are only read for shape/stride templates.
"""
from __future__ import annotations

import os
import time

import torch

from vllm.logger import init_logger

logger = init_logger(__name__)


def _env_on(name: str, default: str = "1") -> bool:
    return os.environ.get(name, default) == "1"


def _iter_modules(worker):
    try:
        model = worker.get_model()
    except Exception:
        return
    for module in model.modules():
        yield module


def _find_ple_layer(worker):
    for module in _iter_modules(worker):
        if (
            hasattr(module, "hc_hidden_size")
            and hasattr(module, "conv1d")
            and hasattr(module, "conv_state_len")
            and hasattr(module, "conv_kernel_size")
            and hasattr(module, "short_conv_dilation")
        ):
            return module
    return None


def _find_qsa_indexer(worker):
    for module in _iter_modules(worker):
        if (
            hasattr(module, "raw_key_cache")
            and hasattr(module, "compressed_key_cache")
            and hasattr(module, "index_head_dim")
            and hasattr(module, "token_topk")
            and hasattr(module, "compress_ratio")
        ):
            return module
    return None


def _warm_ple(worker) -> None:
    from vllm.model_executor.layers.mamba.mamba_utils import (
        is_conv_state_dim_first,
    )
    from vllm.models.qwen4_exp.common.ops.ple import ple_conv

    device = worker.device
    layer = _find_ple_layer(worker)
    if layer is None:
        raise RuntimeError("no Qwen4ExpPLELayer found in model")

    channels = int(layer.hc_hidden_size)
    kernel_size = int(layer.conv_kernel_size)
    dilation = int(layer.short_conv_dilation)
    ngram_state_len = int(layer.conv_state_len)
    num_spec = int(getattr(layer, "num_spec_tokens", 0))
    conv_dtype = layer.conv1d.weight.dtype

    template = layer.kv_cache[0] if isinstance(layer.kv_cache, (tuple, list)) else layer.kv_cache
    if not is_conv_state_dim_first():
        template = template.transpose(-1, -2)
    capacity = ngram_state_len + num_spec
    if capacity > 0 and template.shape[-1] >= capacity:
        template = template[..., -capacity:]
    slots = min(int(template.shape[0]), 4)
    conv_state = torch.empty_strided(
        (slots, *template.shape[1:]),
        template.stride(),
        dtype=template.dtype,
        device=device,
    ).zero_()
    conv_weights = torch.zeros_like(
        layer.conv1d.weight.squeeze(1), dtype=conv_dtype
    )

    # prefill: T=16 one request. The runtime slices state_indices from the
    # metadata buffer: offset 0 is D16-aligned, an odd decode prefix is not.
    # Triton keys on pointer alignment, so warm both variants.
    prefill_tokens = 16
    x_p = torch.zeros((prefill_tokens, channels), dtype=conv_dtype, device=device)
    res_p = torch.zeros_like(x_p)
    qsl_p = torch.tensor([0, prefill_tokens], dtype=torch.int32, device=device)
    his_p = torch.zeros((1,), dtype=torch.bool, device=device)
    si_p = torch.zeros((1,), dtype=torch.int32, device=device)
    si_p_unaligned = torch.zeros((2,), dtype=torch.int32, device=device)[1:]
    for si in (si_p, si_p_unaligned):
        ple_conv(
            inputs=x_p,
            residual=res_p,
            conv_state=conv_state,
            conv_weights=conv_weights,
            state_indices=si,
            outer_residual=None,
            mode="prefill",
            dilation=dilation,
            query_start_loc=qsl_p,
            has_initial_states=his_p,
        )

    # decode: T=1 one request; warm both state_idx_ptr alignment variants.
    x_d = torch.zeros((1, channels), dtype=conv_dtype, device=device)
    res_d = torch.zeros_like(x_d)
    si_d = torch.zeros((1,), dtype=torch.int32, device=device)
    si_d_unaligned = torch.zeros((2,), dtype=torch.int32, device=device)[1:]
    his_d = torch.zeros((1,), dtype=torch.bool, device=device)
    for si in (si_d, si_d_unaligned):
        ple_conv(
            inputs=x_d,
            residual=res_d,
            conv_state=conv_state,
            conv_weights=conv_weights,
            state_indices=si,
            outer_residual=None,
            mode="decode",
            dilation=dilation,
            has_initial_states=his_d,
        )


def _warm_qsa_compress(worker) -> None:
    from vllm.models.qwen4_exp.nvidia.ops.qsa import (
        qsa_compress_groups_with_ratio,
    )

    device = worker.device
    layer = _find_qsa_indexer(worker)
    if layer is None:
        raise RuntimeError("no QSAIndexer found in model")

    raw_kv = layer.raw_key_cache.kv_cache
    if raw_kv is None or raw_kv.numel() == 0:
        raise RuntimeError("raw_key_cache is not bound")
    head_dim = int(layer.index_head_dim)
    ratio = int(layer.compress_ratio)
    rope_offset = int(getattr(layer.raw_key_cache, "rope_position_offset", head_dim))
    has_rope = layer.raw_key_cache.rope_position_cache is not None

    # Clone the real cache strides onto a small private buffer (never the
    # real cache) so pointer/stride specializations match the runtime.
    # num_compressor_state_blocks is specialized by value class (1 / D16 /
    # generic): keep the real block-count class without allocating the full
    # cache.
    n_blocks = int(raw_kv.shape[0])
    blocks = 1 if n_blocks == 1 else (16 if n_blocks % 16 == 0 else 17)
    full = torch.empty_strided(
        (blocks, *raw_kv.shape[1:]),
        raw_kv.stride(),
        dtype=raw_kv.dtype,
        device=device,
    )
    full.zero_()
    state_cache = full[..., :head_dim]
    rope_cache = full[..., rope_offset:].view(torch.int64) if has_rope else None
    cache_dtype = state_cache.dtype

    # num_rows / num_requests are plain (auto-specialized) ints: Triton keys
    # on three value classes (==1, %16==0, generic), so cover every reachable
    # (rows class, reqs class) pair: rows in {1, 16, 17} x reqs in
    # {1, 16, 4, 3}. The 4c batch hits reqs=4 (generic), which the original
    # reqs {1, 16} pairs missed.
    for rows, reqs in (
        (16, 16),
        (1, 1),
        (17, 16),
        (16, 1),
        (17, 1),
        (16, 4),
        (17, 4),
        (1, 4),
        (16, 3),
        (17, 3),
    ):
        base = rows // reqs
        rem = rows % reqs
        counts = [base + (1 if i < rem else 0) for i in range(reqs)]
        qsl = [0]
        token_to_req = []
        for i, c in enumerate(counts):
            qsl.append(qsl[-1] + c)
            token_to_req.extend([i] * c)
        raw_keys = torch.zeros((rows, 1, head_dim), dtype=cache_dtype, device=device)
        # Runtime canonical_qsa_rope_positions: [3, rows].T.unsqueeze(1)
        # -> stride(0)=1, stride(2)=rows (row-major [rows,1,3] is wrong).
        raw_positions = torch.zeros((3, rows), dtype=torch.int64, device=device)
        raw_positions = raw_positions.transpose(0, 1).unsqueeze(1)
        block_table = torch.zeros((reqs, 1), dtype=torch.int32, device=device)
        token_to_req_t = torch.tensor(token_to_req, dtype=torch.int32, device=device)
        qsl_t = torch.tensor(qsl, dtype=torch.int32, device=device)
        logical_positions = torch.zeros((rows,), dtype=torch.int64, device=device)
        compressed_slots = torch.zeros((rows,), dtype=torch.int64, device=device)
        qsa_compress_groups_with_ratio(
            raw_keys,
            raw_positions,
            state_cache,
            block_table,
            token_to_req_t,
            qsl_t,
            logical_positions,
            compressed_slots,
            ratio,
            rope_cache,
        )

    # W4j: runtime raw_positions can carry a source row stride N not a
    # multiple of 16 (plain) while rows is D16 (16-multiple). The loop above
    # always builds stride(2) == rows: rows=16 -> stride D16, rows=17 ->
    # rows plain, so the plain-stride x rows-D16 pair was never warmed
    # (W4i verbose key: stride_raw_positions_dim generic + num_rows D16).
    # Warm rows=16, reqs=1 with a width-17 backing buffer -> stride(2)=17.
    rows, reqs = 16, 1
    raw_keys = torch.zeros((rows, 1, head_dim), dtype=cache_dtype, device=device)
    raw_positions = torch.zeros(
        (3, rows + 1), dtype=torch.int64, device=device
    )[:, :rows].transpose(0, 1).unsqueeze(1)
    block_table = torch.zeros((reqs, 1), dtype=torch.int32, device=device)
    token_to_req_t = torch.zeros((rows,), dtype=torch.int32, device=device)
    qsl_t = torch.tensor([0, rows], dtype=torch.int32, device=device)
    logical_positions = torch.zeros((rows,), dtype=torch.int64, device=device)
    compressed_slots = torch.zeros((rows,), dtype=torch.int64, device=device)
    qsa_compress_groups_with_ratio(
        raw_keys,
        raw_positions,
        state_cache,
        block_table,
        token_to_req_t,
        qsl_t,
        logical_positions,
        compressed_slots,
        ratio,
        rope_cache,
    )


def _warm_pack_mask(worker) -> None:
    if os.environ.get("VLLM_SM75_QSA_FLASHINFER_PREFILL", "1") != "1":
        logger.info("SM75WARMUP ext pack_mask skipped (FLASHINFER_PREFILL off)")
        return
    from vllm.models.qwen4_exp.nvidia.ops.qsa_sm75_flashinfer_prefill import (
        pack_qsa_local_mask,
    )

    device = worker.device
    layer = _find_qsa_indexer(worker)
    if layer is None:
        raise RuntimeError("no QSAIndexer found in model")

    selection_width = int(layer.token_topk) + int(layer.compress_ratio) - 1
    packed_width = selection_width + 1
    rows = 128
    local_seq = 128

    # non-DCP: packed_indices[:, :-1] (row stride packed_width) + trailing
    # column view for counts (offset, possibly unaligned).
    packed = torch.zeros((rows, packed_width), dtype=torch.int32, device=device)
    pack_qsa_local_mask(packed[:, :-1], packed[:, -1], local_seq)

    # DCP: contiguous local indices + contiguous counts.
    local_indices = torch.zeros((rows, selection_width), dtype=torch.int32, device=device)
    local_counts = torch.zeros((rows,), dtype=torch.int32, device=device)
    pack_qsa_local_mask(local_indices, local_counts, local_seq)


def _warm_relu_sum(worker) -> None:
    if os.environ.get("VLLM_SM75_QSA_CUBLAS_INDEXER", "1") != "1":
        logger.info("SM75WARMUP ext relu_sum skipped (CUBLAS_INDEXER off)")
        return
    from vllm.models.qwen4_exp.nvidia.ops.qsa_indexer_cublas import (
        warmup_qsa_cublas_indexer,
    )

    layer = _find_qsa_indexer(worker)
    page_size = None
    if layer is not None:
        cache = layer.compressed_key_cache.kv_cache
        if cache is not None and cache.numel() > 0:
            page_size = int(cache.shape[1])
    if page_size is None or page_size <= 0:
        page_size = int(worker.vllm_config.cache_config.block_size)
    # Usage-side gate defaults to "1"; the helper's own gate defaults to "0".
    # Align the helper with the effective usage-side value for this call.
    if "VLLM_SM75_QSA_CUBLAS_INDEXER" not in os.environ:
        os.environ["VLLM_SM75_QSA_CUBLAS_INDEXER"] = "1"
    warmed = warmup_qsa_cublas_indexer(worker.device, page_size=page_size)
    if not warmed:
        raise RuntimeError(
            "warmup_qsa_cublas_indexer returned False (gate/platform mismatch)"
        )


def _find_qsa_attn(worker):
    for module in _iter_modules(worker):
        if (
            hasattr(module, "impl")
            and hasattr(module, "kv_cache")
            and hasattr(module, "num_heads")
            and hasattr(module, "head_dim")
            and hasattr(module, "indexer")
        ):
            return module
    return None


def _warm_thinking_budget(worker) -> None:
    from vllm.v1.worker.gpu.sample.thinking_budget import apply_thinking_budget

    vc = worker.vllm_config
    rc = getattr(vc, "reasoning_config", None)
    if rc is None or not getattr(rc, "enabled", False):
        logger.info("SM75WARMUP ext thinking skipped (reasoning_config disabled)")
        return
    s_ids = list(rc.reasoning_start_token_ids or [])
    ne_ids = list(rc.natural_reasoning_end_token_ids or [])
    e_ids = list(rc.reasoning_end_token_ids or [])
    if not (s_ids and ne_ids and e_ids):
        logger.info("SM75WARMUP ext thinking skipped (empty marker token ids)")
        return

    device = worker.device
    vocab = int(vc.model_config.get_vocab_size())
    runner = getattr(worker, "model_runner", None)
    max_model_len = int(
        getattr(runner, "max_model_len", 0) or vc.model_config.max_model_len
    )
    rs = getattr(runner, "req_states", None)
    at = getattr(rs, "all_token_ids", None)
    gpu_at = getattr(at, "gpu", None)
    stride = int(gpu_at.stride(0)) if gpu_at is not None else max_model_len

    n = 1
    logits = torch.zeros((n, vocab), dtype=torch.float32, device=device)
    req_ids = torch.zeros((1,), dtype=torch.int64, device=device)
    exp_map = torch.zeros((n,), dtype=torch.int64, device=device)
    budget = torch.full((1,), -1, dtype=torch.int32, device=device)
    all_tok = torch.zeros((1, stride), dtype=torch.int32, device=device)
    total_len = torch.zeros((1,), dtype=torch.int32, device=device)
    input_ids = torch.zeros((n,), dtype=torch.int32, device=device)
    local_pos = torch.zeros((n,), dtype=torch.int32, device=device)
    c_start = torch.full((1,), -1, dtype=torch.int32, device=device)
    c_end = torch.full((1,), -1, dtype=torch.int32, device=device)
    c_scan = torch.zeros((1,), dtype=torch.int32, device=device)
    start_t = torch.tensor(s_ids, dtype=torch.int32, device=device)
    nat_end_t = torch.tensor(ne_ids, dtype=torch.int32, device=device)
    end_t = torch.tensor(e_ids, dtype=torch.int32, device=device)

    apply_thinking_budget(
        logits,
        req_ids,
        exp_map,
        budget,
        all_tok,
        total_len,
        input_ids,
        local_pos,
        c_start,
        c_end,
        c_scan,
        start_t,
        nat_end_t,
        end_t,
    )
    logger.info(
        "SM75WARMUP ext thinking warmed (vocab=%d stride=%d start=%d ne=%d end=%d)",
        vocab,
        stride,
        len(s_ids),
        len(ne_ids),
        len(e_ids),
    )


def _warm_fa2_prefill(worker) -> None:
    if os.environ.get("VLLM_SM75_QSA_FLASHINFER_PREFILL", "1") != "1":
        logger.info("SM75WARMUP ext fa2_prefill skipped (FLASHINFER_PREFILL off)")
        return
    from vllm.models.qwen4_exp.nvidia.ops.qsa_sm75_flashinfer_prefill import (
        try_run_sm75_flashinfer_prefill_dcp,
    )

    device = worker.device
    attn = _find_qsa_attn(worker)
    indexer = _find_qsa_indexer(worker)
    if attn is None or indexer is None:
        raise RuntimeError("no Qwen4ExpQSAAttention / QSAIndexer found in model")
    impl = attn.impl
    dcp_world = int(getattr(impl, "dcp_world_size", 1))
    if dcp_world <= 1:
        logger.info("SM75WARMUP ext fa2_prefill skipped (dcp_world_size=%d)", dcp_world)
        return
    if bool(getattr(impl, "nvfp4", False)) or bool(
        getattr(impl, "fp8_windows", False)
    ):
        logger.info("SM75WARMUP ext fa2_prefill skipped (nvfp4/fp8_windows path)")
        return

    # Read-only template: real main K/V cache give shape tail and dtype.
    storage_dim = int(impl.storage_dim)
    real_kc, real_vc = attn.kv_cache.transpose(1, 2).split(storage_dim, dim=-1)
    if real_kc.shape[2:] != (1, 256) or real_kc.dtype not in (
        torch.float16,
        torch.uint8,
    ):
        raise RuntimeError(
            "unexpected QSA main cache layout %s %s"
            % (tuple(real_kc.shape), real_kc.dtype)
        )
    page_size = int(real_kc.shape[1])
    interleave = int(getattr(impl, "cp_kv_cache_interleave_size", 1))
    rows = 128
    global_seq = 1024
    stride_tok = dcp_world * interleave
    full_cycles, rem = divmod(global_seq, stride_tok)
    local_seq = full_cycles * interleave + min(max(rem, 0), interleave)
    pages = max(1, (local_seq + page_size - 1) // page_size)

    key_cache = torch.zeros(
        (pages, page_size, 1, 256), dtype=real_kc.dtype, device=device
    )
    value_cache = torch.zeros_like(key_cache)
    query_heads = int(attn.num_heads) * dcp_world
    head_dim = int(attn.head_dim)
    query_all_heads = torch.zeros(
        (rows, query_heads, head_dim), dtype=torch.float16, device=device
    )
    selection_width = int(indexer.token_topk) + int(indexer.compress_ratio) - 1
    local_indices = torch.zeros(
        (rows, selection_width), dtype=torch.int32, device=device
    )
    local_counts = torch.ones((rows,), dtype=torch.int32, device=device)
    block_table = torch.zeros((1, pages), dtype=torch.int32, device=device)

    res = try_run_sm75_flashinfer_prefill_dcp(
        query_all_heads,
        key_cache,
        value_cache,
        local_indices,
        local_counts,
        block_table,
        0,
        global_seq,
        dcp_world,
        int(impl.dcp_rank),
        interleave,
        float(impl.scale),
        k_scale=None,
        v_scale=None,
        nvfp4=False,
    )
    if res is None:
        raise RuntimeError(
            "try_run_sm75_flashinfer_prefill_dcp declined the dummy call"
        )
    logger.info(
        "SM75WARMUP ext fa2_prefill warmed (rows=%d heads=%d local_seq=%d)",
        rows,
        query_heads,
        local_seq,
    )


def sm75_warmup_ext(worker) -> None:
    if not _env_on("VLLM_SM75_WARMUP_EXT", "1"):
        logger.info("SM75 warmup ext skipped (VLLM_SM75_WARMUP_EXT != 1)")
        return
    start = time.perf_counter()
    ok: list[str] = []
    fail: list[str] = []
    skip: list[str] = []
    items = (
        ("ple", "VLLM_SM75_WARMUP_EXT_PLE", _warm_ple),
        ("qsa_compress", "VLLM_SM75_WARMUP_EXT_QSA_COMPRESS", _warm_qsa_compress),
        ("pack_mask", "VLLM_SM75_WARMUP_EXT_PACK_MASK", _warm_pack_mask),
        ("relu_sum", "VLLM_SM75_WARMUP_EXT_RELU_SUM", _warm_relu_sum),
        ("thinking_budget", "VLLM_SM75_WARMUP_EXT_THINKING", _warm_thinking_budget),
        ("fa2_prefill", "VLLM_SM75_WARMUP_EXT_FA2", _warm_fa2_prefill),
    )
    for name, gate, fn in items:
        if not _env_on(gate, "1"):
            skip.append(name)
            logger.info("SM75WARMUP ext %s SKIP (gate %s=0)", name, gate)
            continue
        item_start = time.perf_counter()
        try:
            fn(worker)
            ok.append(name)
            logger.info(
                "SM75WARMUP ext %s OK %.2fs", name, time.perf_counter() - item_start
            )
        except Exception:
            fail.append(name)
            logger.exception(
                "SM75WARMUP ext %s FAIL %.2fs", name, time.perf_counter() - item_start
            )
    logger.info(
        "SM75 warmup ext: ok=%d fail=%d skip=%d ok_items=%s fail_items=%s in %.2fs",
        len(ok),
        len(fail),
        len(skip),
        ",".join(ok),
        ",".join(fail),
        time.perf_counter() - start,
    )
