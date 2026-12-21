#!/usr/bin/env python3
"""r30warm: SM75 warmup thin layer - cover the first-request JIT kernels.

Edits on the sealed engine tree (post-seal, exactly-once, idempotent):
* NEW  vllm/model_executor/warmup/sm75_warmup_ext.py
       (copied from <script_dir>/warmup_ext/sm75_warmup_ext.py)
       dummy warmup for _ple_conv_kernel / _compress_qsa_groups_kernel /
       _pack_qsa_local_mask / _relu_sum_heads
* vllm/v1/worker/gpu/model_runner.py
       - top: ``import os``
       - top-k/top-p warmup registration gate gains an SM75 branch
         (``current_platform.is_device_capability(75)`` and env
         ``VLLM_SM75_WARMUP_EXT`` / ``VLLM_SM75_WARMUP_EXT_TOPK``)
* vllm/model_executor/warmup/qwen_triton_warmup.py
       - top: ``import os``
       - ``_warm_fused_post_conv_kernel`` adds a strided a/b group
         (``ba = empty((L, 2*hv)); b, a = ba.chunk(2, dim=-1)``) over
         lengths (1, 2, 16, 50) when ``VLLM_SM75_WARMUP_EXT_FUSED`` is on
* vllm/models/qwen4_exp/nvidia/ops/qsa.py
       - ``warmup_qsa_sparse_paged_attention`` fixes parameter mismatches
         with the runtime launch:
           * ``token_to_req_ptr`` warmed at both alignments (D16 and not)
           * ``output_gate_ptr`` dtype follows ``return_lse`` (f32 / gate)
           * DCP local-logical path uses aligned contiguous valid_counts
             (stride 1), non-DCP keeps the trailing-column view
* vllm/model_executor/warmup/kernel_warmup.py
       - after ``qwen4_exp_qsa_triton_warmup(worker)``: when
         ``VLLM_SM75_WARMUP_EXT`` is "1", call ``sm75_warmup_ext(worker)``
         inside try/except (fail-safe, never blocks startup)

Usage:
  python3 apply_warmup_ext.py <site_packages_dir> [--dry-run | --apply]
  (default --dry-run: checks anchors only, writes nothing)
Exit 0 on apply/verify OK (or dry-run all anchors present);
non-zero on any anchor miss or check failure.
"""
import hashlib
import py_compile
import shutil
import sys
from pathlib import Path

MODULE_NAME = "sm75_warmup_ext.py"
MOD_REL = "vllm/model_executor/warmup/" + MODULE_NAME
MR_REL = "vllm/v1/worker/gpu/model_runner.py"
QT_REL = "vllm/model_executor/warmup/qwen_triton_warmup.py"
QSA_REL = "vllm/models/qwen4_exp/nvidia/ops/qsa.py"
KW_REL = "vllm/model_executor/warmup/kernel_warmup.py"

MR_EDITS = [
    (
        "mr_import_os",
        "import functools\nimport gc\nimport time\n",
        "import functools\nimport gc\nimport os\nimport time\n",
    ),
    (
        "mr_topk_gate",
        "            if (\n"
        "                current_platform.is_rocm()\n"
        "                or current_platform.is_cpu()\n"
        "                or (current_platform.is_cuda() and self.speculative_config is not None)\n"
        "            ):\n",
        "            if (\n"
        "                current_platform.is_rocm()\n"
        "                or current_platform.is_cpu()\n"
        "                or (current_platform.is_cuda() and self.speculative_config is not None)\n"
        "                or (\n"
        "                    current_platform.is_cuda()\n"
        "                    and current_platform.is_device_capability(75)\n"
        '                    and os.getenv("VLLM_SM75_WARMUP_EXT", "1") == "1"\n'
        '                    and os.getenv("VLLM_SM75_WARMUP_EXT_TOPK", "1") == "1"\n'
        "                )\n"
        "            ):\n",
    ),
]

QT_EDITS = [
    (
        "qt_import_os",
        "from dataclasses import dataclass\nfrom typing import TYPE_CHECKING\n",
        "import os\nfrom dataclasses import dataclass\nfrom typing import TYPE_CHECKING\n",
    ),
    (
        "qt_strided_ab",
        "    for length in _FLA_POST_CONV_WARMUP_LENGTHS:\n"
        "        conv_output = torch.empty(\n"
        "            (length, qkv_dim), dtype=config.conv_dtype, device=device\n"
        "        )\n"
        "        a = torch.empty((length, config.hv), dtype=config.conv_dtype, device=device)\n"
        "        b = torch.empty_like(a)\n"
        "\n"
        "        fused_post_conv_prep(\n"
        "            conv_output,\n"
        "            a,\n"
        "            b,\n"
        "            config.a_log,\n"
        "            config.dt_bias,\n"
        "            config.h,\n"
        "            config.k,\n"
        "            config.v,\n"
        "            apply_l2norm=True,\n"
        "            output_g_exp=config.post_conv_g_exp,\n"
        "        )\n",
        "    for length in _FLA_POST_CONV_WARMUP_LENGTHS:\n"
        "        conv_output = torch.empty(\n"
        "            (length, qkv_dim), dtype=config.conv_dtype, device=device\n"
        "        )\n"
        "        a = torch.empty((length, config.hv), dtype=config.conv_dtype, device=device)\n"
        "        b = torch.empty_like(a)\n"
        "\n"
        "        fused_post_conv_prep(\n"
        "            conv_output,\n"
        "            a,\n"
        "            b,\n"
        "            config.a_log,\n"
        "            config.dt_bias,\n"
        "            config.h,\n"
        "            config.k,\n"
        "            config.v,\n"
        "            apply_l2norm=True,\n"
        "            output_g_exp=config.post_conv_g_exp,\n"
        "        )\n"
        "    if (\n"
        '        os.getenv("VLLM_SM75_WARMUP_EXT", "1") == "1"\n'
        '        and os.getenv("VLLM_SM75_WARMUP_EXT_FUSED", "1") == "1"\n'
        "    ):\n"
        "        # Runtime a/b are chunk views of the fused ba projection\n"
        "        # (row stride 2*hv, 16-aligned at TP4), not contiguous rows.\n"
        "        for length in (*_FLA_POST_CONV_WARMUP_LENGTHS, 50):\n"
        "            conv_output = torch.empty(\n"
        "                (length, qkv_dim), dtype=config.conv_dtype, device=device\n"
        "            )\n"
        "            ba = torch.empty(\n"
        "                (length, 2 * config.hv), dtype=config.conv_dtype, device=device\n"
        "            )\n"
        "            b, a = ba.chunk(2, dim=-1)\n"
        "\n"
        "            fused_post_conv_prep(\n"
        "                conv_output,\n"
        "                a,\n"
        "                b,\n"
        "                config.a_log,\n"
        "                config.dt_bias,\n"
        "                config.h,\n"
        "                config.k,\n"
        "                config.v,\n"
        "                apply_l2norm=True,\n"
        "                output_g_exp=config.post_conv_g_exp,\n"
        "            )\n",
    ),
]

QSA_EDITS = [
    (
        "qsa_token_to_req_dual_alignment",
        "    for block_n, warps, num_tiles, num_splits in sorted(profiles):\n",
        "    # Runtime token_to_req is a slice of the metadata buffer: offset 0\n"
        "    # gives a D16-aligned pointer, odd offsets do not. Triton keys on\n"
        "    # pointer alignment, so warm both variants.\n"
        "    for token_to_req_ptr, block_n, warps, num_tiles, num_splits in sorted(\n"
        "        (\n"
        "            (ptr, block_n, warps, num_tiles, num_splits)\n"
        "            for block_n, warps, num_tiles, num_splits in profiles\n"
        "            for ptr in (\n"
        "                TritonWarmupTensor(torch.int32),\n"
        "                TritonWarmupTensor(torch.int32, aligned=False),\n"
        "            )\n"
        "        ),\n"
        "        key=lambda item: item[1:],\n"
        "    ):\n",
    ),
    (
        "qsa_warmed_dedup",
        "        warmed.append((block_n, num_splits, warps))\n",
        "        if (block_n, num_splits, warps) not in warmed:\n"
        "            warmed.append((block_n, num_splits, warps))\n",
    ),
    (
        "qsa_output_gate_dtype",
        "    output_gate_ptr = TritonWarmupTensor(\n"
        "        query_dtype, shape=(num_rows, num_query_heads, head_dim)\n"
        "    )\n",
        "    output_gate_ptr = TritonWarmupTensor(\n"
        "        torch.float32 if return_lse else query_dtype,\n"
        "        shape=(num_rows, num_query_heads, head_dim),\n"
        "    )\n",
    ),
    (
        "qsa_valid_counts_dcp",
        "    valid_counts_ptr = TritonWarmupTensor(\n"
        "        torch.int32,\n"
        "        aligned=selection_width * torch.int32.itemsize % 16 == 0,\n"
        "        shape=(num_rows,),\n"
        "        strides=(packed_width,),\n"
        "    )\n",
        "    if local_logical:\n"
        "        valid_counts_ptr = TritonWarmupTensor(torch.int32, shape=(num_rows,))\n"
        "        valid_counts_stride = 1\n"
        "    else:\n"
        "        valid_counts_ptr = TritonWarmupTensor(\n"
        "            torch.int32,\n"
        "            aligned=selection_width * torch.int32.itemsize % 16 == 0,\n"
        "            shape=(num_rows,),\n"
        "            strides=(packed_width,),\n"
        "        )\n"
        "        valid_counts_stride = packed_width\n",
    ),
    (
        "qsa_valid_counts_stride_arg",
        "            indices_width,\n"
        "            packed_width,\n"
        "            block_table.stride(0),\n",
        "            indices_width,\n"
        "            valid_counts_stride,\n"
        "            block_table.stride(0),\n",
    ),
]

KW_EDITS = [
    (
        "kw_hook",
        "        kimi_k3_triton_warmup(worker)\n"
        "        watermark_sample_warmup(worker)\n"
        "        qwen4_exp_qsa_triton_warmup(worker)\n",
        "        kimi_k3_triton_warmup(worker)\n"
        "        watermark_sample_warmup(worker)\n"
        "        qwen4_exp_qsa_triton_warmup(worker)\n"
        '        if os.getenv("VLLM_SM75_WARMUP_EXT", "1") == "1":\n'
        "            try:\n"
        "                from vllm.model_executor.warmup.sm75_warmup_ext import (\n"
        "                    sm75_warmup_ext,\n"
        "                )\n"
        "\n"
        "                sm75_warmup_ext(worker)\n"
        "            except Exception:\n"
        '                logger.exception("SM75 warmup ext failed; continue serving.")\n',
    ),
]


def _sha16(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def _edit(text, name, old, new):
    old_hits = text.count(old)
    new_hits = text.count(new)
    if old not in new:
        if old_hits == 1 and new_hits == 0:
            return text.replace(old, new, 1), True
        if old_hits == 0 and new_hits == 1:
            return text, False
    else:
        if new_hits == 1 and old_hits == new.count(old) * new_hits:
            return text, False
        if new_hits == 0 and old_hits == 1:
            return text.replace(old, new, 1), True
    print("SM75_WARMUP_EXT_EDIT_MISS %s old=%d new=%d" % (name, old_hits, new_hits))
    return None, False


def _plan(path, edits, label):
    text = path.read_text(encoding="utf-8")
    changed = False
    for name, old, new in edits:
        text, edited = _edit(text, name, old, new)
        if text is None:
            return None
        changed = changed or edited
    return text, changed


def main() -> int:
    args = sys.argv[1:]
    apply = False
    if "--apply" in args:
        apply = True
        args.remove("--apply")
    elif "--dry-run" in args:
        args.remove("--dry-run")
    if len(args) != 1:
        print("usage: apply_warmup_ext.py <site_packages_dir> [--dry-run|--apply]")
        return 2
    site = Path(args[0])
    mode = "apply" if apply else "dry-run"

    targets = [
        (site / MR_REL, MR_EDITS, "MR"),
        (site / QT_REL, QT_EDITS, "QT"),
        (site / QSA_REL, QSA_EDITS, "QSA"),
        (site / KW_REL, KW_EDITS, "KW"),
    ]
    for path, _, _ in targets:
        if not path.is_file():
            print("SM75_WARMUP_EXT_MISS file %s" % path)
            return 1

    mod_src = Path(__file__).resolve().parent / "warmup_ext" / MODULE_NAME
    if not mod_src.is_file():
        print("SM75_WARMUP_EXT_MISS template %s" % mod_src)
        return 1
    mod_data = mod_src.read_bytes()
    dst = site / MOD_REL

    # 1) plan all edits in memory first (no writes until every anchor hits)
    plans = []
    for path, edits, label in targets:
        res = _plan(path, edits, label)
        if res is None:
            return 1
        text, changed = res
        plans.append((path, label, text, changed))

    # 2) new module install (idempotent: byte-compare)
    mod_changed = (not dst.is_file()) or dst.read_bytes() != mod_data

    if not apply:
        for path, label, text, changed in plans:
            print(
                "SM75_WARMUP_EXT_%s dry_run %s would_edit=%s sha=%s"
                % (label, path.name, changed, _sha16(path.read_bytes()))
            )
        print(
            "SM75_WARMUP_EXT_MODULE dry_run %s would_install=%s sha=%s"
            % (MOD_REL, mod_changed, _sha16(dst.read_bytes()) if dst.is_file() else "-")
        )
        for _, _, text, changed in plans:
            if changed:
                try:
                    compile(text, "<planned>", "exec")
                except SyntaxError as exc:
                    print("SM75_WARMUP_EXT_SYNTAX_BAD %s" % exc)
                    return 1
        print("SM75_WARMUP_EXT_DRY_RUN_OK")
        return 0

    for path, label, text, changed in plans:
        before = _sha16(path.read_bytes())
        if changed:
            path.write_text(text, encoding="utf-8", newline="\n")
        after = _sha16(path.read_bytes())
        print(
            "SM75_WARMUP_EXT_%s edited=%s sha_before=%s sha_after=%s"
            % (label, changed, before, after)
        )
    if mod_changed:
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(mod_data)
        print("SM75_WARMUP_EXT_MODULE installed sha=%s" % _sha16(dst.read_bytes()))
    else:
        print("SM75_WARMUP_EXT_MODULE already sha=%s" % _sha16(dst.read_bytes()))

    # 3) read-back assertions
    mr = (site / MR_REL).read_text(encoding="utf-8")
    qt = (site / QT_REL).read_text(encoding="utf-8")
    qsa = (site / QSA_REL).read_text(encoding="utf-8")
    kw = (site / KW_REL).read_text(encoding="utf-8")
    modt = dst.read_text(encoding="utf-8")
    checks = [
        ("mr_os", "import functools\nimport gc\nimport os\nimport time\n" in mr),
        (
            "mr_gate",
            mr.count('os.getenv("VLLM_SM75_WARMUP_EXT", "1") == "1"') == 1
            and mr.count('os.getenv("VLLM_SM75_WARMUP_EXT_TOPK", "1") == "1"') == 1
            and mr.count("current_platform.is_device_capability(75)") == 1,
        ),
        (
            "qt_os",
            qt.count("import os\nfrom dataclasses import dataclass\n") == 1,
        ),
        (
            "qt_strided",
            qt.count("b, a = ba.chunk(2, dim=-1)") == 2
            and qt.count('os.getenv("VLLM_SM75_WARMUP_EXT_FUSED", "1") == "1"') == 1
            and qt.count("for length in (*_FLA_POST_CONV_WARMUP_LENGTHS, 50):") == 1,
        ),
        (
            "qsa_token",
            qsa.count("TritonWarmupTensor(torch.int32, aligned=False)") == 1
            and qsa.count(
                "    for token_to_req_ptr, block_n, warps, num_tiles, num_splits in sorted(\n"
            )
            == 1
            and qsa.count("token_to_req_ptr = TritonWarmupTensor(torch.int32)\n") == 1
            and qsa.count("        if (block_n, num_splits, warps) not in warmed:\n") == 1,
        ),
        (
            "qsa_gate",
            qsa.count(
                "    output_gate_ptr = TritonWarmupTensor(\n"
                "        torch.float32 if return_lse else query_dtype,\n"
                "        shape=(num_rows, num_query_heads, head_dim),\n"
                "    )\n"
            )
            == 1,
        ),
        (
            "qsa_vc",
            qsa.count("valid_counts_stride = 1\n") == 1
            and qsa.count("valid_counts_stride = packed_width\n") == 1
            and qsa.count("            valid_counts_stride,\n") == 1,
        ),
        (
            "kw_hook",
            kw.count("sm75_warmup_ext(worker)") == 1
            and kw.count("from vllm.model_executor.warmup.sm75_warmup_ext import (") == 1,
        ),
        (
            "mod_mark",
            modt.count("SM75WARMUP ext") >= 1
            and "def sm75_warmup_ext(worker)" in modt,
        ),
    ]
    bad = [name for name, ok in checks if not ok]
    if bad:
        print("SM75_WARMUP_EXT_CHECK_BAD %s" % ",".join(bad))
        return 1

    # 4) syntax check all touched files
    for p in (site / MR_REL, site / QT_REL, site / QSA_REL, site / KW_REL, dst):
        py_compile.compile(str(p), doraise=True)

    print("SM75_WARMUP_EXT_APPLIED ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
