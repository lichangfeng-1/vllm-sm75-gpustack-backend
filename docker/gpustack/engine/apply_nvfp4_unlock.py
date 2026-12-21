#!/usr/bin/env python3
"""r28nvfp4: NVFP4 model + NVFP4 main KV unlock thin layer (post-seal, exactly-once).

Edits on the sealed/r27win engine tree:
* vllm/models/qwen4_exp/nvidia/qsa.py
  - A1: NVFP4 QSA hard gate (qsa.py:537-544) replaced with the upstream
    v0.1.8 relaxed block (TP4/8, PCP1, PP1, DCP2/4, FP16, no speculation
    constraint); line :536 ``sc = cfg.speculative_config`` is kept.
  - A2: attend gate (qsa.py:906) ``self.dcp_world_size != 2`` -> ``not in (2, 4)``.
* vllm/models/qwen4_exp/nvidia/ops/qsa.py
  - A3: warmup assert (:1055) ``dcp_world_size == 2`` -> ``in (2, 4)``.
* vllm/v1/sm75_kv_report.py
  - B1: check_views DCP KV head group peers derived from
    ``decode_context_parallel_size`` (was DCP2 hardcoded).
  - B2: check_views main/indexer/draft counts relaxed (main>=10, index>=20,
    ``bad_draft`` by speculative method; v0.1.8 text).
  - B3: classify ``MambaSpec`` views as "state" (extensible KV buffer views
    are uint8, not int8) + top-level ``MambaSpec`` import.

Usage: python3 apply_nvfp4_unlock.py <site_packages_dir>
"""
import sys
from pathlib import Path

MARKER = "SM75_NVFP4_UNLOCK_APPLIED"
QSA_REL = "vllm/models/qwen4_exp/nvidia/qsa.py"
OPS_QSA_REL = "vllm/models/qwen4_exp/nvidia/ops/qsa.py"
KV_REPORT_REL = "vllm/v1/sm75_kv_report.py"

QSA_EDITS = [
    (
        "A1_hard_gate",
        '            if (current_platform.get_device_capability() != (7, 5)\n'
        "                    or (pc.tensor_parallel_size, pc.prefill_context_parallel_size,\n"
        "                        pc.decode_context_parallel_size, pc.pipeline_parallel_size) != (4, 1, 2, 1)\n"
        "                    or self.dcp_world_size != 2 or index_group is not None\n"
        "                    or cfg.model_config.dtype != torch.float16\n"
        "                    or (num_heads, num_kv_heads, head_size) != (4, 1, 256)\n"
        '                    or sc is None or sc.method != "dflash" or sc.num_speculative_tokens != 7):\n'
        '                raise ValueError("SM75 NVFP4 QSA requires TP4/PCP1/DCP2, FP16 and DFlash2-7")\n',
        '            if (current_platform.get_device_capability() != (7, 5)\n'
        "                    or pc.tensor_parallel_size not in (4, 8)\n"
        "                    or pc.prefill_context_parallel_size != 1\n"
        "                    or pc.pipeline_parallel_size != 1\n"
        "                    or pc.decode_context_parallel_size not in (2, 4)\n"
        "                    or self.dcp_world_size not in (2, 4)\n"
        "                    or self.dcp_world_size != pc.decode_context_parallel_size\n"
        "                    or index_group is not None\n"
        "                    or cfg.model_config.dtype != torch.float16\n"
        "                    or num_kv_heads != 1 or head_size != 256\n"
        "                    or num_heads * self.dcp_world_size not in (4, 8)):\n"
        '                raise ValueError("SM75 NVFP4 QSA requires TP4/8, PCP1, DCP2/4, PP1 and FP16")\n',
    ),
    (
        "A2_attend_gate",
        "        if self.nvfp4 and (self.dcp_world_size != 2 or valid_counts is not None):\n",
        "        if self.nvfp4 and (self.dcp_world_size not in (2, 4) or valid_counts is not None):\n",
    ),
]

OPS_QSA_EDITS = [
    (
        "A3_warmup_assert",
        "        assert head_dim == 144 and query_dtype == torch.float16 and dcp_world_size == 2\n",
        "        assert head_dim == 144 and query_dtype == torch.float16 and dcp_world_size in (2, 4)\n",
    ),
]

KV_REPORT_EDITS = [
    (
        "B3_import",
        "import torch\n\nREPORT = os.getenv",
        "import torch\nfrom vllm.v1.kv_cache_interface import MambaSpec\n\nREPORT = os.getenv",
    ),
    (
        "B1_peers",
        "    if sorted(peers) != [rank // 2 * 2, rank // 2 * 2 + 1]:\n"
        '        raise RuntimeError(f"Invalid DCP KV head group {peers}")\n',
        "    dcp = cfg.parallel_config.decode_context_parallel_size\n"
        "    expected_peers = list(range(rank // dcp * dcp, rank // dcp * dcp + dcp))\n"
        "    if sorted(peers) != expected_peers:\n"
        '        raise RuntimeError(f"Invalid DCP KV head group {peers}, expected {expected_peers}")\n',
    ),
    (
        "B2_counts",
        '    if sum(x["kind"] == "main" for x in rows.values()) != 10:\n'
        '        raise RuntimeError("Expected all ten compressed QSA owners")\n'
        '    index = [x for x in rows.values() if x["kind"] == "indexer"]\n'
        '    draft = [x for x in rows.values() if x["kind"] == "draft"]\n'
        '    if len(index) != 20 or len(draft) != 5 or any(x["dtype"] != "torch.float16" for x in draft):\n'
        '        raise RuntimeError("Unexpected indexer or DFlash2 KV group")\n',
        '    main_count = sum(x["kind"] == "main" for x in rows.values())\n'
        "    if main_count < 10:\n"
        '        raise RuntimeError(f"Expected at least ten compressed QSA owners, got {main_count}")\n'
        '    index = [x for x in rows.values() if x["kind"] == "indexer"]\n'
        '    draft = [x for x in rows.values() if x["kind"] == "draft"]\n'
        '    spec_method = getattr(cfg.speculative_config, "method", None)\n'
        "    bad_draft = (\n"
        '        (spec_method == "dflash" and (len(draft) != 5 or any(x["dtype"] != "torch.float16" for x in draft)))\n'
        "        or (spec_method is None and len(draft) != 0)\n"
        "    )\n"
        "    if len(index) < 20 or bad_draft:\n"
        "        raise RuntimeError(\n"
        '            f"Unexpected indexer ({len(index)}) or draft ({len(draft)}, method={spec_method}) KV group"\n'
        "        )\n",
    ),
    (
        "B3_mamba_state",
        "            else:\n"
        '                kind = "state" if val.dtype == torch.int8 else "draft"\n',
        "            else:\n"
        '                kind = "state" if isinstance(spec, MambaSpec) or val.dtype == torch.int8 else "draft"\n',
    ),
]


def _edit(text, name, old, new):
    old_hits = text.count(old)
    new_hits = text.count(new)
    if old_hits == 1 and new_hits == 0:
        return text.replace(old, new, 1), True
    if old_hits == 0 and new_hits == 1:
        return text, False
    print("SM75_NVFP4_EDIT_MISS %s old=%d new=%d" % (name, old_hits, new_hits))
    return None, False


def _apply_file(path, edits):
    text = path.read_text(encoding="utf-8")
    changed = False
    for name, old, new in edits:
        text, edited = _edit(text, name, old, new)
        if text is None:
            return False
        changed = changed or edited
    if changed:
        path.write_text(text, encoding="utf-8", newline="\n")
    return True


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_nvfp4_unlock.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    qsa_path = site / QSA_REL
    ops_qsa_path = site / OPS_QSA_REL
    kv_report_path = site / KV_REPORT_REL
    for path in (qsa_path, ops_qsa_path, kv_report_path):
        if not path.is_file():
            print("SM75_NVFP4_MISS %s" % path)
            return 1

    if not _apply_file(qsa_path, QSA_EDITS):
        return 1
    if not _apply_file(ops_qsa_path, OPS_QSA_EDITS):
        return 1
    if not _apply_file(kv_report_path, KV_REPORT_EDITS):
        return 1

    qsa = qsa_path.read_text(encoding="utf-8")
    if qsa.count("num_heads * self.dcp_world_size not in (4, 8)") != 1:
        print("SM75_NVFP4_CHECK_BAD A1_hard_gate")
        return 1
    if qsa.count("self.dcp_world_size not in (2, 4) or valid_counts is not None") != 1:
        print("SM75_NVFP4_CHECK_BAD A2_attend_gate")
        return 1
    if qsa.count("self.dcp_world_size != 2") != 0:
        print("SM75_NVFP4_CHECK_BAD old_nvfp4_gates count=%d" % qsa.count("self.dcp_world_size != 2"))
        return 1
    if "SM75 NVFP4 QSA requires TP4/PCP1/DCP2" in qsa:
        print("SM75_NVFP4_CHECK_BAD old_hard_gate_message")
        return 1
    if "sc = cfg.speculative_config" not in qsa:
        print("SM75_NVFP4_CHECK_BAD speculative_config_line_lost")
        return 1

    ops_qsa = ops_qsa_path.read_text(encoding="utf-8")
    if ops_qsa.count("dcp_world_size in (2, 4)") != 1:
        print("SM75_NVFP4_CHECK_BAD A3_warmup_assert")
        return 1
    if ops_qsa.count("dcp_world_size == 2") != 0:
        print("SM75_NVFP4_CHECK_BAD old_warmup_assert count=%d" % ops_qsa.count("dcp_world_size == 2"))
        return 1

    kv_report = kv_report_path.read_text(encoding="utf-8")
    if "expected_peers" not in kv_report:
        print("SM75_NVFP4_CHECK_BAD B1_peers")
        return 1
    if "bad_draft" not in kv_report:
        print("SM75_NVFP4_CHECK_BAD B2_counts")
        return 1
    if kv_report.count("isinstance(spec, MambaSpec)") != 1:
        print("SM75_NVFP4_CHECK_BAD B3_mamba_state")
        return 1
    if kv_report.count("from vllm.v1.kv_cache_interface import MambaSpec") != 1:
        print("SM75_NVFP4_CHECK_BAD B3_import")
        return 1
    if "rank // 2 * 2" in kv_report or "Expected all ten compressed QSA owners" in kv_report:
        print("SM75_NVFP4_CHECK_BAD old_check_views")
        return 1

    import py_compile

    py_compile.compile(str(qsa_path), doraise=True)
    py_compile.compile(str(ops_qsa_path), doraise=True)
    py_compile.compile(str(kv_report_path), doraise=True)
    print(MARKER + " ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
