#!/usr/bin/env python3
"""C3/C09b: SM75 WMMA paged QSA decode unlock + _fp8_lut warmup (env-gated).

Applies on top of r33wmma (apply_qsa_wmma.py):
* ops/qsa.py::_qsa_sparse_paged_splitk: want_wmma gate `and use_prefill_config`
  becomes `and (use_prefill_config or VLLM_SM75_QSA_ATTN_DECODE=1)`. The
  master gate VLLM_SM75_QSA_ATTN_CUDA=1 is unchanged; both env default "0",
  so default behavior is byte-identical to r33wmma (prefill only).
* nvidia/qsa.py::Qwen4ExpQSAAttention.__init__: after self.impl construction,
  warm ops.qsa_sm75_paged._fp8_lut (upstream P1.1 warmup, built on target
  device so first use never triggers a CPU<->GPU sync). Gated on fp16_sm75,
  VLLM_SM75_QSA_ATTN_CUDA=1 and VLLM_SM75_QSA_ATTN_DECODE=1; fp8 passes
  nvfp4=False (E4M3 byte decode), nvfp4 passes True.

Exactly-once: refuses when markers are already present; anchor counts must
be exactly 1 each. Output keeps LF line endings.

Usage: python3 apply_qsa_wmma_decode.py <site-packages>
"""
import pathlib
import sys

MARKER = "VLLM_SM75_QSA_ATTN_DECODE"
LUT_MARKER = "_fp8_lut"

GATE_ANCHOR = (
    '        os.environ.get("VLLM_SM75_QSA_ATTN_CUDA", "0") == "1"\n'
    "        and use_prefill_config\n"
)
GATE_REPLACEMENT = (
    '        os.environ.get("VLLM_SM75_QSA_ATTN_CUDA", "0") == "1"\n'
    "        and (\n"
    "            use_prefill_config\n"
    '            or os.environ.get("VLLM_SM75_QSA_ATTN_DECODE", "0") == "1"\n'
    "        )\n"
)

NVIDIA_ANCHOR = (
    "        self.impl: Qwen4ExpQSAImpl = Qwen4ExpQSAImpl(  # type: ignore[assignment]\n"
    "            self.num_heads,\n"
    "            self.head_dim,\n"
    "            self.scaling,\n"
    "            self.num_kv_heads,\n"
    "            self.kv_cache_dtype,\n"
    "            index_group=index_group,\n"
    "        )\n"
)
NVIDIA_REPLACEMENT = NVIDIA_ANCHOR + (
    "        if (\n"
    "            fp16_sm75\n"
    '            and os.environ.get("VLLM_SM75_QSA_ATTN_CUDA", "0") == "1"\n'
    '            and os.environ.get("VLLM_SM75_QSA_ATTN_DECODE", "0") == "1"\n'
    "        ):\n"
    "            from .ops.qsa_sm75_paged import _fp8_lut\n"
    "            _fp8_lut(\n"
    '                torch.device("cuda", torch.cuda.current_device()),\n'
    "                self.impl.nvfp4,\n"
    "            )\n"
)


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_qsa_wmma_decode.py <site_packages_dir>")
        return 2
    site = pathlib.Path(sys.argv[1])
    qsa = site / "vllm/models/qwen4_exp/nvidia/ops/qsa.py"
    nqsa = site / "vllm/models/qwen4_exp/nvidia/qsa.py"
    if not qsa.is_file() or not nqsa.is_file():
        print("QSA_WMMA_DECODE_FAIL unexpected vllm layout: %s" % site)
        return 1

    text = qsa.read_bytes().decode("utf-8")
    if MARKER in text:
        print("QSA_WMMA_DECODE_FAIL ops/qsa.py already contains the decode gate")
        return 1
    if "want_wmma" not in text or "VLLM_SM75_QSA_ATTN_CUDA" not in text:
        print("QSA_WMMA_DECODE_FAIL ops/qsa.py lacks r33wmma want_wmma gate")
        return 1
    if text.count(GATE_ANCHOR) != 1:
        print("QSA_WMMA_DECODE_FAIL gate anchor count=%d" % text.count(GATE_ANCHOR))
        return 1
    want_wmma_before = text.count("want_wmma")
    text = text.replace(GATE_ANCHOR, GATE_REPLACEMENT, 1)
    if text.count(MARKER) != 1 or text.count(GATE_REPLACEMENT) != 1:
        print("QSA_WMMA_DECODE_FAIL post-patch gate counts: marker=%d gate=%d" % (
            text.count(MARKER), text.count(GATE_REPLACEMENT)))
        return 1
    if text.count("want_wmma") != want_wmma_before:
        print("QSA_WMMA_DECODE_FAIL want_wmma count changed: %d -> %d" % (
            want_wmma_before, text.count("want_wmma")))
        return 1
    compile(text, str(qsa), "exec")

    ntext = nqsa.read_bytes().decode("utf-8")
    if LUT_MARKER in ntext:
        print("QSA_WMMA_DECODE_FAIL nvidia/qsa.py already contains _fp8_lut")
        return 1
    if "fp16_sm75" not in ntext:
        print("QSA_WMMA_DECODE_FAIL nvidia/qsa.py lacks fp16_sm75")
        return 1
    if ntext.count(NVIDIA_ANCHOR) != 1:
        print("QSA_WMMA_DECODE_FAIL nvidia impl anchor count=%d" % ntext.count(NVIDIA_ANCHOR))
        return 1
    ntext = ntext.replace(NVIDIA_ANCHOR, NVIDIA_REPLACEMENT, 1)
    if ntext.count(LUT_MARKER) != 2:
        print("QSA_WMMA_DECODE_FAIL post-patch lut marker count=%d" % ntext.count(LUT_MARKER))
        return 1
    if ntext.count(NVIDIA_REPLACEMENT) != 1:
        print("QSA_WMMA_DECODE_FAIL warmup block missing")
        return 1
    compile(ntext, str(nqsa), "exec")

    qsa.write_bytes(text.encode("utf-8"))
    nqsa.write_bytes(ntext.encode("utf-8"))
    print("QSA_WMMA_DECODE_APPLIED ops/qsa.py lines=%d nvidia/qsa.py lines=%d" % (
        len(text.splitlines()), len(ntext.splitlines())))
    return 0


if __name__ == "__main__":
    sys.exit(main())
