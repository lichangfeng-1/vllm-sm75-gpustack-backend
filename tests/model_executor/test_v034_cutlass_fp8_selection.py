"""CUTLASS FP8 capability gate coverage for v0.34 (upstream #53376 absorbed).

由 test_v030_cutlass_fp8_selection.py 重写（Task 2.10・v030 件留树作历史对照不删）。
0.34 差异（现读生产件）：cutlass.py 已 upstream-absorbed（裁159・ours==theirs），
CutlassFP8ScaledMMLinearKernel.is_supported 不再消费 compute_capability 参数，
capability 门移入 w8a8_utils.cutlass_fp8_supported()（is_cuda＋实际设备 capability＋
ops.cutlass_scaled_mm_supports_fp8 build 探针）。

三层覆盖：
  ①接线门（本地 overlay 可跑）：is_supported 必须消费 cutlass_fp8_supported（门3a・
    函数存在≠被调用）——替身 True/False 两臂＋探针调一次断言。
  ②capability 真函数门（w8a8_utils.py 在位才跑）：overlay 稀疏树无该上游件⇒skip 具名
    （候镜像内完整树・selector-tests 构建期硬门）；镜像内 AST 提取真函数测 75/80/86 拒、
    89/90/120 放、None⇒-1 探针、非 CUDA 不探针。
  ③集成选择器断言（完整 vllm 树＋torch 才跑）：0.34 选择器符号在位（pristine 现读
    kernels/linear/__init__.py:459/676）；monkeypatch 点适配 w8a8_utils.ops 与
    marlin.is_fp8_marlin_supported/envs.VLLM_BATCH_INVARIANT。
"""

from __future__ import annotations

import ast
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

SOURCE = Path(__file__).resolve().parents[2] / "vllm/model_executor/kernels/linear/scaled_mm/cutlass.py"
W8A8_SOURCE = Path(__file__).resolve().parents[2] / "vllm/model_executor/layers/quantization/utils/w8a8_utils.py"


def _full_vllm_tree():
    spec = importlib.util.find_spec("vllm")
    if spec is None or not spec.origin:
        return False
    return (Path(spec.origin).parent / "model_executor/kernels/linear/__init__.py").is_file()


requires_full_tree = pytest.mark.skipif(
    not _full_vllm_tree(),
    reason="overlay 稀疏树无 kernels/linear/__init__.py・集成断言候镜像内完整树（selector-tests 构建期硬门）")


def load_is_supported(probe):
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == "CutlassFP8ScaledMMLinearKernel")
    gate = next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == "is_supported")
    gate.decorator_list = []
    module = ast.fix_missing_locations(ast.Module(body=[gate], type_ignores=[]))
    namespace = {"cutlass_fp8_supported": probe}
    exec(compile(module, str(SOURCE), "exec"), namespace)
    return namespace["is_supported"]


@pytest.mark.parametrize("probe_result,expected", [(True, True), (False, False)])
def test_is_supported_wires_cutlass_fp8_supported(probe_result, expected):
    probe = Mock(return_value=probe_result)
    supported, reason = load_is_supported(probe)(None, 75)
    assert supported is expected
    probe.assert_called_once_with()
    if expected:
        assert reason is None
    else:
        assert reason == "CUTLASS FP8 kernels not available"


def load_capability_gate(platform, probe):
    tree = ast.parse(W8A8_SOURCE.read_text(encoding="utf-8"))
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "cutlass_fp8_supported")
    module = ast.fix_missing_locations(ast.Module(body=[fn], type_ignores=[]))
    namespace = {"current_platform": platform, "ops": SimpleNamespace(cutlass_scaled_mm_supports_fp8=probe)}
    exec(compile(module, str(W8A8_SOURCE), "exec"), namespace)
    return namespace["cutlass_fp8_supported"]


@pytest.mark.skipif(not W8A8_SOURCE.is_file(),
                    reason="overlay 稀疏树无 w8a8_utils.py（上游件）・capability 真函数门候镜像内完整树")
@pytest.mark.parametrize("capability,expected", [(75, False), (80, False), (86, False), (89, True), (90, True), (120, True)])
def test_capability_gate_uses_build_probe(capability, expected):
    probe = Mock(side_effect=lambda cap: cap >= 89)
    platform = SimpleNamespace(is_cuda=lambda: True,
                               get_device_capability=lambda: SimpleNamespace(to_int=lambda: capability))
    assert load_capability_gate(platform, probe)() is expected
    probe.assert_called_once_with(capability)


@pytest.mark.skipif(not W8A8_SOURCE.is_file(),
                    reason="overlay 稀疏树无 w8a8_utils.py（上游件）・capability 真函数门候镜像内完整树")
def test_capability_none_probes_minus_one():
    probe = Mock(side_effect=lambda cap: cap >= 89)
    platform = SimpleNamespace(is_cuda=lambda: True, get_device_capability=lambda: None)
    assert load_capability_gate(platform, probe)() is False
    probe.assert_called_once_with(-1)


@pytest.mark.skipif(not W8A8_SOURCE.is_file(),
                    reason="overlay 稀疏树无 w8a8_utils.py（上游件）・capability 真函数门候镜像内完整树")
def test_non_cuda_does_not_call_cuda_probe():
    probe = Mock(side_effect=AssertionError("must not probe CUDA"))
    platform = SimpleNamespace(is_cuda=lambda: False)
    assert load_capability_gate(platform, probe)() is False
    probe.assert_not_called()


@requires_full_tree
@pytest.mark.parametrize("capability,expected", [(75, "marlin"), (80, "marlin"), (86, "marlin"), (90, "cutlass")])
def test_runtime_selector_falls_through_to_marlin(monkeypatch, capability, expected):
    # This integration assertion runs in the image; the isolated overlay can
    # still execute all gate tests on hosts without PyTorch or CUDA.
    torch = pytest.importorskip("torch")
    from vllm.model_executor.kernels.linear import (
        _POSSIBLE_FP8_KERNELS,
        CutlassFP8ScaledMMLinearKernel,
        FP8ScaledMMLinearLayerConfig,
        MarlinFP8ScaledMMLinearKernel,
        choose_scaled_mm_linear_kernel,
    )
    from vllm.model_executor.kernels.linear.scaled_mm import marlin
    from vllm.model_executor.layers.quantization.utils import w8a8_utils
    from vllm.model_executor.layers.quantization.utils.quant_utils import kFp8StaticTensorSym
    from vllm.platforms import PlatformEnum, current_platform
    import vllm.envs as envs

    monkeypatch.setattr(current_platform, "_enum", PlatformEnum.CUDA)
    monkeypatch.setattr(w8a8_utils.ops, "cutlass_scaled_mm_supports_fp8", lambda cap: cap >= 89)
    monkeypatch.setattr(current_platform, "get_device_capability",
                        lambda: SimpleNamespace(to_int=lambda: capability))
    monkeypatch.setattr(current_platform, "has_device_capability", lambda required, device_id=0: capability >= (required if isinstance(required, int) else required[0] * 10 + required[1]))
    monkeypatch.setattr(current_platform, "is_device_capability_family", lambda family, device_id=0: capability // 10 == family // 10)
    monkeypatch.setattr(current_platform, "supports_fp8", lambda: capability >= 89)
    monkeypatch.setattr(marlin, "is_fp8_marlin_supported", lambda: True)
    monkeypatch.setattr(envs, "VLLM_BATCH_INVARIANT", False)
    config = FP8ScaledMMLinearLayerConfig(
        activation_quant_key=kFp8StaticTensorSym, weight_quant_key=kFp8StaticTensorSym,
        weight_shape=(2048, 2048), input_dtype=torch.float16, out_dtype=torch.float16,
    )
    chosen = choose_scaled_mm_linear_kernel(config, _POSSIBLE_FP8_KERNELS, compute_capability=capability, quantization="fp8_w8a8")
    assert chosen is (MarlinFP8ScaledMMLinearKernel if expected == "marlin" else CutlassFP8ScaledMMLinearKernel)