#!/usr/bin/env python3
"""TP8 geometry gates for the SM75 Qwen4 line (build time; exactly-once edits).

Runs AFTER the upstream ``apply_main_sm75.py`` chain. Upstream tile tables were
tuned on TP4 (4 q-heads/rank, shape ``(4, 128)``); TP8 yields ``(2, 128)``.
Every edit asserts exactly one hit; a miss aborts the build.

Usage: python3 apply_tp8_gate.py <site_packages_dir>
"""
import sys
from pathlib import Path

SITE = Path(sys.argv[1])

# Each tuple: (relative file, old text, new text, marker)
EDITS = [
    (
        "vllm/models/qwen4_exp/nvidia/ops/qsa_indexer.py",
        "        and (num_heads, head_dim) == (4, 128)\n",
        "        and head_dim == 128\n"
        "        and num_heads in (2, 4)\n",
        "decode_launch",
    ),
    (
        "vllm/models/qwen4_exp/nvidia/ops/qsa_indexer.py",
        "        if q.dtype == torch.float16 and q.shape[1:] == (4, 128):\n"
        "            TILE_R = 8\n",
        "        if (\n"
        "            q.dtype == torch.float16\n"
        "            and q.shape[-1] == 128\n"
        "            and q.shape[-2] in (2, 4)\n"
        "        ):\n"
        "            TILE_R = 8\n",
        "prefill_tile",
    ),
    (
        "vllm/models/qwen4_exp/nvidia/ops/qsa_indexer.py",
        "    if (\n"
        "        q.dtype == torch.float16\n"
        "        and q.shape[1:] == (4, 128)\n"
        "        and rows >= 1024\n"
        "        and rows % 64 == 0\n"
        "        and max_seq_len >= 16384\n"
        "        and current_platform.get_device_capability() == (7, 5)\n"
        "    ):\n"
        "        from vllm.distributed.parallel_state import get_tp_group\n"
        "\n"
        "        tp_group = get_tp_group()\n"
        "        if tp_group.world_size in (2, 4):\n"
        "            group = tp_group\n"
        "            shard_rows = rows // group.world_size\n"
        "            shard_start = group.rank_in_group * shard_rows\n"
        "            shard_end = shard_start + shard_rows\n",
        "    if (\n"
        "        q.dtype == torch.float16\n"
        "        and q.shape[-1] == 128\n"
        "        and q.shape[-2] in (2, 4)\n"
        "        and rows >= 1024\n"
        "        and rows % 64 == 0\n"
        "        and max_seq_len >= 16384\n"
        "        and current_platform.get_device_capability() == (7, 5)\n"
        "    ):\n"
        "        from vllm.distributed.parallel_state import get_tp_group\n"
        "\n"
        "        tp_group = get_tp_group()\n"
        "        if tp_group.world_size in (2, 4, 8):\n"
        "            # rows % 64 == 0 already guarantees divisibility for ws<=8;\n"
        "            # the assert keeps the shard mapping honest if that changes.\n"
        "            assert rows % tp_group.world_size == 0, (\n"
        "                \"SM75_TP8_GATE_FAIL rows=%d world=%d\"\n"
        "                % (rows, tp_group.world_size)\n"
        "            )\n"
        "            shard_rows = rows // tp_group.world_size\n"
        "            if shard_rows >= 1024:\n"
        "                group = tp_group\n"
        "                shard_start = group.rank_in_group * shard_rows\n"
        "                shard_end = shard_start + shard_rows\n",
        "prefill_shard",
    ),
    (
        "vllm/models/qwen4_exp/nvidia/qsa.py",
        "        self.total_num_heads = int(config.num_attention_heads)\n"
        "        if self.total_num_heads % tp_size:\n"
        "            raise ValueError(\"QSA attention heads must be divisible by TP size\")\n"
        "        self.num_heads = self.total_num_heads // tp_size\n",
        "        self.total_num_heads = int(config.num_attention_heads)\n"
        "        if self.total_num_heads % tp_size:\n"
        "            raise ValueError(\"QSA attention heads must be divisible by TP size\")\n"
        "        self.num_heads = self.total_num_heads // tp_size\n"
        "        # vllm-sm75 TP8 gate (fail-closed): the upstream tile tables were\n"
        "        # tuned on TP4 (4 q-heads/rank); FP16 on SM75 must resolve to\n"
        "        # (2|4, 128). Anything else means the TP8 patch chain broke.\n"
        "        if (\n"
        "            current_platform.get_device_capability() == (7, 5)\n"
        "            and model_config.dtype == torch.float16\n"
        "        ):\n"
        "            if tp_size not in (2, 4, 8) or self.num_heads not in (2, 4):\n"
        "                raise RuntimeError(\n"
        "                    \"SM75_TP8_GATE_FAIL tp=%d q_heads_per_rank=%d\"\n"
        "                    % (tp_size, self.num_heads)\n"
        "                )\n"
        "            if not getattr(type(self), \"_sm75_tp8_logged\", False):\n"
        "                type(self)._sm75_tp8_logged = True\n"
        "                print(\n"
        "                    \"SM75 TP8 GEOMETRY tp=%d q_per_rank=%d head_dim=%d\"\n"
        "                    % (\n"
        "                        tp_size,\n"
        "                        self.num_heads,\n"
        "                        int(config.head_dim or self.hidden_size // self.total_num_heads),\n"
        "                    ),\n"
        "                    flush=True,\n"
        "                )\n",
        "qsa_geometry",
    ),
]


def main() -> int:
    for rel, old, new, marker in EDITS:
        path = SITE / rel
        text = path.read_text(encoding="utf-8")
        hits = text.count(old)
        if hits != 1:
            print("TP8_EDIT_MISS %s marker=%s hits=%d" % (rel, marker, hits))
            return 1
        path.write_text(text.replace(old, new), encoding="utf-8")
        print("TP8_EDIT_OK %s marker=%s" % (rel, marker))
    print("TP8_GATE_APPLIED edits=%d" % len(EDITS))
    return 0


if __name__ == "__main__":
    sys.exit(main())
