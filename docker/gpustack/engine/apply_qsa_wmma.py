#!/usr/bin/env python3
"""Port upstream v0.1.8-beta2 P1.1 (SM75 WMMA paged QSA split-K) into 0.35.

* NEW  ops/qsa_sm75_paged.py (qwen4_sm75_qsa_paged.so is built in Dockerfile)
* EDIT ops/qsa.py::_qsa_sparse_paged_splitk: want_wmma dispatch to the WMMA
  kernel behind VLLM_SM75_QSA_ATTN_CUDA=1 (default off), prefill only via
  `and use_prefill_config`; falls back to the Triton split-K kernel otherwise.

Exactly-once: refuses when the marker is already present; anchor counts must
be exactly 1 each. Output keeps LF line endings.

Usage: python3 apply_qsa_wmma.py <site-packages> [<wmma_dir>]
"""
import pathlib
import shutil
import sys

NEW_FILE = "qsa_sm75_paged.py"
MARKER = "VLLM_SM75_QSA_ATTN_CUDA"

IMPORT_ANCHOR = "from functools import lru_cache\n"
IMPORT_REPLACEMENT = "from functools import lru_cache\nimport os\n"

SPLITK_ANCHOR = '''    block_n, partial_warps, num_tiles, num_splits = _select_config(
        q.shape[0], k_cache.shape[2], use_prefill_config, selection_width, is_fp8, nvfp4
    )

    out_lse = (
        torch.empty((q.shape[0], q.shape[1]), dtype=torch.float32, device=q.device)
        if return_lse
        else out
    )
    # Split=1 writes output directly and compiles out all workspace accesses.
    if num_splits == 1:
        partial_output = out
        partial_lse = out_lse
    else:
        # FP32 partials preserve accuracy when merging independently normalized
        # splits.
        partial_output = torch.empty(
            (num_splits, *q.shape), dtype=torch.float32, device=q.device
        )
        partial_lse = torch.empty(
            (num_splits, q.shape[0], q.shape[1]),
            dtype=torch.float32,
            device=q.device,
        )

    # Only overlap when a merge kernel follows; single-pass has no consumer to chain.
    use_pdl = num_splits > 1 and current_platform.is_arch_support_pdl()
    partial_grid = (q.shape[0], k_cache.shape[2], num_splits)
    _qsa_sparse_paged_gqa_splitk_kernel[partial_grid](
'''

SPLITK_REPLACEMENT = '''    block_n, partial_warps, num_tiles, num_splits = _select_config(
        q.shape[0], k_cache.shape[2], use_prefill_config, selection_width, is_fp8, nvfp4
    )

    want_wmma = (
        os.environ.get("VLLM_SM75_QSA_ATTN_CUDA", "0") == "1"
        and use_prefill_config
        and _is_sm75()
        and not physical_indices
        and q.shape[2] == 256
        and group_size <= 8
        and k_cache.dtype in (torch.uint8, torch.float16)
        and (is_fp8 or q.dtype == torch.float16)
        and (not is_fp8 or k_cache.dtype == torch.uint8)
        and k_cache.data_ptr() % 16 == 0
        and v_cache.data_ptr() % 16 == 0
        and all(st * k_cache.element_size() % 16 == 0 for st in k_cache.stride()[:3])
        and all(st * v_cache.element_size() % 16 == 0 for st in v_cache.stride()[:3])
    )
    if want_wmma:
        wmma_tiles = (selection_width + 31) // 32
        if q.shape[0] <= 64:
            if q.shape[0] <= 1:
                wmma_target = 32 if nvfp4 else 16
            elif q.shape[0] <= 4:
                wmma_target = 16
            else:
                wmma_target = 8
            num_splits = max(1, min(wmma_target, wmma_tiles))
        else:
            num_splits = max(1, min(num_splits, wmma_tiles))

    out_lse = (
        torch.empty((q.shape[0], q.shape[1]), dtype=torch.float32, device=q.device)
        if return_lse
        else out
    )
    # Split=1 writes output directly and compiles out all workspace accesses.
    if num_splits == 1:
        partial_output = out
        partial_lse = out_lse
    else:
        # FP32 partials preserve accuracy when merging independently normalized
        # splits.
        partial_output = torch.empty(
            (num_splits, *q.shape), dtype=torch.float32, device=q.device
        )
        partial_lse = torch.empty(
            (num_splits, q.shape[0], q.shape[1]),
            dtype=torch.float32,
            device=q.device,
        )

    use_wmma = False
    if want_wmma:
        from .qsa_sm75_paged import launch_paged_wmma

        q_wmma = q
        s_scale_wmma = softmax_scale
        if is_fp8 and k_cache.dtype == torch.uint8:
            # q was viewed as uint8 (fp8e4m3fn) with 256*256 scale folded;
            # cast Q to fp16 and divide out one factor of 256.
            q_wmma = q.view(torch.float8_e4m3fn).to(torch.float16).contiguous()
            s_scale_wmma = softmax_scale / 256.0
        if q_wmma.dtype == torch.float16:
            idx_wmma = (
                indices
                if indices.shape[1] == selection_width + 1
                else torch.cat([indices, valid_counts.unsqueeze(1)], dim=1)
            )
            use_wmma = launch_paged_wmma(
                q_wmma, k_cache, v_cache, idx_wmma, block_table, token_to_req,
                partial_output, partial_lse, out, output_gate_view,
                s_scale_wmma, output_scale, num_splits, return_lse,
            )
    # Only overlap when a merge kernel follows; single-pass has no consumer to chain.
    use_pdl = num_splits > 1 and current_platform.is_arch_support_pdl()
    partial_grid = (q.shape[0], k_cache.shape[2], num_splits)
    if not use_wmma:
        _qsa_sparse_paged_gqa_splitk_kernel[partial_grid](
'''

START_MARKER = (
    "    if not use_wmma:\n"
    "        _qsa_sparse_paged_gqa_splitk_kernel[partial_grid](\n"
)
END_MARKER = "\n    if num_splits == 1:"


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print("usage: apply_qsa_wmma.py <site_packages_dir> [<wmma_dir>]")
        return 2
    site = pathlib.Path(sys.argv[1])
    src = pathlib.Path(sys.argv[2]) if len(sys.argv) == 3 else pathlib.Path(__file__).resolve().parent
    ops = site / "vllm/models/qwen4_exp/nvidia/ops"
    qsa = ops / "qsa.py"
    if not ops.is_dir() or not qsa.is_file():
        print("QSA_WMMA_FAIL unexpected vllm layout: %s" % site)
        return 1
    if not (src / NEW_FILE).is_file():
        print("QSA_WMMA_FAIL missing %s" % (src / NEW_FILE))
        return 1

    text = qsa.read_bytes().decode("utf-8")
    if MARKER in text or "want_wmma" in text:
        print("QSA_WMMA_FAIL ops/qsa.py already contains the WMMA dispatch")
        return 1
    if (ops / NEW_FILE).exists():
        print("QSA_WMMA_FAIL refusing to overwrite existing %s" % (ops / NEW_FILE))
        return 1
    if text.count(IMPORT_ANCHOR) != 1:
        print("QSA_WMMA_FAIL import anchor count=%d" % text.count(IMPORT_ANCHOR))
        return 1
    if text.count(SPLITK_ANCHOR) != 1:
        print("QSA_WMMA_FAIL splitk anchor count=%d" % text.count(SPLITK_ANCHOR))
        return 1

    text = text.replace(IMPORT_ANCHOR, IMPORT_REPLACEMENT, 1)
    text = text.replace(SPLITK_ANCHOR, SPLITK_REPLACEMENT, 1)

    if text.count(START_MARKER) != 1:
        print("QSA_WMMA_FAIL guard marker count=%d" % text.count(START_MARKER))
        return 1
    s_idx = text.index(START_MARKER) + len(START_MARKER)
    e_idx = text.index(END_MARKER, s_idx)
    body_lines = text[s_idx:e_idx].splitlines()
    if not body_lines:
        print("QSA_WMMA_FAIL empty kernel call body")
        return 1
    indented = "\n".join(("    " + line if line.strip() else line) for line in body_lines)
    text = text[:s_idx] + indented + text[e_idx:]

    want_wmma_expected = SPLITK_REPLACEMENT.count("want_wmma")
    if text.count(MARKER) != 1 or text.count("want_wmma") != want_wmma_expected:
        print("QSA_WMMA_FAIL post-patch marker counts: env=%d want_wmma=%d (expected %d)" % (
            text.count(MARKER), text.count("want_wmma"), want_wmma_expected))
        return 1
    if text.count("if not use_wmma:\n        _qsa_sparse_paged_gqa_splitk_kernel[partial_grid](") != 1:
        print("QSA_WMMA_FAIL guarded kernel call missing")
        return 1
    compile(text, str(qsa), "exec")

    py_text = (src / NEW_FILE).read_bytes().decode("utf-8")
    if 'device="cpu"' in py_text:
        print("QSA_WMMA_FAIL qsa_sm75_paged.py contains device=\"cpu\"")
        return 1
    compile(py_text, str(ops / NEW_FILE), "exec")

    shutil.copyfile(src / NEW_FILE, ops / NEW_FILE)
    qsa.write_bytes(text.encode("utf-8"))
    print("QSA_WMMA_APPLIED ops/qsa.py lines=%d" % len(text.splitlines()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
