#!/usr/bin/env python3
"""E4 batch-sharded sampling thin layer (window D, adopted candidate).

Two edits on the sealed 0.35.0 base (verified once each in r25all):
* vllm/models/qwen4_exp/nvidia/model.py: add ``compute_logits_local`` to
  ``Qwen4ExpForCausalLM`` (``skip_gather=True``).  The multimodal wrapper
  inherits it through MRO.
* vllm/config/vllm.py ``_validate_batch_sharded_sampling``:
  - when ``enable_batch_sharded_sampling`` is None (flag not passed) and
    ``VLLM_SM75_BATCH_SHARDED_SAMPLING=1`` is present in env (backfilled by
    the config pack profile) on SM75 with TP>1 -> auto-enable it; blockers
    demote to off instead of failing startup;
  - the ``max_num_seqs < tp_size`` blocker is skipped on SM75 (even seqs=1
    cuts lm_head traffic) -- same relaxation as the window D container patch.

Usage: python3 apply_sm75_e4.py <site_packages_dir>
"""
import sys
from pathlib import Path

MARKER_MODEL = "SM75_E4_BSS_MODEL"
MARKER_VLLM = "SM75_E4_BSS_VLLM"

MODEL_OLD = (
    "    def compute_logits(self, hidden_states: torch.Tensor) -> torch.Tensor | None:\n"
    "        return self.logits_processor(self.lm_head, hidden_states)\n"
)

MODEL_NEW = (
    "    def compute_logits(self, hidden_states: torch.Tensor) -> torch.Tensor | None:\n"
    "        return self.logits_processor(self.lm_head, hidden_states)\n"
    "\n"
    "    def compute_logits_local(self, hidden_states: torch.Tensor) -> torch.Tensor:\n"
    "        # SM75_E4_BSS_MODEL: batch-sharded sampling local logits (skip gather).\n"
    "        return self.logits_processor(self.lm_head, hidden_states, skip_gather=True)\n"
)

VLLM_OLD = (
    "        if not self.parallel_config.enable_batch_sharded_sampling:\n"
    "            # Default to False if not set.\n"
    "            self.parallel_config.enable_batch_sharded_sampling = False\n"
    "            return\n"
    "\n"
    "        blockers: list[str] = []\n"
    "        tp_size = self.parallel_config.tensor_parallel_size\n"
    "\n"
    "        if tp_size <= 1:\n"
    '            blockers.append("tensor_parallel_size is 1, so there is nothing to shard")\n'
    "        elif self.scheduler_config.max_num_seqs < tp_size:\n"
)

VLLM_NEW = (
    "        # SM75_E4_BSS_VLLM: config-pack auto-enable + SM75 seqs blocker relax.\n"
    "        auto_requested = False\n"
    "        if self.parallel_config.enable_batch_sharded_sampling is None:\n"
    '            if (os.environ.get("VLLM_SM75_BATCH_SHARDED_SAMPLING", "0") == "1"\n'
    "                    and current_platform.is_device_capability(75)\n"
    "                    and self.parallel_config.tensor_parallel_size > 1):\n"
    "                auto_requested = True\n"
    "                self.parallel_config.enable_batch_sharded_sampling = True\n"
    "        if not self.parallel_config.enable_batch_sharded_sampling:\n"
    "            # Default to False if not set.\n"
    "            self.parallel_config.enable_batch_sharded_sampling = False\n"
    "            return\n"
    "\n"
    "        blockers: list[str] = []\n"
    "        tp_size = self.parallel_config.tensor_parallel_size\n"
    "\n"
    "        if tp_size <= 1:\n"
    '            blockers.append("tensor_parallel_size is 1, so there is nothing to shard")\n'
    "        elif (not current_platform.is_device_capability(75)\n"
    "              and self.scheduler_config.max_num_seqs < tp_size):\n"
)

VLLM_RAISE_OLD = (
    "        if blockers:\n"
    "            raise ValueError(\n"
    '                "Batch-sharded sampling was explicitly enabled via "\n'
)

VLLM_RAISE_NEW = (
    "        if blockers:\n"
    "            if auto_requested:\n"
    "                self.parallel_config.enable_batch_sharded_sampling = False\n"
    "                return\n"
    "            raise ValueError(\n"
    '                "Batch-sharded sampling was explicitly enabled via "\n'
)


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: apply_sm75_e4.py <site_packages_dir>")
        return 2
    site = Path(sys.argv[1])
    model = site / "vllm/models/qwen4_exp/nvidia/model.py"
    vllm_cfg = site / "vllm/config/vllm.py"
    for path in (model, vllm_cfg):
        if not path.is_file():
            print("SM75_E4_MISS %s" % path)
            return 1

    mtext = model.read_text(encoding="utf-8")
    if MARKER_MODEL not in mtext:
        hits = mtext.count(MODEL_OLD)
        if hits != 1:
            print("SM75_E4_MODEL_EDIT_MISS hits=%d" % hits)
            return 1
        mtext = mtext.replace(MODEL_OLD, MODEL_NEW)
        model.write_text(mtext, encoding="utf-8", newline="\n")
    if model.read_text(encoding="utf-8").count(MARKER_MODEL) != 1:
        print("SM75_E4_MODEL_MARKER_BAD")
        return 1

    vtext = vllm_cfg.read_text(encoding="utf-8")
    if MARKER_VLLM not in vtext:
        for name, old, new in (
            ("validate_head", VLLM_OLD, VLLM_NEW),
            ("validate_raise", VLLM_RAISE_OLD, VLLM_RAISE_NEW),
        ):
            hits = vtext.count(old)
            if hits != 1:
                print("SM75_E4_VLLM_EDIT_MISS marker=%s hits=%d" % (name, hits))
                return 1
            vtext = vtext.replace(old, new)
        vllm_cfg.write_text(vtext, encoding="utf-8", newline="\n")
    vtext = vllm_cfg.read_text(encoding="utf-8")
    if vtext.count(MARKER_VLLM) != 1:
        print("SM75_E4_VLLM_MARKER_BAD count=%d" % vtext.count(MARKER_VLLM))
        return 1

    import py_compile

    py_compile.compile(str(model), doraise=True)
    py_compile.compile(str(vllm_cfg), doraise=True)
    print("SM75_E4_APPLIED ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
