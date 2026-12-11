import ast
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
import torch

pytest.importorskip("triton")

from vllm.models.qwen4_exp.nvidia import hc_fusion, hc_up_fusion


def fake_hc(weight):
    layer = SimpleNamespace(weight=weight)
    return SimpleNamespace(
        _use_hc_fusion=True,
        use_combine=True,
        input_mix_weight_down_block_inject=layer,
        input_mix_weight_up=layer,
    )


def compile_hook(monkeypatch, fn, tensors):
    hc_fusion._seen.clear()
    hc_up_fusion._logged = False
    monkeypatch.setattr(hc_fusion, "_linear_is_unquantized", lambda *args: True)
    with torch._subclasses.fake_tensor.FakeTensorMode():
        args = [torch.empty(shape, dtype=torch.float16) for shape in tensors]
        hc = fake_hc(args[1])
        if fn is hc_fusion.try_fused_down:
            monkeypatch.setattr(hc_fusion, "_eligible", lambda *args: True)
            call_args = (hc, args[0])
        else:
            monkeypatch.setattr(hc_up_fusion, "_up_eligible", lambda *args: True)
            call_args = (hc, args[0], args[2])
        compiled = torch.compile(fn, backend="eager", fullgraph=True)
        compiled(*call_args)


def test_activation_logs_stay_inside_custom_ops():
    root = Path(os.environ.get(
        "SM75_HCFUSE_OURS",
        Path(__file__).resolve().parents[1] / "docker/patch-series-v8/ours",
    ))
    for filename, hook, op in (
        ("models__qwen4_exp__nvidia__hc_fusion.py", "try_fused_down", "down_silu"),
        ("models__qwen4_exp__nvidia__hc_up_fusion.py", "try_fused_up", "up_mix"),
    ):
        source = root / filename
        if not source.exists():
            source = root / filename.removeprefix("models__qwen4_exp__nvidia__")
        tree = ast.parse(source.read_text(encoding="utf-8"))
        functions = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
        hook_calls = [n for n in ast.walk(functions[hook]) if isinstance(n, ast.Call)]
        assert not any(isinstance(n.func, ast.Name) and n.func.id == "print" for n in hook_calls)
        assert "_seen" not in {n.id for n in ast.walk(functions[hook]) if isinstance(n, ast.Name)}
        assert "_logged" not in {n.id for n in ast.walk(functions[hook]) if isinstance(n, ast.Name)}
        op_calls = [n for n in ast.walk(functions[op]) if isinstance(n, ast.Call)]
        assert any(isinstance(n.func, ast.Name) and n.func.id == "print" for n in op_calls)


def test_down_hook_supports_fullgraph(monkeypatch):
    compile_hook(monkeypatch, hc_fusion.try_fused_down, [(1, 10240), (336, 10240)])


def test_up_hook_supports_fullgraph(monkeypatch):
    compile_hook(monkeypatch, hc_up_fusion.try_fused_up, [(1, 320), (10240, 320), (1, 10240)])
