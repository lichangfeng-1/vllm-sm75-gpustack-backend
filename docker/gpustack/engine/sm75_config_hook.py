#!/usr/bin/env python3
"""SM75 config pack hook (build time, 10c): call vllm_sm75.bind(vllm_config)
before general plugins load in every process, and before VllmConfig validates
on the API server.

Three anchors in the sealed 0.35.0 base (verified once each):
* vllm/v1/worker/worker_base.py  (init_worker, before load_general_plugins)
* vllm/v1/engine/core.py         (EngineCore.__init__, before load_general_plugins)
* vllm/engine/arg_utils.py       (create_engine_config, before VllmConfig(...))

The injected calls are wrapped in try/except ImportError so a missing/older
vllm_sm75 package leaves behaviour untouched.

Usage: python3 sm75_config_hook.py <site_packages_dir>
"""
import py_compile
import sys
from pathlib import Path

MARKER = "SM75_CONFIG_HOOK_APPLIED"

WORKER_OLD = (
    "        vllm_config.enable_trace_function_call_for_thread()\n"
    "\n"
    "        from vllm.plugins import load_general_plugins\n"
)

WORKER_NEW = (
    "        vllm_config.enable_trace_function_call_for_thread()\n"
    "\n"
    "        # SM75 config pack: backfill managed env before plugins/model load.\n"
    "        try:  # SM75_CONFIG_HOOK_APPLIED\n"
    "            import vllm_sm75 as _sm75_cfg\n"
    "\n"
    "            _sm75_cfg.bind(vllm_config)\n"
    "        except ImportError:\n"
    "            pass\n"
    "\n"
    "        from vllm.plugins import load_general_plugins\n"
)

CORE_OLD = (
    "        # plugins need to be loaded at the engine/scheduler level too\n"
    "        from vllm.plugins import load_general_plugins\n"
    "\n"
    "        load_general_plugins()\n"
    "\n"
    "        self.vllm_config = vllm_config\n"
)

CORE_NEW = (
    "        # SM75 config pack: backfill managed env before plugins load.\n"
    "        try:  # SM75_CONFIG_HOOK_APPLIED\n"
    "            import vllm_sm75 as _sm75_cfg\n"
    "\n"
    "            _sm75_cfg.bind(vllm_config)\n"
    "        except ImportError:\n"
    "            pass\n"
    "\n"
    "        # plugins need to be loaded at the engine/scheduler level too\n"
    "        from vllm.plugins import load_general_plugins\n"
    "\n"
    "        load_general_plugins()\n"
    "\n"
    "        self.vllm_config = vllm_config\n"
)

ARG_OLD = (
    "        config = VllmConfig(\n"
    "            model_config=model_config,\n"
    "            cache_config=cache_config,\n"
    "            parallel_config=parallel_config,\n"
)

ARG_NEW = (
    "        # SM75 config pack: resolve VLLM_SM75_CONFIG from the model/parallel\n"
    "        # config before VllmConfig validates batch-sharded sampling etc.\n"
    "        try:  # SM75_CONFIG_HOOK_APPLIED\n"
    "            import vllm_sm75 as _sm75_cfg\n"
    "\n"
    "            class _Sm75CfgShim:\n"
    "                pass\n"
    "\n"
    "            _sm75_shim = _Sm75CfgShim()\n"
    "            _sm75_shim.model_config = model_config\n"
    "            _sm75_shim.parallel_config = parallel_config\n"
    "            _sm75_cfg.bind(_sm75_shim)\n"
    "        except ImportError:\n"
    "            pass\n"
    "\n"
    "        config = VllmConfig(\n"
    "            model_config=model_config,\n"
    "            cache_config=cache_config,\n"
    "            parallel_config=parallel_config,\n"
)

EDITS = (
    ("vllm/v1/worker/worker_base.py", WORKER_OLD, WORKER_NEW),
    ("vllm/v1/engine/core.py", CORE_OLD, CORE_NEW),
    ("vllm/engine/arg_utils.py", ARG_OLD, ARG_NEW),
)


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: sm75_config_hook.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    for rel, old, new in EDITS:
        target = site / rel
        if not target.is_file():
            print("SM75_HOOK_MISS file=%s" % rel)
            return 1
        text = target.read_text(encoding="utf-8")
        if MARKER in text:
            print("SM75_HOOK_ALREADY file=%s" % rel)
            continue
        hits = text.count(old)
        if hits != 1:
            print("SM75_HOOK_EDIT_MISS file=%s hits=%d" % (rel, hits))
            return 1
        text = text.replace(old, new)
        target.write_text(text, encoding="utf-8", newline="\n")
        py_compile.compile(str(target), doraise=True)
        if text.count(MARKER) != 1:
            print("SM75_HOOK_MARKER_BAD file=%s count=%d" % (rel, text.count(MARKER)))
            return 1
        print("SM75_HOOK_OK file=%s" % rel)
    print("SM75_CONFIG_HOOK_DONE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
