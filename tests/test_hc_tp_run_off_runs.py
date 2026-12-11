"""hc_tp_run_off_runs 负控/正控（5 次独立进程・打乱顺序・同一 prompt 集・逐跑洁净度）。

假引擎在父进程内，5 个子进程都打它 ⇒ 可跨跑断言盐唯一（这是前缀不命中的关键契约）。
"""
import hashlib
import json
import os
import pathlib

import pytest

from tests.w0_test_utils import FakeEngine, hand_salt_seen

TEXTS = ["abcd", "efgh", "ijkl", "mnop", "qrst", "uvwx", "yzAB", "CDEF"]
# 夹具规模独立推导（stdlib random・非被测代码）：定种子 1000..1004 对 n=4 只给出 4 个
# 互异排列且含恒等序⇒顺序门会真报警；n=6/8/12/32 均给 5 个互异排列。真实语料 n=32。


def _corpus(tmp_path):
    rows = [{"tier": 512, "idx": i, "text": t, "n_tokens": len(t),
             "sha256": hashlib.sha256(t.encode()).hexdigest()} for i, t in enumerate(TEXTS)]
    p = tmp_path / "corpus.json"
    p.write_text(json.dumps(rows), encoding="utf-8")
    return str(p), [r["sha256"] for r in rows]


def test_five_runs_distinct_orders_same_prompt_set(tmp_path):
    """抓：顺序未打乱（归约抖动暴露不出来）／跨跑换了语料（J 量到内容差）。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, shas = _corpus(tmp_path)
    with FakeEngine() as eng:
        fps = run_off_runs(eng.base_url, eng.model, corpus, str(tmp_path / "off"), n=5)
    assert len(fps) == 5
    orders = [[r["sha256"] for r in fp] for fp in fps]
    for o in orders:
        assert sorted(o) == sorted(shas)
    assert len({tuple(o) for o in orders}) == 5
    for i in range(5):
        assert (tmp_path / "off" / ("off-run-%d.json" % i)).exists()


def test_salt_unique_across_all_runs(tmp_path):
    """抓：5 跑复用同一盐⇒第2跑起前缀全命中（标定门假绿・裁13①附条件3）。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, _ = _corpus(tmp_path)
    with FakeEngine() as eng:
        run_off_runs(eng.base_url, eng.model, corpus, str(tmp_path / "off"), n=5)
    salts = hand_salt_seen(eng)
    assert len(salts) == 40
    assert len(set(salts)) == 40


def test_n_less_than_five_raises(tmp_path):
    """抓：n=2 不足以称上界却放行。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, _ = _corpus(tmp_path)
    with FakeEngine() as eng:
        with pytest.raises(ValueError, match="5"):
            run_off_runs(eng.base_url, eng.model, corpus, str(tmp_path / "off"), n=2)


def test_refuses_overwrite_existing_run(tmp_path):
    """抓：重跑覆盖已落盘 off-run 证据件。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, _ = _corpus(tmp_path)
    out = tmp_path / "off"
    out.mkdir()
    (out / "off-run-0.json").write_text("[]", encoding="utf-8")
    with FakeEngine() as eng:
        with pytest.raises(FileExistsError):
            run_off_runs(eng.base_url, eng.model, corpus, str(out), n=5)


def test_child_failure_propagates(tmp_path):
    """抓：子进程失败被吞⇒拿不足 5 份指纹去标定。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, _ = _corpus(tmp_path)
    with pytest.raises(RuntimeError, match="失败"):
        run_off_runs("http://127.0.0.1:1", "m", corpus, str(tmp_path / "off"), n=5)


def test_contaminated_run_voids_whole_calibration(tmp_path):
    """抓：某跑前缀命中仍进 J 标定（缓存路径抖动冒充归约抖动）。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, _ = _corpus(tmp_path)
    with FakeEngine(faults={"prefix_hits": 1}) as eng:
        with pytest.raises(RuntimeError, match="失败"):
            run_off_runs(eng.base_url, eng.model, corpus, str(tmp_path / "off"), n=5)


def test_each_run_is_independent_process(tmp_path):
    """抓：5 跑在同一进程内串行（批次组成/归约顺序不独立）。"""
    from tools.hc_tp_run_off_runs import run_off_runs
    corpus, _ = _corpus(tmp_path)
    with FakeEngine() as eng:
        fps = run_off_runs(eng.base_url, eng.model, corpus, str(tmp_path / "off"), n=5)
    pids = [fp[0]["child_pid"] for fp in fps]
    assert len(set(pids)) == 5
    assert all(p != os.getpid() for p in pids)


def test_order_gate_red_on_duplicate_orders():
    """抓：顺序门恒真（两跑同序也放行⇒抖动暴露不充分）。"""
    from tools.hc_tp_run_off_runs import order_gate
    order_gate([["a", "b"], ["b", "a"]])
    with pytest.raises(ValueError, match="顺序"):
        order_gate([["a", "b"], ["a", "b"]])


def test_identity_gate_red_when_corpus_swapped():
    """抓：某跑换了语料（换种子）仍进 J 标定⇒量到内容差而非归约抖动。"""
    from tools.hc_tp_run_off_runs import identity_gate
    fps = [[{"sha256": "a"}, {"sha256": "b"}]]
    identity_gate(fps, ["b", "a"])
    with pytest.raises(ValueError, match="身份"):
        identity_gate(fps, ["a", "c"])