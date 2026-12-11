"""hc_tp_g4_negative.py 测试（G4 负控・规格 12 项 EXPECTED 派生＋门有效性自检）。

判据源：上游 14-实现计划-P1-HC切分-20261117-v4.md Task 8（:2717-3308）／:53（EXPECTED 单一真源・
  条数由集合派生・census 97 与 G4 id 集合应硬编码并配集合相等断言）／:54（每门≥2负控＋1正控・
  短路成恒真须变红）；plan v7 §七.1（:1180・G4 未实弹）／§十一 W1a 步4-5（:1505-1506）。
★真机负控须占卡⇒本件只验**本地可跑面**（结构门＋CPU 门＋自检机制）；
  GPU/8-rank/vllm 全量树门一律明标 NOT-VERIFIABLE（fail-closed・不得当绿）。
"""
import ast
import json
import pathlib
import sys

import pytest

from tools import hc_tp_g4_negative as g4


# ── EXPECTED 单一真源＋条数派生（P0-5） ──

def test_expected_off_is_only_N12():
    assert g4.EXPECTED["off"] == ["N12"]


def test_expected_on_has_16_ids():
    assert len(g4.EXPECTED["on"]) == 16
    assert len(set(g4.EXPECTED["on"])) == 16


def test_total_cases_derived_from_expected_not_hardcoded():
    total = len(g4.EXPECTED["off"]) + len(g4.EXPECTED["on"])
    assert total == 17
    assert g4.case_count("on") == len(g4.EXPECTED["on"])
    assert g4.case_count("off") == len(g4.EXPECTED["off"])


def test_spec_12_items_N1_to_N12_all_covered():
    ids = set(g4.EXPECTED["off"]) | set(g4.EXPECTED["on"])
    for i in range(1, 13):
        assert any(x == "N%d" % i or x.startswith("N%d" % i + "a")
                   or x.startswith("N%d" % i + "b") for x in ids), "N%d 缺" % i
    assert "N13" in ids          # 增设收口门


def test_on_fns_and_off_fns_match_expected_exactly():
    assert set(g4.ON_FNS) == set(g4.EXPECTED["on"])
    assert set(g4.OFF_FNS) == set(g4.EXPECTED["off"])


def test_gate_requirements_cover_every_id():
    ids = set(g4.EXPECTED["off"]) | set(g4.EXPECTED["on"])
    assert set(g4.GATE_REQ) == ids


# ── check() 哨兵纪律（只捕获预期异常类型＋消息关键字・其它一律 FAIL） ──

def setup_function(fn):
    g4.RESULTS.clear()


def test_check_positive_no_exception():
    g4.check("X", "x", lambda: None)
    assert g4.RESULTS[-1]["ok"] is True


def test_check_catches_expected_exception_and_msg():
    def boom():
        raise RuntimeError("collective missing")
    g4.check("X", "x", boom, expect_exc=RuntimeError, expect_msg="collective")
    assert g4.RESULTS[-1]["ok"] is True
    assert g4.RESULTS[-1]["caught"] == "RuntimeError"


def test_check_rejects_wrong_exception_type():
    def boom():
        raise ValueError("collective missing")
    g4.check("X", "x", boom, expect_exc=RuntimeError, expect_msg="collective")
    assert g4.RESULTS[-1]["ok"] is False


def test_check_rejects_wrong_message():
    def boom():
        raise RuntimeError("something else")
    g4.check("X", "x", boom, expect_exc=RuntimeError, expect_msg="collective")
    assert g4.RESULTS[-1]["ok"] is False


def test_check_rejects_missing_expected_exception():
    g4.check("X", "x", lambda: None, expect_exc=RuntimeError)
    assert g4.RESULTS[-1]["ok"] is False
    assert "却没抛" in g4.RESULTS[-1]["why"]


def test_check_rejects_unexpected_exception_when_none_expected():
    def boom():
        raise RuntimeError("unexpected")
    g4.check("X", "x", boom)
    assert g4.RESULTS[-1]["ok"] is False


# ── 条数门＋集合相等门（缺一即退出非0・防门集静默删减） ──

def good_results(phase):
    return [{"id": i, "name": i, "ok": True} for i in g4.EXPECTED[phase]]


def test_validate_results_positive():
    ok, why = g4.validate_results(good_results("on"), "on")
    assert ok is True, why


def test_validate_results_rejects_count_shortfall():
    ok, why = g4.validate_results(good_results("on")[:-1], "on")
    assert ok is False
    assert "条数" in why or "N13" in why


def test_validate_results_rejects_duplicate_id():
    rs = good_results("on")
    rs[-1] = dict(rs[0])
    ok, _ = g4.validate_results(rs, "on")
    assert ok is False


def test_validate_results_rejects_foreign_id():
    rs = good_results("on")
    rs[0]["id"] = "N999"
    ok, _ = g4.validate_results(rs, "on")
    assert ok is False


def test_validate_results_rejects_empty():
    ok, _ = g4.validate_results([], "on")
    assert ok is False


def test_validate_results_off_phase():
    ok, _ = g4.validate_results(good_results("off"), "off")
    assert ok is True
    ok, _ = g4.validate_results(good_results("on"), "off")
    assert ok is False


# ── 合并判定（两段都须在・want 从 EXPECTED 派生） ──

def test_merge_gate_positive():
    off = {"phase": "off", "results": good_results("off")}
    on = {"phase": "on", "results": good_results("on")}
    ok, why = g4.merge_gate(off, on)
    assert ok is True, why


def test_merge_gate_rejects_wrong_phase_label():
    off = {"phase": "on", "results": good_results("off")}
    on = {"phase": "on", "results": good_results("on")}
    ok, _ = g4.merge_gate(off, on)
    assert ok is False


def test_merge_gate_rejects_missing_case():
    off = {"phase": "off", "results": good_results("off")}
    on = {"phase": "on", "results": good_results("on")[:-1]}
    ok, _ = g4.merge_gate(off, on)
    assert ok is False


def test_merge_gate_rejects_any_not_ok():
    off = {"phase": "off", "results": good_results("off")}
    on = {"phase": "on", "results": good_results("on")}
    on["results"][3]["ok"] = False
    ok, _ = g4.merge_gate(off, on)
    assert ok is False


def test_merge_gate_want_derived_from_expected():
    want = set(g4.EXPECTED["off"]) | set(g4.EXPECTED["on"])
    assert g4.merge_want() == want


# ── CPU 可跑门（真 hc_tp.eligible・非替身） ──

@pytest.mark.parametrize("fn", ["n1b_4", "n4", "n11"])
def test_cpu_gates_pass_locally(fn):
    assert g4.GATE_REQ[{"n1b_4": "N1b-4", "n4": "N4", "n11": "N11"}[fn]] == "cpu"
    getattr(g4, fn)()


def test_n11_rejects_each_guard_independently():
    from vllm_sm75 import hc_tp
    name = "language_model.model.layers.0.attn_hyper_connection"
    base = dict(mod=None, tp_size=8, capability=(7, 5), dtype="float16",
                batch_invariant=False)
    assert hc_tp.eligible(name, **base) is True      # 正控：合格身份须 True
    for kw in ({"tp_size": 4}, {"capability": (8, 0)}, {"dtype": "bfloat16"},
               {"batch_invariant": True}):
        d = dict(base)
        d.update(kw)
        assert hc_tp.eligible(name, **d) is False, kw


# ── NOT-VERIFIABLE fail-closed（真机门本地不得当绿） ──

def test_gpu_gates_marked_not_cpu():
    for i in ("N1a", "N1b-1", "N1b-2", "N1b-3", "N3", "N5", "N6", "N7",
              "N8", "N9", "N10", "N13"):
        assert g4.GATE_REQ[i] == "gpu8", i
    assert g4.GATE_REQ["N2"] == "triton"
    assert g4.GATE_REQ["N12"] == "vllm_tree"


def test_phase_runnable_raises_not_verifiable_without_cuda():
    with pytest.raises(g4.NotVerifiable):
        g4.assert_phase_runnable("on")


def test_not_verifiable_is_fail_closed_in_run_phase(tmp_path):
    out = tmp_path / "g4-on.json"
    rc = g4.run_phase("on", out)
    assert rc != 0
    js = json.loads(out.read_text(encoding="utf-8"))
    assert js["not_verifiable"] is True
    assert js["phase"] == "on"
    assert js["reason"]


def test_off_phase_also_not_verifiable_locally(tmp_path):
    # N12 须 vllm 全量树（本地无）⇒同样 fail-closed，不得因「只一条」放行
    out = tmp_path / "g4-off.json"
    rc = g4.run_phase("off", out)
    assert rc != 0
    js = json.loads(out.read_text(encoding="utf-8"))
    assert js["not_verifiable"] is True


def test_run_phase_refuses_overwrite(tmp_path):
    out = tmp_path / "g4-on.json"
    g4.run_phase("on", out)
    rc = g4.run_phase("on", out)
    assert rc != 0          # 证据件永不改写


# ── 门有效性自检机制（三态循环・防恒真门・防改判据求绿） ──

class Toy:
    @staticmethod
    def guard(x):
        if x < 0:
            raise RuntimeError("negative x")


def toy_spec():
    return {
        "gate": "toy_guard",
        "short_circuit": lambda: g4._patched(Toy, "guard", lambda x: None),
        "negatives": [("negative x", lambda: Toy.guard(-1)),
                      ("negative x", lambda: Toy.guard(-5))],
        "positive": lambda: Toy.guard(1),
    }


def test_three_state_positive_gate_all_states_correct():
    r = g4.three_state(toy_spec())
    assert r["baseline_green"] is True
    assert r["short_circuit_red"] is True
    assert r["restored_green"] is True
    assert r["ok"] is True
    assert len(r["negatives"]) >= 2
    assert r["positive"] is True


def test_three_state_catches_decorative_always_true_gate():
    # 恒真门：基线态负控就不抛⇒直接 FAIL（不是短路后才红）
    with g4._patched(Toy, "guard", lambda x: None):
        r = g4.three_state(toy_spec())
    assert r["baseline_green"] is False
    assert r["ok"] is False


def test_three_state_catches_negatives_not_testing_this_gate():
    # 短路后负控仍抛⇒负控验的不是本门⇒short_circuit_red=False⇒FAIL
    spec = toy_spec()
    spec["negatives"] = [("negative x", lambda: (_ for _ in ()).throw(
        RuntimeError("negative x")))] * 2
    r = g4.three_state(spec)
    assert r["short_circuit_red"] is False
    assert r["ok"] is False


def test_three_state_requires_at_least_two_negatives():
    spec = toy_spec()
    spec["negatives"] = spec["negatives"][:1]
    r = g4.three_state(spec)
    assert r["ok"] is False


def test_three_state_restores_original_after_short_circuit():
    g4.three_state(toy_spec())
    with pytest.raises(RuntimeError):
        Toy.guard(-1)          # 复原后真门仍在（未把判据改坏求绿）


def test_patched_restores_on_exception():
    orig = Toy.guard
    with pytest.raises(ValueError):
        with g4._patched(Toy, "guard", lambda x: None):
            raise ValueError("boom")
    assert Toy.guard is orig


def test_raises_only_accepts_expected_msg():
    assert g4._raises(lambda: Toy.guard(-1), "negative x") is True
    assert g4._raises(lambda: Toy.guard(-1), "other") is False
    assert g4._raises(lambda: Toy.guard(1), "negative x") is False


def test_no_raise_detects_exception():
    assert g4._no_raise(lambda: Toy.guard(1)) is True
    assert g4._no_raise(lambda: Toy.guard(-1)) is False


def test_selftest_entry_writes_json_and_fails_closed_locally(tmp_path):
    out = tmp_path / "selftest.json"
    rc = g4.run_selftest(out)
    js = json.loads(out.read_text(encoding="utf-8"))
    assert "gates" in js
    assert js["not_verifiable"] is True     # 真机门本地不可跑⇒整体不得判绿
    assert rc != 0


def test_selftest_toy_gate_is_green_in_report(tmp_path):
    out = tmp_path / "selftest.json"
    g4.run_selftest(out, extra_gates=[toy_spec()])
    js = json.loads(out.read_text(encoding="utf-8"))
    toy = [g for g in js["gates"] if g["gate"] == "toy_guard"]
    assert len(toy) == 1
    assert toy[0]["ok"] is True


# ── 新W③：死常量3＋死类1 清零（裁51§二・删或接线**择一不得两存**） ──
# 处置＝**删**：四者经全仓 AST 普查确证零引用（生产侧与测试侧皆零），接线等于新造门＝扩面。
#   ①容器过滤前缀常量两处定义（看门狗与恢复件各一）零消费；
#   ②恢复件的身份常量零消费——**看门狗的同名常量另有消费**（真实探活通道默认参）⇒按模块辨归属，
#     只删恢复件那一处，看门狗那一处属接线臂须保留；
#   ③哨兵异常类从未 raise 也从未 catch（哨兵纪律实由 check(expect_exc=…) 承载）⇒删。
# ★判据件不自指：名字以**拼接**构造，否则本件自己的 hasattr/Attribute 会被自己的普查
#   计为引用＝恒假红（与「判据文件不许自指」同纪律）。拼接不削弱仪器：下方三负控实证。

_DEAD_FILTER = "CONTAINER_" + "FILTER"
_DEAD_MODEL = "MODEL_" + "ID"
_DEAD_SENTINEL = "Sentinel" + "Error"


def _name_census(sources, names):
    """sources＝[(件名, 源码)]；返回 {name: {"defs": [(件,行)], "refs": [(件,行)]}}。

    只算 AST 精确名字：ClassDef／Assign 目标算定义，Name(Load)／Attribute 算引用；
    字符串与注释里的名字**不算**引用（否则引证即误判）。
    """
    res = {n: {"defs": [], "refs": []} for n in names}
    for fname, src in sources:
        tree = ast.parse(src)
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef) and node.name in res:
                res[node.name]["defs"].append((fname, node.lineno))
            elif isinstance(node, ast.Assign):
                for t in node.targets:
                    if isinstance(t, ast.Name) and t.id in res:
                        res[t.id]["defs"].append((fname, node.lineno))
            elif isinstance(node, ast.Name) and node.id in res \
                    and isinstance(node.ctx, ast.Load):
                res[node.id]["refs"].append((fname, node.lineno))
            elif isinstance(node, ast.Attribute) and node.attr in res:
                res[node.attr]["refs"].append((fname, node.lineno))
    return res


def _production_and_test_sources():
    tools_dir = pathlib.Path(g4.__file__).parent
    tests_dir = tools_dir.parent / "tests"
    files = sorted(tools_dir.glob("*.py")) + sorted(tests_dir.glob("*.py"))
    assert len(files) >= 15, "普查面缺件（非真实空）：%d" % len(files)
    return [(f.name, f.read_text(encoding="utf-8")) for f in files]


def test_dead_constants_and_class_are_cleared():
    from tools import hc_tp_restore_row48 as rs
    from tools import hc_tp_watchdog_row48 as wd
    cen = _name_census(_production_and_test_sources(),
                       [_DEAD_FILTER, _DEAD_MODEL, _DEAD_SENTINEL])
    # ① 容器过滤前缀：定义与引用全仓清零
    assert cen[_DEAD_FILTER]["defs"] == [], cen[_DEAD_FILTER]["defs"]
    assert cen[_DEAD_FILTER]["refs"] == [], cen[_DEAD_FILTER]["refs"]
    # ② 身份常量：只剩看门狗那一处定义，且**仍被消费**（接线臂不得两存）
    assert sorted({f for f, _ in cen[_DEAD_MODEL]["defs"]}) == \
        ["hc_tp_watchdog_row48.py"], cen[_DEAD_MODEL]["defs"]
    assert cen[_DEAD_MODEL]["refs"], "看门狗身份常量竟零消费⇒普查或接线有误"
    assert all(f == "hc_tp_watchdog_row48.py" for f, _ in cen[_DEAD_MODEL]["refs"]), \
        cen[_DEAD_MODEL]["refs"]
    # ③ 哨兵异常类：定义与引用全仓清零
    assert cen[_DEAD_SENTINEL]["defs"] == [], cen[_DEAD_SENTINEL]["defs"]
    assert cen[_DEAD_SENTINEL]["refs"] == [], cen[_DEAD_SENTINEL]["refs"]
    # 运行时具名核（AST 面之外的第二证）
    assert not hasattr(rs, _DEAD_MODEL)
    assert not hasattr(rs, _DEAD_FILTER)
    assert not hasattr(wd, _DEAD_FILTER)
    assert not hasattr(g4, _DEAD_SENTINEL)
    assert hasattr(wd, _DEAD_MODEL)


def test_dead_name_census_catches_injected_load_reference():
    # 负控①：注入一处 Name(Load) 引用 ⇒ 普查须抓到（证拼接名字未 neuter 仪器）
    src = pathlib.Path(g4.__file__).read_text(encoding="utf-8")
    inject = "\n\ndef _uses_it():\n    return %s\n" % _DEAD_SENTINEL
    cen = _name_census([("injected.py", src + inject)], [_DEAD_SENTINEL])
    assert cen[_DEAD_SENTINEL]["refs"], "注入的引用未被抓 ⇒ 普查失效"


def test_dead_name_census_catches_injected_definition():
    # 负控②：注入一处定义 ⇒ 普查须抓到（证「清零」断言非恒真）
    src = pathlib.Path(g4.__file__).read_text(encoding="utf-8")
    inject = "\n\n%s = 'EXP-x-'\n" % _DEAD_FILTER
    cen = _name_census([("injected.py", src + inject)], [_DEAD_FILTER])
    assert cen[_DEAD_FILTER]["defs"], "注入的定义未被抓 ⇒ 普查失效"


def test_dead_name_census_catches_injected_attribute_reference():
    # 负控③：跨模块属性引用（mod.<名>）亦须抓到（否则删常量会漏判外部消费）
    src = pathlib.Path(g4.__file__).read_text(encoding="utf-8")
    inject = "\n\ndef _uses_attr(mod):\n    return mod.%s\n" % _DEAD_MODEL
    cen = _name_census([("injected.py", src + inject)], [_DEAD_MODEL])
    assert cen[_DEAD_MODEL]["refs"], "注入的属性引用未被抓 ⇒ 普查失效"


def test_dead_name_census_ignores_string_and_comment_mentions():
    # 辨因负控：字符串/注释里提到名字**不算**引用（否则引证即恒假红・修仪器不修被测件）
    src = ('"""文档提到 %s 与 %s"""\n'
           "# 注释提到 %s\n"
           "TEXT = '%s'\n" % (_DEAD_FILTER, _DEAD_MODEL, _DEAD_SENTINEL,
                              _DEAD_SENTINEL))
    cen = _name_census([("doc.py", src)],
                       [_DEAD_FILTER, _DEAD_MODEL, _DEAD_SENTINEL])
    assert all(not v["refs"] for v in cen.values()), cen
    assert all(not v["defs"] for v in cen.values()), cen