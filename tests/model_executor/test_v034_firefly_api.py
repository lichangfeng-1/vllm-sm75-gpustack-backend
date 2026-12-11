"""Exercise the SM75 Firefly adapter against the v0.34 Marlin API without CUDA.

由 test_v030_firefly_api.py 重写（0.34 语义・Task 2.10・v030 件留树作历史对照不删）。
0.34 差异（现读 marlin.py 生产件）：_ff_hybrid_linear 去 input_global_scale、
增 w_natural/w_zp_exp/bias_clean/idec_max_m 四参；decode 分两支（自然布局 M<=IDEC_MAX_M
走自研 idecode_gemv・否则上游 Marlin）；prefill dequant 增 natural/wzp_fp16 kwargs；
apply_weights 传 21 参（envs.VLLM_FIREFLY_IDEC_MAX_M 新消费）。

The overlay is not a complete importable vLLM checkout. Extract the production
functions and execute them with strict boundary doubles, so a removed upstream
argument or attribute fails on machines without PyTorch as well.
"""

from __future__ import annotations

import ast
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

SOURCE = Path(__file__).resolve().parents[2] / "vllm/model_executor/kernels/linear/mixed_precision/marlin.py"


class Tensor:
    dtype = "float16"
    device = "cuda"

    def __init__(self, shape=(1, 128)):
        self.shape = shape
        self.data = self

    def numel(self):
        total = 1
        for size in self.shape:
            total *= size
        return total

    def reshape(self, *shape):
        return self


def load_functions(namespace):
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    body = [ast.ImportFrom(module="__future__", names=[ast.alias(name="annotations")], level=0)]
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == "_ff_hybrid_linear":
            node.decorator_list = []
            body.append(node)
        if isinstance(node, ast.ClassDef) and node.name == "MarlinLinearKernel":
            body.extend(method for method in node.body if isinstance(method, ast.FunctionDef) and method.name in {"_firefly_enabled", "apply_weights"})
    module = ast.fix_missing_locations(ast.Module(body=body, type_ignores=[]))
    exec(compile(module, str(SOURCE), "exec"), namespace)
    return namespace


@pytest.fixture
def api():
    result = Tensor((1, 64))

    # 严格 v0.34 签名：无 input_global_scale/input_dtype（legacy kwarg 传入即 TypeError）。
    def marlin(*, input, weight, weight_scale, weight_zp, workspace, wtype,
               input_size_per_partition, output_size_per_partition, bias=None):
        assert input_size_per_partition == 128
        assert output_size_per_partition == 64
        return result

    namespace = {
        "torch": SimpleNamespace(float16="float16", bfloat16="bfloat16", empty=lambda *a, **k: Tensor((0,))),
        "scalar_types": SimpleNamespace(uint4="uint4", uint4b8="uint4b8"),
        "firefly_active_int4": lambda: True,
        "envs": SimpleNamespace(VLLM_FIREFLY_MIN_M=16, VLLM_FIREFLY_DEQUANT_MODEL="fast",
                                VLLM_FIREFLY_IDEC_MAX_M=4),
        "apply_gptq_marlin_linear": Mock(side_effect=marlin),
        "dequant_marlin_to_int8_cached": Mock(return_value="int8-weights"),
        "int8_prefill_linear": Mock(return_value=result),
        "idecode_gemv": Mock(return_value=result),
        "logger": SimpleNamespace(warning_once=Mock()),
        "result": result,
    }
    return load_functions(namespace)


def config(**changes):
    values = dict(weight_type="uint4b8", act_type="float16", zero_points=False,
                  partition_weight_shape=(128, 64))
    values.update(changes)
    return SimpleNamespace(**values)


@pytest.mark.parametrize("legacy,enabled", [(None, True), (False, True), (True, False)])
def test_gate_accepts_v034_config_without_has_g_idx(api, legacy, enabled):
    cfg = config()
    if legacy is not None:
        cfg.has_g_idx = legacy
    assert api["_firefly_enabled"](SimpleNamespace(config=cfg)) is enabled


def invoke_hybrid(api, x, *, w_natural=False, idec_max_m=4, w_zp_exp=None, bias_clean=None):
    return api["_ff_hybrid_linear"](
        x=x, w_q=Tensor(), w_s_marlin=Tensor(), w_zp_marlin=Tensor((0,)),
        workspace=Tensor(), bias=Tensor((0,)),
        w_s_clean=Tensor(), w_zp_clean=Tensor((0,)), c_n=Tensor(),
        size_k=128, size_n=64, padded_k=128, padded_n=64, gs=128, min_m=16,
        has_zp=False, use_recip=True,
        w_natural=w_natural, w_zp_exp=w_zp_exp if w_zp_exp is not None else Tensor((0,)),
        bias_clean=bias_clean if bias_clean is not None else Tensor((0,)),
        idec_max_m=idec_max_m,
    )


def test_hybrid_decode_marlin_layout_calls_v034_marlin_signature(api):
    assert invoke_hybrid(api, Tensor((1, 128))) is api["result"]
    api["apply_gptq_marlin_linear"].assert_called_once()
    api["dequant_marlin_to_int8_cached"].assert_not_called()
    api["idecode_gemv"].assert_not_called()


def test_hybrid_decode_natural_small_m_calls_idecode_gemv(api):
    zp_exp = Tensor((8,))
    bias_clean = Tensor((64,))
    assert invoke_hybrid(api, Tensor((1, 128)), w_natural=True, idec_max_m=4,
                         w_zp_exp=zp_exp, bias_clean=bias_clean) is api["result"]
    api["idecode_gemv"].assert_called_once()
    kwargs = api["idecode_gemv"].call_args.kwargs
    assert kwargs["wzp"] is zp_exp and kwargs["bias"] is bias_clean
    api["apply_gptq_marlin_linear"].assert_not_called()
    api["dequant_marlin_to_int8_cached"].assert_not_called()


def test_hybrid_decode_natural_over_max_m_warns_and_falls_back_to_marlin(api):
    assert invoke_hybrid(api, Tensor((8, 128)), w_natural=True, idec_max_m=4) is api["result"]
    api["logger"].warning_once.assert_called_once()
    api["apply_gptq_marlin_linear"].assert_called_once()
    api["idecode_gemv"].assert_not_called()


def test_hybrid_prefill_keeps_int8_dispatch_with_v034_kwargs(api):
    x = Tensor((32, 128))
    assert invoke_hybrid(api, x) is api["result"]
    api["apply_gptq_marlin_linear"].assert_not_called()
    api["idecode_gemv"].assert_not_called()
    api["int8_prefill_linear"].assert_called_once()
    kwargs = api["dequant_marlin_to_int8_cached"].call_args.kwargs
    assert kwargs["w_zp"] is None and kwargs["use_recip"] is True
    assert kwargs["natural"] is False and kwargs["wzp_fp16"] is None


def test_hybrid_prefill_natural_passes_expanded_zp(api):
    zp_exp = Tensor((8,))
    zp_clean = Tensor((8,))
    api["_ff_hybrid_linear"](
        x=Tensor((32, 128)), w_q=Tensor(), w_s_marlin=Tensor(), w_zp_marlin=Tensor((0,)),
        workspace=Tensor(), bias=Tensor((0,)),
        w_s_clean=Tensor(), w_zp_clean=zp_clean, c_n=Tensor(),
        size_k=128, size_n=64, padded_k=128, padded_n=64, gs=128, min_m=16,
        has_zp=False, use_recip=True,
        w_natural=True, w_zp_exp=zp_exp, bias_clean=Tensor((0,)), idec_max_m=4,
    )
    kwargs = api["dequant_marlin_to_int8_cached"].call_args.kwargs
    assert kwargs["natural"] is True and kwargs["wzp_fp16"] is zp_exp
    assert kwargs["w_zp"] is zp_clean


@pytest.mark.parametrize("enabled", [False, True])
def test_apply_weights_uses_three_weight_tuple_without_legacy_fields(api, enabled):
    layer = SimpleNamespace(_firefly_ws=Tensor(), _firefly_c_n=Tensor(),
                            _firefly_padded_k=128, _firefly_padded_n=64,
                            _firefly_gs=128, _ff_natural_layout=False)
    kernel = SimpleNamespace(config=config(), workspace=Tensor(),
                             _firefly_enabled=lambda: enabled,
                             _get_weight_params=lambda layer: (Tensor(), Tensor(), Tensor((0,))))
    assert api["apply_weights"](kernel, layer, Tensor()) is api["result"]
    api["apply_gptq_marlin_linear"].assert_called_once()
    api["idecode_gemv"].assert_not_called()