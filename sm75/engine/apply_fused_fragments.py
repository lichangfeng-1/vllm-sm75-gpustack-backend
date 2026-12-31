#!/usr/bin/env python3
"""Port upstream SM75 fused-fragment packing kernels into 0.35 (C5).

* NEW  vllm/model_executor/layers/sm75_fused_fragments.py
  (Triton kernels; opt-in behind VLLM_SM75_FUSED_FRAGMENTS=1, default off).
* EDIT vllm/model_executor/layers/mamba/gdn/qwen_gdn_linear_attn.py
    - import sm75_fused_fragments_enabled / sm75_pack_ba /
      sm75_packed_qkv_split
    - rearrange_mixed_qkv: torch.split + torch.cat replaced by
      sm75_packed_qkv_split behind the env gate (eager fallback otherwise)
    - _forward_core: one-launch b/a pack before the two
      fused_sigmoid_gating_delta_rule_update calls (spec + decode branches)

Upstream hunks not ported here: the sm75_gdn_tc install (r33nofm has no
vllm.sm75_config / sm75_gdn_tc) and the forward_cuda input_projections
signature change (belongs to a different upstream feature).

Exactly-once: refuses when the marker is already present; anchor counts must
be exactly 1 each. Output keeps LF line endings.

Usage: python3 apply_fused_fragments.py <site-packages> [<ff_dir>]
"""
import pathlib
import shutil
import sys

NEW_FILE = "sm75_fused_fragments.py"
MARKER = "VLLM_SM75_FUSED_FRAGMENTS"
UPSTREAM_ENV = "VLLM_QWEN4_SM75_FUSED_FRAGMENTS"

IMPORT_ANCHOR = "from vllm.model_executor.layers.quantization.inc import INCConfig\n"
IMPORT_REPLACEMENT = (
    "from vllm.model_executor.layers.quantization.inc import INCConfig\n"
    "from vllm.model_executor.layers.sm75_fused_fragments import (\n"
    "    sm75_fused_fragments_enabled,\n"
    "    sm75_pack_ba,\n"
    "    sm75_packed_qkv_split,\n"
    ")\n"
)

QKV_ANCHOR = '''        query, key, value = torch.split(mixed_qkv, [q_dim, k_dim, v_dim], dim=-1)

        fused = torch.cat(
            [query.reshape(-1), key.reshape(-1), value.reshape(-1)], dim=0
        )
'''

QKV_REPLACEMENT = '''        if (
            sm75_fused_fragments_enabled()
            and seq_len > 0
            and mixed_qkv.is_cuda
            and mixed_qkv.dim() == 2
            and mixed_qkv.stride(1) == 1
        ):
            fused = sm75_packed_qkv_split(mixed_qkv, q_dim, k_dim, v_dim)
        else:
            query, key, value = torch.split(
                mixed_qkv, [q_dim, k_dim, v_dim], dim=-1
            )
            fused = torch.cat(
                [query.reshape(-1), key.reshape(-1), value.reshape(-1)], dim=0
            )
'''

SPEC_ANCHOR = '''        if spec_sequence_masks is not None:
            core_attn_out_spec, last_recurrent_state = (
                fused_sigmoid_gating_delta_rule_update(
'''

SPEC_REPLACEMENT = '''        if spec_sequence_masks is not None:
            if (
                sm75_fused_fragments_enabled()
                and not (a_spec.is_contiguous() and b_spec.is_contiguous())
                and a_spec.dim() == 2
                and a_spec.stride(1) == 1
                and b_spec.stride(1) == 1
                and a_spec.shape == b_spec.shape
                and a_spec.shape[0] > 0
            ):
                b_spec, a_spec = sm75_pack_ba(b_spec, a_spec)
            core_attn_out_spec, last_recurrent_state = (
                fused_sigmoid_gating_delta_rule_update(
'''

DECODE_ANCHOR = '''        elif attn_metadata.num_decodes > 0:
            core_attn_out_non_spec, last_recurrent_state = (
                fused_sigmoid_gating_delta_rule_update(
'''

DECODE_REPLACEMENT = '''        elif attn_metadata.num_decodes > 0:
            if (
                sm75_fused_fragments_enabled()
                and not (a.is_contiguous() and b.is_contiguous())
                and a.dim() == 2
                and a.stride(1) == 1
                and b.stride(1) == 1
                and a.shape == b.shape
                and a.shape[0] > 0
            ):
                b, a = sm75_pack_ba(b, a)
            core_attn_out_non_spec, last_recurrent_state = (
                fused_sigmoid_gating_delta_rule_update(
'''

PATCHES = [
    ("import", IMPORT_ANCHOR, IMPORT_REPLACEMENT),
    ("qkv", QKV_ANCHOR, QKV_REPLACEMENT),
    ("spec_ba", SPEC_ANCHOR, SPEC_REPLACEMENT),
    ("decode_ba", DECODE_ANCHOR, DECODE_REPLACEMENT),
]

POST_COUNTS = (
    ("sm75_fused_fragments_enabled()", "sm75_fused_fragments_enabled()"),
    ("sm75_packed_qkv_split(", "sm75_packed_qkv_split("),
    ("sm75_pack_ba(", "sm75_pack_ba("),
)


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print("usage: apply_fused_fragments.py <site_packages_dir> [<ff_dir>]")
        return 2
    site = pathlib.Path(sys.argv[1])
    src = (
        pathlib.Path(sys.argv[2])
        if len(sys.argv) == 3
        else pathlib.Path(__file__).resolve().parent / "fused_fragments"
    )
    layers = site / "vllm/model_executor/layers"
    gdn = layers / "mamba/gdn/qwen_gdn_linear_attn.py"
    if not layers.is_dir() or not gdn.is_file():
        print("FUSED_FRAGMENTS_FAIL unexpected vllm layout: %s" % site)
        return 1
    if not (src / NEW_FILE).is_file():
        print("FUSED_FRAGMENTS_FAIL missing %s" % (src / NEW_FILE))
        return 1

    text = gdn.read_bytes().decode("utf-8")
    if "\r" in text:
        print("FUSED_FRAGMENTS_FAIL qwen_gdn_linear_attn.py is not LF-only")
        return 1
    if MARKER in text or "sm75_packed_qkv_split" in text or "sm75_pack_ba" in text:
        print("FUSED_FRAGMENTS_FAIL qwen_gdn_linear_attn.py already contains the fused fragments")
        return 1
    if (layers / NEW_FILE).exists():
        print("FUSED_FRAGMENTS_FAIL refusing to overwrite existing %s" % (layers / NEW_FILE))
        return 1
    for name, anchor, _ in PATCHES:
        if text.count(anchor) != 1:
            print("FUSED_FRAGMENTS_FAIL %s anchor count=%d" % (name, text.count(anchor)))
            return 1

    for _, anchor, replacement in PATCHES:
        text = text.replace(anchor, replacement, 1)

    for label, needle in POST_COUNTS:
        expected = sum(replacement.count(needle) for _, _, replacement in PATCHES)
        if text.count(needle) != expected:
            print("FUSED_FRAGMENTS_FAIL post-patch count %s=%d (expected %d)" % (
                label, text.count(needle), expected))
            return 1
    if text.count(IMPORT_REPLACEMENT) != 1:
        print("FUSED_FRAGMENTS_FAIL import block missing")
        return 1
    if "\r" in text:
        print("FUSED_FRAGMENTS_FAIL output is not LF-only")
        return 1
    compile(text, str(gdn), "exec")

    py_text = (src / NEW_FILE).read_bytes().decode("utf-8")
    if "\r" in py_text:
        print("FUSED_FRAGMENTS_FAIL %s is not LF-only" % NEW_FILE)
        return 1
    if py_text.count('ENV_VAR = "%s"' % MARKER) != 1:
        print("FUSED_FRAGMENTS_FAIL %s missing ENV_VAR = \"%s\"" % (NEW_FILE, MARKER))
        return 1
    if UPSTREAM_ENV in py_text:
        print("FUSED_FRAGMENTS_FAIL %s still references upstream env %s" % (NEW_FILE, UPSTREAM_ENV))
        return 1
    compile(py_text, str(layers / NEW_FILE), "exec")

    shutil.copyfile(src / NEW_FILE, layers / NEW_FILE)
    gdn.write_bytes(text.encode("utf-8"))
    print("FUSED_FRAGMENTS_APPLIED qwen_gdn_linear_attn.py lines=%d" % len(text.splitlines()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
