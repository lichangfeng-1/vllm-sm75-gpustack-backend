"""hc_tp_perf_ruler 负控/正控（尺子白名单・洁净度・中位数口径・噪声底重标・禁混用）。

消费者契约＝verify-restore-行48-20261117-v2.py 第20项（现读 :384-410）：
顶层须有 t1_ms_median / ruler / cached_tokens / prefix_cache_hits / num_preemptions。
尺子参数派生源＝内部档案目录/20261115-FlashNext提速再分析/AB2脚本/measure-ab2-20261115-v2.py。
"""
import json
import os
import pathlib

import pytest

from tests.w0_test_utils import FakeEngine, hand_salt_seen


def test_ruler_whitelist_rejects_unknown():
    """抓：自造尺子名放行（异尺混用无从判别・O6）。"""
    from tools.hc_tp_perf_ruler import RULER_DIRECT, RULER_WHITELIST, ruler_gate
    assert RULER_WHITELIST == ("direct-out256-5run-c1-itl-sumcount", "panel-out1024-c1-median")
    ruler_gate(RULER_DIRECT)
    with pytest.raises(ValueError, match="白名单"):
        ruler_gate("direct-out1024-1run-c1-ttft")


def test_panel_ruler_refused_by_direct_instrument():
    """抓：本脚本代产面板尺读数（面板须用户本人手动跑・禁与直测相减）。"""
    from tools.hc_tp_perf_ruler import RULER_PANEL, ruler_gate
    with pytest.raises(ValueError, match="面板"):
        ruler_gate(RULER_PANEL)


def test_same_ruler_gate_red_on_mismatch_and_missing():
    """抓：基线直测尺与恢复后面板尺互比（08-设计§6.5:125 禁相减）／缺键当一致。"""
    from tools.hc_tp_perf_ruler import RULER_DIRECT, RULER_PANEL, same_ruler_gate
    same_ruler_gate({"ruler": RULER_DIRECT}, {"ruler": RULER_DIRECT})
    with pytest.raises(ValueError, match="异尺"):
        same_ruler_gate({"ruler": RULER_DIRECT}, {"ruler": RULER_PANEL})
    with pytest.raises(ValueError, match="缺"):
        same_ruler_gate({}, {"ruler": RULER_DIRECT})
    with pytest.raises(ValueError, match="白名单"):
        same_ruler_gate({"ruler": "x"}, {"ruler": "x"})


def test_prompt_is_400_words_from_precedent_vocab():
    """抓：词表或词数漂移⇒与历史直测不同尺。

    期望值独立取自先例脚本（ast 解析・不用被测代码）：先例实为 50 词/49 互异
    （umber 重复），08-设计§6.1:24 的「48 词表」与之不符⇒差异登记候裁，不擅自 trim。
    """
    import ast
    from tools.hc_tp_perf_ruler import NWORDS, WORDS, make_prompt
    prec = (pathlib.Path(__file__).resolve().parent.parent.parent /
            os.environ.get("SM75_ARCHIVE_ROOT", "/nonexistent-archive") / "20261115-FlashNext提速再分析/AB2脚本/measure-ab2-20261115-v2.py")
    assert prec.exists(), f"缺先例尺子件（需 SM75_ARCHIVE_ROOT 指向内部档案）：{prec}"
    want = None
    for node in ast.walk(ast.parse(prec.read_text(encoding="utf-8"))):
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) == "WORDS"
                                               for t in node.targets):
            v = node.value
            want = (ast.literal_eval(v.func.value).split()
                    if isinstance(v, ast.Call) and getattr(v.func, "attr", None) == "split"
                    else ast.literal_eval(v))
    assert want is not None
    assert list(WORDS) == want
    assert NWORDS == 400
    toks = make_prompt(7).split()
    assert len(toks) == 400
    assert set(toks) <= set(want)


def test_request_params_match_ruler():
    """抓：temperature/top_p/output 漂移（尺子全参数须逐字一致）。"""
    from tools.hc_tp_perf_ruler import run_ladder
    with FakeEngine() as eng:
        run_ladder(eng.base_url, eng.model, 1, tag=1)
    body = eng.requests[0]["body"]
    assert body["temperature"] == 1.0
    assert body["top_p"] == 0.95
    assert body["max_tokens"] == 256
    assert body["stream"] is True
    assert body["stream_options"] == {"include_usage": True}


def test_t1_median_is_median_of_round_engine_itl_not_mean():
    """抓：用均值冒充中位数／用客户端计时冒充引擎 sum-count 主读数。

    手推：itl_seq 前 4 请求 0.010s、第 5 请求 0.100s，每请求 256 token ⇒
    每轮引擎 ITL 均值 = [10,10,10,10,100] ms ⇒ 中位 10.0（均值会是 28.0）。
    假引擎 SSE 瞬时吐完 ⇒ 客户端 ITL 近 0，取客户端读数必不等于 10.0。
    """
    from tools.hc_tp_perf_ruler import run_ladder
    seq = [0.010, 0.010, 0.010, 0.010, 0.100]
    with FakeEngine(faults={"itl_seq": seq}) as eng:
        ph = run_ladder(eng.base_url, eng.model, 1, tag=1)
    assert ph["round_engine_itl_ms"] == pytest.approx([10.0, 10.0, 10.0, 10.0, 100.0])
    assert ph["engine_itl_ms_median"] == pytest.approx(10.0)
    assert ph["engine_itl_samples"] == 5 * 255


def test_ladder_covers_concurrency_1_2_4_five_reps():
    """抓：并发档或轮数缺失（每档5轮・并发1/2/4）。"""
    from tools.hc_tp_perf_ruler import CONCURRENCY, REPS, run_ladder
    assert CONCURRENCY == (1, 2, 4) and REPS == 5
    with FakeEngine() as eng:
        for c in CONCURRENCY:
            ph = run_ladder(eng.base_url, eng.model, c, tag=c)
            assert ph["requests"] == c * 5
            assert ph["ok_with_itl"] == c * 5


def test_sse_reasoning_key_still_yields_samples():
    """抓：v1 只认 content/reasoning_content ⇒ 思考型输出取到 0 样本。"""
    from tools.hc_tp_perf_ruler import run_ladder
    with FakeEngine(faults={"reasoning_only": True}) as eng:
        ph = run_ladder(eng.base_url, eng.model, 1, tag=1)
    assert ph["ok_with_itl"] == 5
    assert ph["client_itl_ms_median"] is not None


def test_cleanliness_nonzero_voids_phase():
    """抓：前缀命中/抢占污染仍当有效 A/B 样本（收益假绿・W6）。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError
    from tools.hc_tp_perf_ruler import run_ladder
    with FakeEngine(faults={"prefix_hits": 1}) as eng:
        with pytest.raises(CleanlinessError, match="prefix_cache_hits"):
            run_ladder(eng.base_url, eng.model, 1, tag=1)


def test_cleanliness_missing_key_is_red_not_zero():
    """抓：缺 prompt_tokens_details 当 0 放行（恒真门同族）。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError
    from tools.hc_tp_perf_ruler import run_ladder
    with FakeEngine(faults={"omit_cached_details": True}) as eng:
        with pytest.raises(CleanlinessError, match="缺键"):
            run_ladder(eng.base_url, eng.model, 1, tag=1)


def test_single_shot_512_ttft_not_judgmentable():
    """抓：512tok 单发 TTFT 用于判定（噪声底7.44%不可靠）。"""
    from tools.hc_tp_perf_ruler import assert_judgment_allowed
    with pytest.raises(ValueError, match="单发"):
        assert_judgment_allowed({"label": "512tok", "reps": 1})
    assert_judgment_allowed({"label": "512tok", "reps": 5})
    assert_judgment_allowed({"label": "8Ktok", "reps": 1})


def test_noise_arm_drift_literal():
    """抓：A1/A2 漂移超 0.5% 仍判该轮有效／沿用行26 EP8 的 0.028%。

    手推：A1 五请求 0.010s ⇒ 中位 10ms；A2 五请求 0.020s ⇒ 中位 20ms ⇒ 漂移 100%。
    """
    from tools.hc_tp_perf_ruler import noise_arm
    seq = [0.010] * 5 + [0.020] * 5
    with FakeEngine(faults={"itl_seq": seq}) as eng:
        r = noise_arm(eng.base_url, eng.model)
    assert r["a1_ms"] == pytest.approx(10.0)
    assert r["a2_ms"] == pytest.approx(20.0)
    assert r["drift"] == pytest.approx(1.0)
    assert r["ok"] is False
    assert r["tol"] == 0.005
    assert "行26" in r["not_reusable"]


def test_noise_arm_same_ruler_green():
    from tools.hc_tp_perf_ruler import noise_arm
    with FakeEngine(faults={"itl_s": 0.010}) as eng:
        r = noise_arm(eng.base_url, eng.model)
    assert r["drift"] == pytest.approx(0.0)
    assert r["ok"] is True


def test_report_contract_keys_and_ruler():
    """抓：顶层键名与 verify 第20项消费者契约不符（缺件即 RED）。"""
    from tools.hc_tp_perf_ruler import RULER_DIRECT, build_report
    with FakeEngine(faults={"itl_s": 0.010}) as eng:
        rep = build_report(eng.base_url, eng.model, tag="t0")
    assert rep["ruler"] == RULER_DIRECT
    assert rep["t1_ms_median"] == pytest.approx(10.0)
    for k in ("cached_tokens", "prefix_cache_hits", "num_preemptions"):
        assert k in rep and float(rep[k]) == 0.0
    assert {p["concurrency"] for p in rep["phases"] if p["phase"] == "ladder"} == {1, 2, 4}


def test_report_voids_when_noise_arm_drifts():
    """抓：噪声底超差仍出基线件（恢复后复现门会拿脏基线比）。"""
    from tools.hc_tp_perf_ruler import build_report
    seq = [0.010] * 5 + [0.020] * 5
    with FakeEngine(faults={"itl_seq": seq}) as eng:
        with pytest.raises(RuntimeError, match="漂移"):
            build_report(eng.base_url, eng.model, tag="t0")


def test_salt_unique_for_every_request():
    """抓：直测也命中前缀缓存（基线 prefill 被跳过⇒读数失真）。"""
    from tools.hc_tp_perf_ruler import build_report
    with FakeEngine(faults={"itl_s": 0.010}) as eng:
        build_report(eng.base_url, eng.model, tag="t0")
    salts = hand_salt_seen(eng)
    assert len(salts) >= 35
    assert len(set(salts)) == len(salts)


def test_write_report_mode_filenames_and_no_overwrite(tmp_path):
    """抓：件名与 verify 取件名不符／覆盖已落盘证据件／写盘带 CR。"""
    from tools.hc_tp_perf_ruler import build_report, write_report
    with FakeEngine(faults={"itl_s": 0.010}) as eng:
        rep = build_report(eng.base_url, eng.model, tag="t0")
    p1 = write_report(rep, str(tmp_path), "baseline")
    assert pathlib.Path(p1).name == "25-性能基线-t0.json"
    p2 = write_report(rep, str(tmp_path), "replica")
    assert pathlib.Path(p2).name == "26-性能复现-恢复后.json"
    assert b"\r" not in pathlib.Path(p1).read_bytes()
    assert json.loads(pathlib.Path(p1).read_text(encoding="utf-8"))["ruler"] == rep["ruler"]
    with pytest.raises(FileExistsError):
        write_report(rep, str(tmp_path), "baseline")