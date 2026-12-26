#!/usr/bin/env python3
"""Shape-gated HC sequence parallelism for the SM75 Qwen4Exp line (r20hc).

Upstream Qwen4Exp switches HC-SP on statically: every decode step shards a
1-8 token batch across all TP ranks (pure padding + collectives). Other vLLM
models (hy_v4/deepseek_v32) gate SP per step with
``is_sequence_parallel_active(enabled, num_tokens, min_tokens)``.

This patch mirrors the hy_v4 pattern for Qwen4Exp, behind
``VLLM_SM75_HCSP_SHAPED=1`` (unset = byte-identical upstream behaviour):

* model/layer compute ``hc_sp_active`` per forward from the real token count;
* SP on: existing gather/reduce_scatter flow untouched;
* SP off (static SP enabled but batch below threshold): inputs stay
  replicated, so the two deferred reductions (attention out_proj, MLP out)
  are closed with an explicit tensor-parallel all-reduce — the same math the
  static non-SP path performs inside RowParallelLinear;
* PLE (+ ngram embedding) sequence-parallel knobs follow the same boolean.

Usage: python3 apply_hcsp_shaped.py <site_packages_dir>
"""
import pathlib
import sys

MARKER = "VLLM_SM75_HCSP_SHAPED"

E_IMPORTS_DIST = (
    "imports.distributed",
    "from vllm.distributed import get_pp_group\n",
    "from vllm.distributed import (\n"
    "    get_pp_group,\n"
    "    tensor_model_parallel_all_reduce,\n"
    ")\n",
)

E_IMPORTS_SP = (
    "imports.sequence_parallel",
    "from vllm.models.common.ops.sequence_parallel import (\n"
    "    sp_all_gather,\n"
    "    sp_padding_mask,\n"
    "    sp_reduce_scatter,\n"
    "    sp_shard,\n"
    ")\n",
    "from vllm.models.common.ops.sequence_parallel import (\n"
    "    is_sequence_parallel_active,\n"
    "    sp_all_gather,\n"
    "    sp_padding_mask,\n"
    "    sp_reduce_scatter,\n"
    "    sp_shard,\n"
    ")\n"
    "\n"
    "# SM75 shaped HC-SP: skip sequence sharding below this many tokens per step\n"
    "# (decode batches stay replicated; large prefill chunks shard across TP).\n"
    "HC_SP_MIN_TOKENS = int(__import__(\"os\").environ.get(\"VLLM_SM75_HC_SP_MIN_TOKENS\", \"128\"))\n"
    "_HCSP_SHAPED = __import__(\"os\").environ.get(\"VLLM_SM75_HCSP_SHAPED\", \"0\") == \"1\"\n",
)

E_LAYER_GATE = (
    "layer.forward.gate",
    "    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:\n"
    "        if prev_block_output is None:\n"
    "            assert prev_injection is None\n"
    "        attn_hc = self.attn_hyper_connection\n",
    "    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:\n"
    "        hc_sp_active = (\n"
    "            is_sequence_parallel_active(\n"
    "                self.use_hc_sequence_parallel, positions.shape[-1], HC_SP_MIN_TOKENS\n"
    "            )\n"
    "            if _HCSP_SHAPED\n"
    "            else self.use_hc_sequence_parallel\n"
    "        )\n"
    "        if prev_block_output is None:\n"
    "            assert prev_injection is None\n"
    "        attn_hc = self.attn_hyper_connection\n",
)

E_PLE_SYNC = (
    "layer.forward.ple_sync",
    "            if input_ids is None or query_start_loc is None or ngram_context is None:\n"
    "                raise RuntimeError(\"PLE inputs were not prepared\")\n"
    "            hidden_states = self.ple(\n",
    "            if input_ids is None or query_start_loc is None or ngram_context is None:\n"
    "                raise RuntimeError(\"PLE inputs were not prepared\")\n"
    "            if _HCSP_SHAPED and self.use_hc_sequence_parallel:\n"
    "                self.ple.use_sequence_parallel = hc_sp_active\n"
    "                _pe = getattr(self.ple, \"ple_embedding\", None)\n"
    "                if _pe is not None:\n"
    "                    _pe.use_sequence_parallel = hc_sp_active\n"
    "                    _ng = getattr(_pe, \"ngram_embedding\", None)\n"
    "                    if _ng is not None:\n"
    "                        _ng.reduce_results = not hc_sp_active\n"
    "            hidden_states = self.ple(\n",
)

E_ATTN_GATHER = (
    "layer.forward.attn_gather",
    "        if self.use_hc_sequence_parallel:\n"
    "            # Positions retain the full token axis for both text and MRoPE inputs.\n"
    "            block_input = sp_all_gather(block_input)[: positions.shape[-1]]\n",
    "        if hc_sp_active:\n"
    "            # Positions retain the full token axis for both text and MRoPE inputs.\n"
    "            block_input = sp_all_gather(block_input)[: positions.shape[-1]]\n",
)

E_ATTN_RS = (
    "layer.forward.attn_reduce",
    "        mlp_hc = self.mlp_hyper_connection\n"
    "        if self.use_hc_sequence_parallel:\n"
    "            attn_out = sp_reduce_scatter(attn_out)\n",
    "        mlp_hc = self.mlp_hyper_connection\n"
    "        if hc_sp_active:\n"
    "            attn_out = sp_reduce_scatter(attn_out)\n"
    "        elif self.use_hc_sequence_parallel:\n"
    "            attn_out = tensor_model_parallel_all_reduce(attn_out)\n",
)

E_MLP_GATHER = (
    "layer.forward.mlp_gather",
    "        else:\n"
    "            if self.use_hc_sequence_parallel:\n"
    "                block_input = sp_all_gather(block_input)[: positions.shape[-1]]\n"
    "            mlp_out = self.mlp(block_input)\n"
    "            if self.use_hc_sequence_parallel:\n"
    "                assert isinstance(self.mlp, Qwen4ExpSparseMoeBlock)\n",
    "        else:\n"
    "            if hc_sp_active:\n"
    "                block_input = sp_all_gather(block_input)[: positions.shape[-1]]\n"
    "            mlp_out = self.mlp(block_input)\n"
    "            if hc_sp_active:\n"
    "                assert isinstance(self.mlp, Qwen4ExpSparseMoeBlock)\n",
)

E_MLP_RS = (
    "layer.forward.mlp_reduce",
    "                    sp_reduce_scatter(mlp_out) if reduce_output else sp_shard(mlp_out)\n"
    "                )\n",
    "                    sp_reduce_scatter(mlp_out) if reduce_output else sp_shard(mlp_out)\n"
    "                )\n"
    "            elif self.use_hc_sequence_parallel:\n"
    "                mlp_out = tensor_model_parallel_all_reduce(mlp_out)\n",
)

E_MODEL_GATE = (
    "model.forward.gate",
    "        deepstack_input_embeds: IntermediateTensors | None = None,\n"
    "    ) -> torch.Tensor | IntermediateTensors:\n"
    "        if get_pp_group().is_first_rank:\n",
    "        deepstack_input_embeds: IntermediateTensors | None = None,\n"
    "    ) -> torch.Tensor | IntermediateTensors:\n"
    "        hc_sp_active = (\n"
    "            is_sequence_parallel_active(\n"
    "                self.use_hc_sequence_parallel, positions.shape[-1], HC_SP_MIN_TOKENS\n"
    "            )\n"
    "            if _HCSP_SHAPED\n"
    "            else self.use_hc_sequence_parallel\n"
    "        )\n"
    "        if get_pp_group().is_first_rank:\n",
)

E_MODEL_ENTRY = (
    "model.forward.entry_shard",
    "            if self.use_hc_sequence_parallel:\n"
    "                if (\n"
    "                    self.use_sequence_parallel\n"
    "                    and envs.VLLM_MOE_SKIP_PADDING\n",
    "            if hc_sp_active:\n"
    "                if (\n"
    "                    self.use_sequence_parallel\n"
    "                    and envs.VLLM_MOE_SKIP_PADDING\n",
)

E_MODEL_DEEPSTACK = (
    "model.forward.deepstack_shard",
    "                if self.use_hc_sequence_parallel:\n"
    "                    deepstack_embed = sp_shard(deepstack_embed)\n",
    "                if hc_sp_active:\n"
    "                    deepstack_embed = sp_shard(deepstack_embed)\n",
)

E_MODEL_EXIT = (
    "model.forward.exit_gather",
    "        if self.use_hc_sequence_parallel:\n"
    "            if self._mtp_hidden_buffer is not None:\n",
    "        if hc_sp_active:\n"
    "            if self._mtp_hidden_buffer is not None:\n",
)

EDITS = [
    E_IMPORTS_DIST,
    E_IMPORTS_SP,
    E_LAYER_GATE,
    E_PLE_SYNC,
    E_ATTN_GATHER,
    E_ATTN_RS,
    E_MLP_GATHER,
    E_MLP_RS,
    E_MODEL_GATE,
    E_MODEL_ENTRY,
    E_MODEL_DEEPSTACK,
    E_MODEL_EXIT,
]


def main() -> int:
    site = pathlib.Path(sys.argv[1])
    model = site / "vllm/models/qwen4_exp/nvidia/model.py"
    if not model.is_file():
        raise SystemExit("unexpected layout: %s" % site)
    text = model.read_text()
    if MARKER in text:
        raise SystemExit("model.py already carries the shaped HC-SP patch")
    for name, old, new in EDITS:
        count = text.count(old)
        if count != 1:
            raise SystemExit("%s anchor count=%d (expect 1)" % (name, count))
        text = text.replace(old, new)
    model.write_text(text)
    if text.count(MARKER) != 1:
        raise SystemExit("marker count=%d (expect 1 in the env constant)" % text.count(MARKER))
    import py_compile
    py_compile.compile(str(model), doraise=True)
    print("HCSP_SHAPED_APPLIED ok (%d edits, marker x%d)" % (len(EDITS), text.count(MARKER)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
