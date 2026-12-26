#!/usr/bin/env python3
"""Runtime ABI and vLLM 0.34 contract probe for the pinned LMCache 0.5.8 wheel."""
from __future__ import annotations

import argparse
import ast
import hashlib
import importlib.metadata as metadata
import json
from pathlib import Path
from types import SimpleNamespace

import torch
from vllm.v1.kv_cache_interface import AttentionSpec, UniformTypeKVCacheSpecs

import lmcache.cuda_ops
import lmcache.lmcache_native
import lmcache.integration.vllm.lmcache_mp_connector
import lmcache.v1.multiprocess.http_server
from lmcache.integration.vllm import kv_cache_group_edits as edits

ROOT = Path(__file__).resolve().parent
MANIFEST = json.loads((ROOT / "canonical-058.json").read_text(encoding="utf-8"))


def run(*, require_gpu: bool = False) -> dict:
    result = {
        "lmcache": metadata.version("lmcache"),
        "vllm": metadata.version("vllm"),
        "torch": torch.__version__,
        "cuda": torch.version.cuda,
        "imports": {},
    }
    for module in (
        "lmcache.cuda_ops",
        "lmcache.lmcache_native",
        "lmcache.integration.vllm.lmcache_mp_connector",
        "lmcache.v1.multiprocess.http_server",
    ):
        result["imports"][module] = True
    attention = AttentionSpec(block_size=400, num_kv_heads=2, head_size=8,
                              dtype=torch.float16, tokens_per_state=1)
    compressed = AttentionSpec(block_size=400, num_kv_heads=2, head_size=8,
                               dtype=torch.float16, tokens_per_state=2)
    result["tokens_per_state_1_uncompressed"] = not edits._declares_slot_compression(attention)
    result["tokens_per_state_2_compressed"] = edits._declares_slot_compression(compressed)
    wrapper = UniformTypeKVCacheSpecs(block_size=400, kv_cache_specs={"layer": attention})
    try:
        wrapper.tokens_per_state
    except NotImplementedError:
        result["wrapper_property_raises_as_expected"] = True
    else:
        result["wrapper_property_raises_as_expected"] = False
    original_validate = edits.validate_kv_cache_groups
    edits.validate_kv_cache_groups = lambda _config: None
    try:
        group = SimpleNamespace(kv_cache_spec=wrapper, layer_names=["layer"])
        config = SimpleNamespace(has_mamba_layers=True, kv_cache_groups=[group])
        cache = {"layer": torch.empty((4, 2, 400, 8), dtype=torch.float16)}
        output = edits.apply_kv_cache_group_edits(config, cache, {"kv_layout": "BLNHC"})
        result["wrapper_unwrapped_apply_ok"] = output.keys() == cache.keys()
    finally:
        edits.validate_kv_cache_groups = original_validate
    connector_path = Path(lmcache.integration.vllm.lmcache_mp_connector.__file__)
    connector_bytes = connector_path.read_bytes()
    result["connector_path"] = str(connector_path)
    result["connector_sha256"] = hashlib.sha256(connector_bytes).hexdigest()
    vllm_output = Path(__import__("vllm.v1.core.sched.output", fromlist=["x"]).__file__)
    fields = set()
    for node in ast.parse(vllm_output.read_text(encoding="utf-8")).body:
        if isinstance(node, ast.ClassDef) and node.name == "CachedRequestData":
            fields.update(item.target.id for item in node.body
                          if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name))
    direct, optional = set(), set()
    for node in ast.walk(ast.parse(connector_bytes.decode("utf-8"))):
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "cached_reqs":
            direct.add(node.attr)
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "getattr"
                and len(node.args) >= 2 and isinstance(node.args[0], ast.Name)
                and node.args[0].id == "cached_reqs" and isinstance(node.args[1], ast.Constant)):
            optional.add(node.args[1].value)
    result["cached_reqs_direct_refs"] = sorted(direct)
    result["cached_reqs_optional_refs"] = sorted(optional)
    result["missing_direct_fields"] = sorted(direct - fields)
    result["resumed_ids_optional_default"] = "resumed_req_ids" in optional
    if require_gpu:
        if not torch.cuda.is_available() or torch.cuda.device_count() != 8:
            raise RuntimeError("production ABI probe requires exactly 8 visible CUDA devices")
        result["gpu_capabilities"] = [list(torch.cuda.get_device_capability(i)) for i in range(8)]
        result["sm75_ok"] = all(cap == [7, 5] for cap in result["gpu_capabilities"])
    else:
        result["gpu_capabilities"] = "not-required-in-build"
        result["sm75_ok"] = "pending-existing-eight-card-evidence"
    build = MANIFEST["build"]
    result["ok"] = all((
        result["lmcache"] == "0.5.8",
        result["vllm"] == "0.34.0",
        result["torch"] == "2.14.0+cu130",
        result["cuda"] == "13.0",
        all(result["imports"].values()),
        result["tokens_per_state_1_uncompressed"],
        result["tokens_per_state_2_compressed"],
        result["wrapper_property_raises_as_expected"],
        result["wrapper_unwrapped_apply_ok"],
        result["connector_sha256"] == build["wheelMembers"]["lmcache/integration/vllm/lmcache_mp_connector.py"],
        not result["missing_direct_fields"],
        result["resumed_ids_optional_default"],
        result["sm75_ok"] is not False,
    ))
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build-no-gpu", action="store_true")
    parser.add_argument("--require-gpu", action="store_true")
    args = parser.parse_args()
    result = run(require_gpu=args.require_gpu)
    print(json.dumps(result, ensure_ascii=False, indent=1))
    return 0 if result["ok"] else 3


if __name__ == "__main__":
    raise SystemExit(main())
