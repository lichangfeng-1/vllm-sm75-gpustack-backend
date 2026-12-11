import ast
from pathlib import Path
from types import SimpleNamespace

SOURCE = Path(__file__).resolve().parents[1] / (
    "docker/patch-series-v8/ours/models__qwen4_exp__nvidia__hc_up_fusion.py"
)


def tensor(shape, dtype="float16", cuda=True, contiguous=True, device="cuda:0"):
    return SimpleNamespace(
        shape=shape, dtype=dtype, is_cuda=cuda, device=device,
        is_contiguous=lambda: contiguous,
    )


def load_eligible():
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "_up_eligible")
    module = ast.fix_missing_locations(ast.Module(body=[fn], type_ignores=[]))
    fake_torch = SimpleNamespace(
        float16="float16",
        cuda=SimpleNamespace(get_device_capability=lambda device: (7, 5)),
    )
    namespace = {"torch": fake_torch}
    exec(compile(module, str(SOURCE), "exec"), namespace)
    return namespace["_up_eligible"]


def test_up_projection_accepts_lowrank_m1_shape():
    eligible = load_eligible()
    assert eligible(tensor((1, 320)), tensor((10240, 320)))


def test_up_projection_rejects_wrong_input_shape_dtype_and_device():
    eligible = load_eligible()
    weight = tensor((10240, 320))
    assert not eligible(tensor((1, 10240)), weight)
    assert not eligible(tensor((2, 320)), weight)
    assert not eligible(tensor((1, 320), dtype="bfloat16"), weight)
    assert not eligible(tensor((1, 320), cuda=False), weight)
    assert not eligible(tensor((1, 320), device="cuda:1"), weight)
