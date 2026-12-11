"""hc_tp_g0_fingerprint 负控/正控（TDD：先看红再实现）。

依赖替身＝127.0.0.1 回环假引擎（只替网络与引擎数据），洁净度门/长度门/
实际 token 键门/尺子标识/分段计时等判据逐字真跑，未被 mock。
期望值手推字面量：假引擎对 4 字符 prompt "abcd" 返回 ids=[97,98,99,100]，
prompt_logprobs[0]=null，其后 logprob=-1.0-i*1e-6 ⇒ 指纹 3 点。
"""
import hashlib
import json
import pathlib

import pytest

from tests.w0_test_utils import FakeEngine, hand_salt_seen

P4 = {"text": "abcd", "n_tokens": 4, "tier": 512, "idx": 0,
      "sha256": hashlib.sha256(b"abcd").hexdigest()}
FP3 = [-1.000001, -1.000002, -1.000003]


def test_collect_points_and_logp_literal():
    """抓：指纹取错位置（含首项 null）或点数按 n 而非 n-1。"""
    from tools.hc_tp_g0_fingerprint import collect
    with FakeEngine() as eng:
        rows = collect(eng.base_url, eng.model, [P4])
    assert rows[0]["n"] == 3
    assert rows[0]["logp"] == FP3
    assert rows[0]["sha256"] == hashlib.sha256(b"abcd").hexdigest()


def test_cleanliness_three_fields_present_and_zero():
    """抓：洁净度三字段未落盘（独立复核无从下手）。"""
    from tools.hc_tp_g0_fingerprint import collect
    with FakeEngine() as eng:
        rows = collect(eng.base_url, eng.model, [P4])
    assert rows[0]["clean"] == {"cached_tokens": 0, "prefix_cache_hits": 0.0,
                                "num_preemptions": 0.0}


def test_prefix_cache_hit_voids_tier():
    """抓：前缀命中仍当有效样本（prefill 被跳过⇒读数失真・裁16②硬前置②）。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError, collect
    with FakeEngine(faults={"prefix_hits": 1}) as eng:
        with pytest.raises(CleanlinessError, match="prefix_cache_hits"):
            collect(eng.base_url, eng.model, [P4])


def test_preemption_voids_tier():
    """抓：抢占污染仍当有效样本。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError, collect
    with FakeEngine(faults={"preemptions": 2}) as eng:
        with pytest.raises(CleanlinessError, match="num_preemptions"):
            collect(eng.base_url, eng.model, [P4])


def test_cached_tokens_nonzero_voids_tier():
    """抓：usage 报缓存命中却放行。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError, collect
    with FakeEngine(faults={"cached_tokens": 8}) as eng:
        with pytest.raises(CleanlinessError, match="cached_tokens"):
            collect(eng.base_url, eng.model, [P4])


def test_missing_cached_details_is_red_not_zero():
    """抓：缺键当 0 放行（B6 恒真门同族缺陷）。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError, collect
    with FakeEngine(faults={"omit_cached_details": True}) as eng:
        with pytest.raises(CleanlinessError, match="缺键"):
            collect(eng.base_url, eng.model, [P4])


def test_missing_metric_family_is_red_not_zero():
    """抓：引擎未导出该 metric 家族时静默当 0（洁净度门恒真）。"""
    from tools.hc_tp_g0_fingerprint import CleanlinessError, collect
    with FakeEngine(faults={"omit_metric": "vllm:prefix_cache_hits"}) as eng:
        with pytest.raises(CleanlinessError, match="缺键"):
            collect(eng.base_url, eng.model, [P4])


def test_missing_actual_token_key_raises():
    """抓：prompt_logprobs 里没有实际 token 键时静默跳过该点。"""
    from tools.hc_tp_g0_fingerprint import FingerprintError, collect
    with FakeEngine(faults={"drop_logprob_key": True}) as eng:
        with pytest.raises(FingerprintError, match="不在 prompt_logprobs"):
            collect(eng.base_url, eng.model, [P4])


def test_logprobs_length_mismatch_raises():
    """抓：plp 与 ids 长度不等时静默比公共前缀。"""
    from tools.hc_tp_g0_fingerprint import FingerprintError, collect
    with FakeEngine(faults={"short_logprobs": True}) as eng:
        with pytest.raises(FingerprintError):
            collect(eng.base_url, eng.model, [P4])


def test_engine_token_count_mismatch_raises():
    """抓：引擎侧实际 token 数≠档位值仍出件（点数 2170848 在真机不成立）。"""
    from tools.hc_tp_g0_fingerprint import FingerprintError, collect
    bad = dict(P4, n_tokens=99)
    with FakeEngine() as eng:
        with pytest.raises(FingerprintError, match="引擎侧"):
            collect(eng.base_url, eng.model, [bad])


def test_each_request_carries_unique_salt():
    """抓：复用同一 cache_salt⇒第2条起命中前缀缓存（仓内既有不命中机制失效）。"""
    from tools.hc_tp_g0_fingerprint import collect
    prompts = [dict(P4, text="abcd", idx=0), dict(P4, text="efgh", idx=1),
               dict(P4, text="ijkl", idx=2)]
    with FakeEngine() as eng:
        collect(eng.base_url, eng.model, prompts)
    salts = hand_salt_seen(eng)
    assert len(salts) == 3
    assert len(set(salts)) == 3
    assert all(s for s in salts)


def test_ruler_id_recorded():
    """抓：指纹件无尺子标识（异尺混用无从判别）。"""
    from tools.hc_tp_g0_fingerprint import collect
    with FakeEngine() as eng:
        rows = collect(eng.base_url, eng.model, [P4])
    assert rows[0]["ruler"] == "g0-prompt-logp-bitwise-v1"


def test_timing_segments_for_g1_arbitration():
    """抓：只报总耗时不报分段（G-1 无法仲裁 JSON 序列化开销・815s 只是下界）。"""
    from tools.hc_tp_g0_fingerprint import collect, timing_summary
    with FakeEngine() as eng:
        rows = collect(eng.base_url, eng.model, [P4, dict(P4, text="efgh")])
    seg = ("metrics_before_s", "body_build_s", "http_wait_s", "body_read_s",
           "json_parse_s", "extract_s", "metrics_after_s", "serialize_s")
    for r in rows:
        for k in seg:
            assert k in r["timing"], k
            assert r["timing"][k] >= 0.0
        assert r["timing"]["response_bytes"] > 0
        assert r["timing"]["fp_bytes"] > 0
    s = timing_summary(rows)
    assert s["n_points"] == 6
    assert s["fp_bytes"] == sum(r["timing"]["fp_bytes"] for r in rows)
    assert s["response_bytes"] == sum(r["timing"]["response_bytes"] for r in rows)
    for k in seg:
        assert s[k] == pytest.approx(sum(r["timing"][k] for r in rows))


def test_compare_bitwise_identical_green():
    """抓：bitwise 比较用了容差（关时等价门须容差 0）。"""
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": FP3}]
    r = compare(a, [dict(a[0])], bitwise=True)
    assert r == {"n_prompts": 1, "n_points": 3, "n_diff": 0, "diff_sha": [], "ok": True}


def test_compare_bitwise_one_ulp_red():
    """抓：最后一位不同却判等价。"""
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": FP3}]
    b = [{"sha256": "s1", "logp": [-1.000001, -1.000002, -1.0000030000001]}]
    r = compare(a, b, bitwise=True)
    assert r["ok"] is False and r["n_diff"] == 1 and r["diff_sha"] == ["s1"]


def test_compare_length_mismatch_raises():
    """抓：O6 长度不等静默比公共前缀。"""
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": FP3}]
    b = [{"sha256": "s1", "logp": FP3[:2]}]
    with pytest.raises(ValueError, match="长度"):
        compare(a, b, bitwise=True)


def test_compare_sha_mismatch_raises():
    """抓：跨跑文本已换（换种子）却仍逐点比⇒J 量到内容差。"""
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": FP3}]
    b = [{"sha256": "s2", "logp": FP3}]
    with pytest.raises(ValueError):
        compare(a, b, bitwise=True)


def test_compare_unmarked_threshold_raises():
    """抓：未标定就拍一个阈值。"""
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": FP3}]
    with pytest.raises(RuntimeError, match="THRESHOLD 未标定"):
        compare(a, [dict(a[0])], bitwise=False)


def test_compare_nonbitwise_literal_relative_l2():
    """抓：相对 L2 分母取错侧或漏开方。手推 num=0.001 den=√5 ⇒ 4.4721e-4。"""
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": [-1.001, -2.0]}]
    b = [{"sha256": "s1", "logp": [-1.0, -2.0]}]
    assert compare(a, b, bitwise=False, threshold=0.001)["ok"] is True
    assert compare(a, b, bitwise=False, threshold=0.0001)["ok"] is False


def test_collect_decode_covers_autoregressive_path():
    """抓：只覆盖 prefill 不覆盖 decode（hc_tp 风险与收益都在 M=1 decode）。"""
    from tools.hc_tp_g0_fingerprint import collect_decode
    with FakeEngine() as eng:
        rows = collect_decode(eng.base_url, eng.model, [P4], n_out=8)
    assert len(rows[0]["tokens"]) == 8
    assert len(rows[0]["token_logprobs"]) == 8
    assert rows[0]["clean"]["prefix_cache_hits"] == 0.0


def test_write_fingerprint_refuses_overwrite_and_lf(tmp_path):
    """抓：覆盖已落盘证据件／写盘带 CR。"""
    from tools.hc_tp_g0_fingerprint import collect, write_fingerprint
    with FakeEngine() as eng:
        rows = collect(eng.base_url, eng.model, [P4])
    out = tmp_path / "fp.json"
    info = write_fingerprint(rows, str(out))
    assert info["bytes"] > 0 and info["serialize_s"] >= 0 and info["write_s"] >= 0
    assert b"\r" not in pathlib.Path(out).read_bytes()
    assert json.loads(pathlib.Path(out).read_text(encoding="utf-8"))[0]["logp"] == FP3
    with pytest.raises(FileExistsError):
        write_fingerprint(rows, str(out))


# ---- WR2：采集侧聚合门逐行 n_tokens==tier（g0_fingerprint.corpus_aggregate_gate） ----
# ★载体已归位（裁40§三② 核可暂置→裁43§四 IO7 候归位→裁46§三 仪器轨执行）：
#   原暂置 tests/test_hc_tp_calibrate.py（该单写入面限定），现归永久载体本件。
#   三案逐字搬运・案数守恒（calibrate 36→33・本件 21→24・同面合计 140 不变）。

def _wr2_rows():
    from tools import hc_tp_g0_fingerprint as g0
    return [{"tier": t, "idx": i, "text": "abcd", "n_tokens": t,
             "sha256": "s%d_%d" % (t, i)}
            for t in g0.TARGETS for i in range(g0.PER_TIER)]


def test_wr2_aggregate_gate_rejects_cross_tier_n_tokens_swap():
    """★WR2 负控：512 档与 8192 档两行 n_tokens 互换（点数总和仍 2170848）⇒须抛。

    修前只校 32 条／逐档 8（按 tier 标）／点数总和⇒此互换静默过门（盲区）。
    """
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate, FingerprintError
    rows = _wr2_rows()
    i0 = next(i for i, r in enumerate(rows) if r["tier"] == 512)
    i1 = next(i for i, r in enumerate(rows) if r["tier"] == 8192)
    rows[i0]["n_tokens"], rows[i1]["n_tokens"] = rows[i1]["n_tokens"], rows[i0]["n_tokens"]
    assert sum(r["n_tokens"] - 1 for r in rows) == 2170848   # 总和不变⇒旧门盲区成立
    assert len(rows) == 32
    with pytest.raises(FingerprintError, match="档"):
        corpus_aggregate_gate(rows)


def test_wr2_aggregate_gate_full_valid_passes():
    """WR2 正控（显式断言・非隐式「不抛」）：真 32 条逐行 n_tokens==tier⇒须过门。"""
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate
    rows = _wr2_rows()
    assert len(rows) == 32
    assert all(r["n_tokens"] == r["tier"] for r in rows)
    assert corpus_aggregate_gate(rows) is None


def test_wr2_aggregate_gate_single_row_off_tier_raises():
    """WR2 加严负控：单行 n_tokens 偏离档位值但点数总和凑巧不变⇒仍须抛。

    构造：512 档一行 +1、8192 档一行 −1⇒总和不变、逐档条数不变⇒只有逐行断言能抓。
    """
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate, FingerprintError
    rows = _wr2_rows()
    i0 = next(i for i, r in enumerate(rows) if r["tier"] == 512)
    i1 = next(i for i, r in enumerate(rows) if r["tier"] == 8192)
    rows[i0]["n_tokens"] += 1
    rows[i1]["n_tokens"] -= 1
    assert sum(r["n_tokens"] - 1 for r in rows) == 2170848
    with pytest.raises(FingerprintError, match="档"):
        corpus_aggregate_gate(rows)
