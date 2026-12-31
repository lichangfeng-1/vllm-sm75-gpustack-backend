#!/usr/bin/env python3
"""Extend the 0.35 SM75 Qwen4 DFlash2 gate to Qwen4Exp + TP8 + HC-SP + aux guard.

v2 of apply_dflash_gate.py (v1 kept untouched). Five env-gated anchors, all
under VLLM_SM75_QWEN4_DFLASH=1 (default off = stock behavior byte-identical):

  config.py  (a) arch: admit Qwen4ExpForConditionalGeneration
             (b) tp:   admit tensor_parallel_size == 8
             (c) hcsp: admit enable_hc_sp only when VLLM_SM75_HCSP_SHAPED=1
  model.py   (d) next-mix tap semantics for Qwen4Exp
             (e) aux-capture guard: allow HC-SP only when env=1 and
                 VLLM_SM75_HCSP_SHAPED=1; PP != 1 still raises

Usage: python3 apply_dflash_gate_v2.py <site-packages>
"""
import pathlib
import sys

ARCH_OLD = '                and model_config.architecture == "Qwen4MoeForConditionalGeneration"\n'
ARCH_NEW = (
    '                and (model_config.architecture == "Qwen4MoeForConditionalGeneration"\n'
    '                     or (__import__("os").environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
    '                         and model_config.architecture == "Qwen4ExpForConditionalGeneration"))\n'
)

TP_OLD = "                and parallel_config.tensor_parallel_size in (2, 4)\n"
TP_NEW = (
    "                and (parallel_config.tensor_parallel_size in (2, 4)\n"
    '                     or (__import__("os").environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
    "                         and parallel_config.tensor_parallel_size == 8))\n"
)

GATE_HCSP_OLD = "                and not parallel_config.enable_hc_sp\n"
GATE_HCSP_NEW = (
    "                and (not parallel_config.enable_hc_sp\n"
    '                     or (__import__("os").environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
    '                         and __import__("os").environ.get("VLLM_SM75_HCSP_SHAPED", "0") == "1"))\n'
)

NEXTMIX_OLD = '        next_mix = self.model_config.architecture == "Qwen4MoeForConditionalGeneration"\n'
NEXTMIX_NEW = (
    "        next_mix = (\n"
    '            self.model_config.architecture == "Qwen4MoeForConditionalGeneration"\n'
    "            or (\n"
    '                __import__("os").environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
    '                and self.model_config.architecture == "Qwen4ExpForConditionalGeneration"\n'
    "            )\n"
    "        )\n"
)

HCSP_GUARD_OLD = "        if decoder.use_hc_sequence_parallel or get_pp_group().world_size != 1:\n"
HCSP_GUARD_NEW = (
    "        if (decoder.use_hc_sequence_parallel and not (\n"
    '                __import__("os").environ.get("VLLM_SM75_QWEN4_DFLASH", "0") == "1"\n'
    '                and __import__("os").environ.get("VLLM_SM75_HCSP_SHAPED", "0") == "1")) \\\n'
    "                or get_pp_group().world_size != 1:\n"
)


def main() -> int:
    site = pathlib.Path(sys.argv[1])
    cfg = site / "vllm/model_executor/models/config.py"
    mdl = site / "vllm/models/qwen4_exp/nvidia/model.py"
    if not cfg.is_file() or not mdl.is_file():
        raise SystemExit("unexpected layout: %s" % site)
    text = cfg.read_text()
    if "VLLM_SM75_QWEN4_DFLASH" in text:
        raise SystemExit("config.py gate already extended")
    for name, anchor in (("arch", ARCH_OLD), ("tp", TP_OLD), ("hcsp", GATE_HCSP_OLD)):
        if text.count(anchor) != 1:
            raise SystemExit("%s anchor count=%d" % (name, text.count(anchor)))
    text = text.replace(ARCH_OLD, ARCH_NEW)
    text = text.replace(TP_OLD, TP_NEW)
    text = text.replace(GATE_HCSP_OLD, GATE_HCSP_NEW)
    cfg.write_text(text)
    if cfg.read_text().count("VLLM_SM75_QWEN4_DFLASH") != 3:
        raise SystemExit("config.py gate insertion failed")
    mtext = mdl.read_text()
    if "VLLM_SM75_QWEN4_DFLASH" in mtext:
        raise SystemExit("model.py already carries the next-mix/hcsp extension")
    for name, anchor in (("next_mix", NEXTMIX_OLD), ("hcsp_guard", HCSP_GUARD_OLD)):
        if mtext.count(anchor) != 1:
            raise SystemExit("%s anchor count=%d" % (name, mtext.count(anchor)))
    mtext = mtext.replace(NEXTMIX_OLD, NEXTMIX_NEW)
    mtext = mtext.replace(HCSP_GUARD_OLD, HCSP_GUARD_NEW)
    mdl.write_text(mtext)
    if mdl.read_text().count("VLLM_SM75_QWEN4_DFLASH") != 2:
        raise SystemExit("model.py gate insertion failed")
    import py_compile
    py_compile.compile(str(cfg), doraise=True)
    py_compile.compile(str(mdl), doraise=True)
    print("DFLASH_GATE_V2_EXTENDED ok (config.py arch/tp/hcsp + model.py next-mix/hcsp-guard)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
