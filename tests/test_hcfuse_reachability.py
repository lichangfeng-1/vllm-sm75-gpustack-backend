import ast
import dis
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "docker/patch-series-v8/ours/models__qwen4_exp__nvidia__hyperconnection.py"


def _method(tree, class_name, method_name):
    cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == class_name)
    return next(n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == method_name)


def _install_is_reachable(source):
    tree = ast.parse(source)
    init = _method(tree, "GatedResidual", "__init__")
    calls = [
        n for n in ast.walk(init)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
        and n.func.id == "install_hc_candidate"
    ]
    if len(calls) != 1:
        return False
    returns = [n for n in ast.walk(init) if isinstance(n, ast.Return)]
    module = ast.fix_missing_locations(ast.Module(body=[init], type_ignores=[]))
    code = compile(module, str(SOURCE), "exec")
    function = next(c for c in code.co_consts if hasattr(c, "co_name") and c.co_name == "__init__")
    bytecode_calls = any(
        i.opname in {"LOAD_GLOBAL", "LOAD_FAST", "LOAD_NAME"}
        and i.argval == "install_hc_candidate"
        for i in dis.get_instructions(function)
    )
    return bytecode_calls and all(call.lineno < ret.lineno for call in calls for ret in returns)


def test_hc_installer_runs_during_construction():
    assert _install_is_reachable(SOURCE.read_text(encoding="utf-8")), (
        "GatedResidual.__init__ 必须安装 HC 候选；返回语句后的调用不可达"
    )


def test_reachability_gate_rejects_installer_after_return():
    source = SOURCE.read_text(encoding="utf-8")
    broken = source.replace("        install_hc_candidate(self)\n", "")
    broken = broken.replace(
        "        return hc_gate_mix(xn, gate, self.hc_count)\n",
        "        return hc_gate_mix(xn, gate, self.hc_count)\n"
        "        install_hc_candidate(self)\n",
    )
    assert not _install_is_reachable(broken), "return 后的安装调用必须被负控抓住"
