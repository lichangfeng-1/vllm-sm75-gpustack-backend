"""A/B-1 W0 备料退修回归案（B1/B2/B3＋W1–W7＋P1-10＋W5 main 集成）。

TDD：本件先于源码修复写就，对未修源码跑应红（修前红留痕），修后转绿。
期望值手推字面量；依赖替身＝127.0.0.1 回环假引擎＋真 torch 模块树（只替外部依赖，
不实现任何被验判据）。脚本式启动案以产品标准路径 `python tools/xxx.py` 实跑 main()。
"""
import hashlib
import json
import pathlib
import subprocess
import sys

import pytest

from tests.w0_test_utils import (CharTokenizer, FakeEngine, WorkerDouble,
                                 build_census_model)

ROOT = pathlib.Path(__file__).resolve().parent.parent
PY = sys.executable

_PHRASE = ("alpha bridge canyon delta ember forest granite harbor ivory jungle "
           "kernel lantern meadow nimbus orchard pebble quartz ridge summit tundra "
           "umber velvet willow xenon yonder zephyr amber basalt cinder dusk echo "
           "flint grove hollow indigo jade knoll lumen marsh north opal prism "
           "quarry raven slate thistle vortex wharf yield ")
SEED = "".join("%d %s" % (k, _PHRASE) for k in range(200))


def _run_script(args):
    return subprocess.run([PY] + args, cwd=str(ROOT), capture_output=True,
                          text=True, encoding="utf-8", errors="replace")


def _meta_rows():
    """32 条元数据合法行（短文本・聚合门只校 tier/n_tokens/点数・不校文本长度）。"""
    rows = []
    for tier in (512, 8192, 17920, 244736):
        for i in range(8):
            rows.append({"tier": tier, "idx": i, "text": "abcd", "n_tokens": tier,
                         "sha256": "s%d_%d" % (tier, i)})
    return rows


# ---- B1：产品标准脚本式启动（修前 rc=1・修后 rc=0 出件） ----

def test_b1_perf_ruler_help_script_style_rc0():
    r = _run_script(["tools/hc_tp_perf_ruler.py", "--help"])
    assert r.returncode == 0, r.stderr[-500:]
    assert "ModuleNotFoundError" not in r.stderr


def test_b1_perf_ruler_baseline_script_style_produces(tmp_path):
    with FakeEngine(faults={"itl_s": 0.010}) as eng:
        r = _run_script(["tools/hc_tp_perf_ruler.py", eng.base_url, eng.model,
                         str(tmp_path / "perf"), "--mode", "baseline"])
    assert r.returncode == 0, r.stderr[-500:]
    p = tmp_path / "perf" / "25-性能基线-t0.json"
    assert p.exists(), "脚本式须产出 25-性能基线-t0.json"
    rep = json.loads(p.read_text(encoding="utf-8"))
    for k in ("t1_ms_median", "ruler", "cached_tokens", "prefix_cache_hits", "num_preemptions"):
        assert k in rep, k
    assert b"\r" not in p.read_bytes()


def test_b1_perf_ruler_main_argv_produces(tmp_path):
    """W5：main() 纳入测试（进程内 argv 调用・产品逻辑真跑）。"""
    from tools.hc_tp_perf_ruler import main
    with FakeEngine(faults={"itl_s": 0.010}) as eng:
        rc = main([eng.base_url, eng.model, str(tmp_path), "--mode", "baseline"])
    assert rc == 0
    assert (tmp_path / "25-性能基线-t0.json").exists()


# ---- B2：零分母 fail-open（修前返 0.0 判等价・修后抛） ----

def test_b2_l2rel_zero_den_raises():
    from tools.hc_tp_calibrate import l2rel
    with pytest.raises(ValueError, match="退化"):
        l2rel([9.99] * 8, [0.0] * 8)


def test_b2_l2rel_both_zero_raises():
    from tools.hc_tp_calibrate import l2rel
    with pytest.raises(ValueError, match="退化"):
        l2rel([0.0] * 8, [0.0] * 8)


def test_b2_l2rel_non_degenerate_positive():
    """判别力正验：非退化参考侧须真算相对 L2（手推 num=√(8×8.99²) den=√8 ⇒ 8.99）。"""
    from tools.hc_tp_calibrate import l2rel
    assert l2rel([9.99] * 8, [1.0] * 8) == pytest.approx(8.99)


def test_b2_per_module_compare_degenerate_raises():
    from tools.hc_tp_calibrate import make_probe_fn, per_module_compare
    model, cls, torch = build_census_model(n_layers=48)
    rows = make_probe_fn(gated_residual_cls=cls)(WorkerDouble(model, torch))
    off = [dict(r, out_fp=[0.0] * len(r["out_fp"])) for r in rows]
    on = [dict(r, out_fp=[9.99] * len(r["out_fp"])) for r in rows]
    with pytest.raises(ValueError, match="退化"):
        per_module_compare(off, on, {"up": 1e-6, "down": 1e-6})


def test_b2_per_module_compare_non_degenerate_red():
    """判别力正验：off 非零(1.0) vs on 9.99 ⇒ ok=False/n_diff=194（门本身有判别力）。"""
    from tools.hc_tp_calibrate import make_probe_fn, per_module_compare
    model, cls, torch = build_census_model(n_layers=48)
    rows = make_probe_fn(gated_residual_cls=cls)(WorkerDouble(model, torch))
    off = [dict(r, out_fp=[1.0] * len(r["out_fp"])) for r in rows]
    on = [dict(r, out_fp=[9.99] * len(r["out_fp"])) for r in rows]
    res = per_module_compare(off, on, {"up": 1e-6, "down": 1e-6})
    assert res["ok"] is False and res["n_diff"] == 194


def test_b2_g0_compare_zero_den_raises():
    from tools.hc_tp_g0_fingerprint import compare
    a = [{"sha256": "s1", "logp": [9.99] * 8}]
    b = [{"sha256": "s1", "logp": [0.0] * 8}]
    with pytest.raises(ValueError, match="退化"):
        compare(a, b, bitwise=False, threshold=1e-6)


def test_b2_calibrate_ppl_zero_den_raises():
    """B2 同族：T_PPL 标定遇零分母不得静默跳过（if b 过滤＝fail-open）。"""
    from tools.hc_tp_calibrate import calibrate_ppl
    with pytest.raises(ValueError, match="退化"):
        calibrate_ppl([10.0, 11.0, 0.0, 11.0, 10.0])


# ---- B3：G0 采集侧聚合门（修前死常量零消费・修后真判） ----

def test_b3_aggregate_gate_two_prompts_raises():
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate, FingerprintError
    with pytest.raises(FingerprintError, match="条数"):
        corpus_aggregate_gate(_meta_rows()[:2])


def test_b3_aggregate_gate_full_valid_passes():
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate
    rows = _meta_rows()
    assert len(rows) == 32                            # OR1 显式化（原为隐式「不抛」）
    assert all(r["n_tokens"] == r["tier"] for r in rows)
    assert corpus_aggregate_gate(rows) is None        # 32/逐档8/点数2170848 ⇒ 不抛


def test_b3_aggregate_gate_wrong_tier_count_raises():
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate, FingerprintError
    rows = _meta_rows()
    rows[0]["tier"] = 8192   # 512 档少一条、8192 档多一条
    with pytest.raises(FingerprintError, match="档"):
        corpus_aggregate_gate(rows)


def test_b3_aggregate_gate_wrong_points_raises():
    from tools.hc_tp_g0_fingerprint import corpus_aggregate_gate, FingerprintError
    rows = _meta_rows()
    rows[0]["n_tokens"] = 511   # 点数少 1 ⇒ ≠2170848
    with pytest.raises(FingerprintError, match="点数"):
        corpus_aggregate_gate(rows)


def test_b3_main_two_prompt_script_style_no_output(tmp_path):
    rows = []
    for i, ch in enumerate(("a", "b")):
        t = ch * 512
        rows.append({"tier": 512, "idx": i, "text": t, "n_tokens": 512,
                     "sha256": hashlib.sha256(t.encode("utf-8")).hexdigest()})
    corpus = tmp_path / "c.json"
    corpus.write_text(json.dumps(rows), encoding="utf-8")
    out = tmp_path / "g0.json"
    with FakeEngine() as eng:
        r = _run_script(["tools/hc_tp_g0_fingerprint.py", eng.base_url, eng.model,
                         str(corpus), str(out)])
    assert r.returncode != 0, "残缺语料须判红（修前 rc=0 出件＝B3）"
    assert not out.exists(), "判红不得出件"


def test_b3_main_full_corpus_produces(tmp_path):
    """W5＋B3 正控＋W2 正控：完整 32 条正式语料脚本式逻辑真出件（点数 2170848）。"""
    from tools import hc_tp_g0_fingerprint as g0
    from tools.hc_tp_make_corpus import make_rows, write_corpus
    rows = make_rows(SEED, CharTokenizer())
    corpus = tmp_path / "corpus.json"
    write_corpus(rows, str(corpus), {"seed": 20261117, "tokenizer_kind": "CharTokenizer",
                                     "tokenizer_sha256": "deadbeef", "usable_for_g0": True})
    out = tmp_path / "g0.json"
    with FakeEngine() as eng:
        rc = g0.main([eng.base_url, eng.model, str(corpus), str(out)])
    assert rc == 0
    fp = json.loads(out.read_text(encoding="utf-8"))
    assert len(fp) == 32
    assert sum(r["n"] for r in fp) == 2170848


# ---- W1：help/argparse 路径 Windows GBK 编码崩（修前 rc=1・修后 rc=0） ----

def test_w1_g0_help_script_style_rc0():
    r = _run_script(["tools/hc_tp_g0_fingerprint.py", "--help"])
    assert r.returncode == 0, r.stderr[-400:]
    assert "UnicodeEncodeError" not in r.stderr


def test_w1_perf_ruler_help_no_encode_error():
    r = _run_script(["tools/hc_tp_perf_ruler.py", "--help"])
    assert r.returncode == 0, r.stderr[-400:]
    assert "UnicodeEncodeError" not in r.stderr


def test_w1_make_corpus_help_script_style_rc0():
    """make_corpus description 无 '・'（GBK 可编）⇒本就 rc=0・具名留证。"""
    r = _run_script(["tools/hc_tp_make_corpus.py", "--help"])
    assert r.returncode == 0, r.stderr[-400:]
    assert "UnicodeEncodeError" not in r.stderr


# ---- W2：usable_for_g0 机器载体（生成器写＋采集器 fail-closed 校验） ----

def test_w2_write_corpus_defaults_usable_false(tmp_path):
    from tools.hc_tp_make_corpus import make_rows, write_corpus
    rows = make_rows(SEED, CharTokenizer(), targets=(512,), per_tier=2)
    out = tmp_path / "c.json"
    write_corpus(rows, str(out), {"seed": 20261117})
    side = json.loads(pathlib.Path(str(out) + ".seedsha.json").read_text(encoding="utf-8"))
    assert side["usable_for_g0"] is False


def test_w2_make_corpus_main_writes_carrier(tmp_path, monkeypatch):
    from tools import hc_tp_make_corpus as mc
    monkeypatch.setattr(mc, "load_tokenizer", lambda d: CharTokenizer())
    seed = tmp_path / "seed.txt"
    seed.write_text(SEED, encoding="utf-8")
    tokdir = tmp_path / "tok"
    tokdir.mkdir()
    (tokdir / "tokenizer_config.json").write_text('{"model_type":"qwen"}', encoding="utf-8")
    out = tmp_path / "corpus.json"
    rc = mc.main([str(seed), str(tokdir), str(out)])
    assert rc == 0
    side = json.loads(pathlib.Path(str(out) + ".seedsha.json").read_text(encoding="utf-8"))
    assert side["usable_for_g0"] is False
    assert side["tokenizer_kind"]
    assert side["tokenizer_sha256"]


def test_w2_make_corpus_g_tok_verified_sets_true(tmp_path, monkeypatch):
    from tools import hc_tp_make_corpus as mc
    monkeypatch.setattr(mc, "load_tokenizer", lambda d: CharTokenizer())
    seed = tmp_path / "seed.txt"
    seed.write_text(SEED, encoding="utf-8")
    tokdir = tmp_path / "tok"
    tokdir.mkdir()
    (tokdir / "tokenizer_config.json").write_text('{"model_type":"qwen"}', encoding="utf-8")
    out = tmp_path / "corpus.json"
    rc = mc.main([str(seed), str(tokdir), str(out), "--g-tok-verified"])
    assert rc == 0
    side = json.loads(pathlib.Path(str(out) + ".seedsha.json").read_text(encoding="utf-8"))
    assert side["usable_for_g0"] is True


def test_w2_assert_corpus_usable_false_raises(tmp_path):
    from tools import hc_tp_g0_fingerprint as g0
    side = tmp_path / "s.json"
    side.write_text(json.dumps({"usable_for_g0": False, "tokenizer_kind": "k",
                                "tokenizer_sha256": "abc"}), encoding="utf-8")
    with pytest.raises(g0.FingerprintError, match="usable_for_g0"):
        g0.assert_corpus_usable(str(side))


def test_w2_assert_corpus_usable_missing_identity_raises(tmp_path):
    from tools import hc_tp_g0_fingerprint as g0
    side = tmp_path / "s.json"
    side.write_text(json.dumps({"usable_for_g0": True, "tokenizer_kind": "k",
                                "tokenizer_sha256": None}), encoding="utf-8")
    with pytest.raises(g0.FingerprintError, match="身份"):
        g0.assert_corpus_usable(str(side))


def test_w2_assert_corpus_usable_true_ok(tmp_path):
    from tools import hc_tp_g0_fingerprint as g0
    side = tmp_path / "s.json"
    side.write_text(json.dumps({"usable_for_g0": True, "tokenizer_kind": "k",
                                "tokenizer_sha256": "abc"}), encoding="utf-8")
    assert g0.assert_corpus_usable(str(side)) is None   # OR1 显式化（原为隐式「不抛」）
    assert json.loads(side.read_text(encoding="utf-8"))["usable_for_g0"] is True


def test_w2_g0_main_false_sidecar_blocks_before_collect(tmp_path, monkeypatch):
    from tools import hc_tp_g0_fingerprint as g0
    corpus = tmp_path / "c.json"
    corpus.write_text(json.dumps(_meta_rows()), encoding="utf-8")
    side = tmp_path / "c.json.seedsha.json"
    side.write_text(json.dumps({"usable_for_g0": False, "tokenizer_kind": "k",
                                "tokenizer_sha256": "abc"}), encoding="utf-8")

    def _boom(*a, **k):
        raise AssertionError("旁件不可用时 collect 不得被调用")
    monkeypatch.setattr(g0, "collect", _boom)
    with pytest.raises(g0.FingerprintError, match="usable_for_g0"):
        g0.main(["http://127.0.0.1:1", "m", str(corpus), str(tmp_path / "out.json")])


# ---- W3：compare 三处 assert 改 raise（-O 下不得剥离） ----

def test_w3_compare_length_mismatch_valueerror_under_O():
    code = ("from tools.hc_tp_g0_fingerprint import compare;"
            "a=[{'sha256':'s1','logp':[-1.0,-2.0,-3.0]}];"
            "b=[{'sha256':'s1','logp':[-1.0,-2.0]}];"
            "compare(a,b,bitwise=True)")
    r = subprocess.run([PY, "-X", "utf8", "-O", "-c", code], cwd=str(ROOT), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    assert r.returncode != 0, "-O 下长度门不得被剥离"
    assert "ValueError" in r.stderr and "长度" in r.stderr


def test_w3_compare_sha_mismatch_valueerror_under_O():
    code = ("from tools.hc_tp_g0_fingerprint import compare;"
            "a=[{'sha256':'s1','logp':[-1.0,-2.0]}];"
            "b=[{'sha256':'s2','logp':[-1.0,-2.0]}];"
            "compare(a,b,bitwise=True)")
    r = subprocess.run([PY, "-X", "utf8", "-O", "-c", code], cwd=str(ROOT), capture_output=True,
                       text=True, encoding="utf-8", errors="replace")
    assert r.returncode != 0, "-O 下 sha 门不得被剥离"
    assert "ValueError" in r.stderr


# ---- W4：引擎侧计数门缺 n_tokens 即红（修前条件化跳过） ----

def test_w4_collect_missing_n_tokens_raises():
    from tools.hc_tp_g0_fingerprint import FingerprintError, collect
    p = {"text": "abcd", "tier": 512, "idx": 0,
         "sha256": hashlib.sha256(b"abcd").hexdigest()}   # 缺 n_tokens
    with FakeEngine() as eng:
        with pytest.raises(FingerprintError, match="n_tokens"):
            collect(eng.base_url, eng.model, [p])


# ---- W6：timing_summary 缺段即红（修前 .get(k,0) 静默计 0） ----

def test_w6_timing_summary_missing_segment_raises():
    from tools.hc_tp_g0_fingerprint import FingerprintError, timing_summary
    row = {"n": 3, "timing": {"metrics_before_s": 0.1, "body_build_s": 0.0,
                              "http_wait_s": 0.1, "body_read_s": 0.0, "json_parse_s": 0.0,
                              "extract_s": 0.0, "metrics_after_s": 0.0, "serialize_s": 0.0,
                              "response_bytes": 10, "fp_bytes": 10}}   # 缺 wall_s
    with pytest.raises(FingerprintError, match="wall_s"):
        timing_summary([row])


# ---- W7：calibrate 跨模块 import 脚本式调用即崩（修前 ModuleNotFoundError） ----

def test_w7_probe_prefix_miss_script_style_rc0():
    # 忠实复现脚本式 sys.path[0]=tools/ 且 ROOT 不在路径（python -c 默认留 cwd=''，须剥离）
    # 裁36①：载体随 B4 strengthened 判据更新——须导出运行时 cache_config_info＋prompt≥784
    # ＋盐被尊重（同盐复送须命中，否则正控 third=0 仍判红）。判据本意 rc=0 与 sys.path 形制不变。
    from tests.test_hc_tp_calibrate import SaltEngine
    code = ("import sys,pathlib,json;"
            "root=str(pathlib.Path('.').resolve());"
            "sys.path=[str(pathlib.Path('tools').resolve())]+"
            "[p for p in sys.path if p not in ('',root)];"
            "import hc_tp_calibrate as c;"
            "p={'text':'x'*900,'n_tokens':900,'sha256':'s'};"
            "r=c.probe_prefix_miss(sys.argv[1],'fake-model',p);"
            "print(json.dumps(r))")
    with SaltEngine("respect") as eng:
        r = subprocess.run([PY, "-c", code, eng.base_url], cwd=str(ROOT),
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
    assert r.returncode == 0, r.stderr[-500:]
    assert json.loads(r.stdout.strip().splitlines()[-1])["resolved"] is True


def test_b4_short_prompt_script_style_not_verifiable():
    """★裁36④：把 W7 载体矛盾转成负控覆盖而非抹掉——short prompt 须 fail-closed。

    脚本式同形制（sys.path 剥离）；prompt 100 token < 运行时 block_size 784
    ⇒缓存结构性不可命中⇒NOT-VERIFIABLE 停手（不得假绿）。
    """
    from tests.test_hc_tp_calibrate import SaltEngine
    code = ("import sys,pathlib,json;"
            "root=str(pathlib.Path('.').resolve());"
            "sys.path=[str(pathlib.Path('tools').resolve())]+"
            "[p for p in sys.path if p not in ('',root)];"
            "import hc_tp_calibrate as c;"
            "p={'text':'x'*100,'n_tokens':100,'sha256':'s'};"
            "r=c.probe_prefix_miss(sys.argv[1],'fake-model',p);"
            "print(json.dumps(r))")
    with SaltEngine("respect") as eng:
        r = subprocess.run([PY, "-c", code, eng.base_url], cwd=str(ROOT),
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
    assert r.returncode == 0, r.stderr[-500:]
    out = json.loads(r.stdout.strip().splitlines()[-1])
    assert out["resolved"] is False
    assert out["stop_and_ask"] is True
    assert out["verdict"] == "NOT-VERIFIABLE"
    assert out["prompt_tokens"] == 100 and out["block_size"] == 784


# ---- P1-10：per_module_probe prompt_ids 未参与前向构造⇒NOT-VERIFIABLE fail-closed ----

def test_p1_10_per_module_probe_prompt_ids_raises():
    from tools.hc_tp_calibrate import ForwardConstructUnverified, per_module_probe
    model, cls, torch = build_census_model(n_layers=1)
    w = WorkerDouble(model, torch)
    with pytest.raises(ForwardConstructUnverified):
        per_module_probe(lambda fn: fn(w), prompt_ids=[1, 2, 3], gated_residual_cls=cls)


def test_p1_10_per_module_probe_none_works():
    from tools.hc_tp_calibrate import per_module_probe
    model, cls, torch = build_census_model(n_layers=1)
    w = WorkerDouble(model, torch)
    rows = per_module_probe(lambda fn: fn(w), prompt_ids=None, gated_residual_cls=cls)
    assert len(rows) > 0


# ---- W5：run_off_runs main 脚本式集成（先例件已有引导・本就 rc=0・留证） ----

def test_w5_run_off_runs_main_script_style(tmp_path):
    texts = ["abcd", "efgh", "ijkl", "mnop", "qrst", "uvwx", "yzAB", "CDEF"]
    rows = [{"tier": 512, "idx": i, "text": t, "n_tokens": len(t),
             "sha256": hashlib.sha256(t.encode()).hexdigest()} for i, t in enumerate(texts)]
    corpus = tmp_path / "c.json"
    corpus.write_text(json.dumps(rows), encoding="utf-8")
    with FakeEngine() as eng:
        r = _run_script(["tools/hc_tp_run_off_runs.py", eng.base_url, eng.model,
                         str(corpus), str(tmp_path / "off")])
    assert r.returncode == 0, r.stderr[-500:]
    assert (tmp_path / "off" / "off-run-4.json").exists()