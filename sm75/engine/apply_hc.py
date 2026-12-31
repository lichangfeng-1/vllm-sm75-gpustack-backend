#!/usr/bin/env python3
"""HC fusion wiring for the SM75 Qwen4 line (build time; exactly-once edits).

Three new modules (hc_fusion / hc_up_fusion / hc_gemv_next) plus four string
edits in ``nvidia/hyperconnection.py``. The 0.35 file gained SM90/SM100 paths
that the 0.34-era ours-blob does not have; this is a wiring patch, not an
overwrite. All items default off (``VLLM_SM75_HC_FUSION=0`` in code).

``common/hyperconnection.py`` stays untouched: 0.35 ``model.py`` already passes
``params_dtype`` = model dtype on SM75 (apply_main section 4), so the 0.34-era
``float16`` default change is redundant here.

Usage: python3 apply_hc.py <site_packages_dir> <hc_src_dir>
"""
import shutil
import sys
from pathlib import Path

SITE = Path(sys.argv[1])
SRC = Path(sys.argv[2])
NVIDIA = SITE / "vllm/models/qwen4_exp/nvidia"

NEW_FILES = ["hc_fusion.py", "hc_up_fusion.py", "hc_gemv_next.py"]

EDITS = [
    (
        "imports",
        "from ..common.hyperconnection import (\n"
        "    GroupedGemmaRMSNorm,\n"
        "    HyperConnectionConfig,\n"
        ")\n",
        "from ..common.hyperconnection import (\n"
        "    GroupedGemmaRMSNorm,\n"
        "    HyperConnectionConfig,\n"
        ")\n"
        "from .hc_fusion import enabled_for as hc_fusion_enabled, try_fused_down\n"
        "from .hc_up_fusion import try_fused_up\n",
    ),
    (
        "init_hook",
        "        self._use_hc_up_gate_mix_triton = not batch_invariant and (\n"
        "            hc_up_gate_mix_triton_supported(w_up, self.hc_count)\n"
        "        )\n",
        "        self._use_hc_up_gate_mix_triton = not batch_invariant and (\n"
        "            hc_up_gate_mix_triton_supported(w_up, self.hc_count)\n"
        "        )\n"
        "        from .hc_gemv_next import install_hc_candidate\n"
        "\n"
        "        install_hc_candidate(self)\n"
        "        self._use_hc_fusion = hc_fusion_enabled(self)\n",
    ),
    (
        "down_hook",
        '        """Down projection + SiLU; also returns injection logits if combined."""\n'
        "        if not self.use_combine:\n",
        '        """Down projection + SiLU; also returns injection logits if combined."""\n'
        "        fused = try_fused_down(self, xn)\n"
        "        if fused is not None:\n"
        "            return fused\n"
        "        if not self.use_combine:\n",
    ),
    (
        "up_hook",
        '        """Up projection, sigmoid gate and gated mean over the HC streams."""\n'
        "        num_tokens = xn.shape[0]\n",
        '        """Up projection, sigmoid gate and gated mean over the HC streams."""\n'
        "        fused = try_fused_up(self, lowrank, xn)\n"
        "        if fused is not None:\n"
        "            return fused\n"
        "        num_tokens = xn.shape[0]\n",
    ),
]


def main() -> int:
    for name in NEW_FILES:
        src = SRC / name
        if not src.is_file():
            print("HC_MISS %s" % name)
            return 1
        shutil.copyfile(src, NVIDIA / name)
        print("HC_NEW_FILE %s" % name)

    target = NVIDIA / "hyperconnection.py"
    text = target.read_text(encoding="utf-8")
    for marker, old, new in EDITS:
        hits = text.count(old)
        if hits != 1:
            print("HC_EDIT_MISS marker=%s hits=%d" % (marker, hits))
            return 1
        text = text.replace(old, new)
        print("HC_EDIT_OK marker=%s" % marker)
    target.write_text(text, encoding="utf-8")
    print("HC_WIRING_DONE files=%d edits=%d" % (len(NEW_FILES), len(EDITS)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
