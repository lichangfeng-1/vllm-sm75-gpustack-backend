"""hc_tp_calibrate 负控/正控（含上游 B11/W8/O6 五案＋逐模块探针五步）。

探针的 torch 面是真模块/真 hook/真张量（只替 GatedResidual 类型与维度）；
前向入口存在性按裁13①步1 运行时核实，未核实不得声称已实现。
"""
import math

import pytest

from tests.w0_test_utils import FakeEngine, WorkerDouble, build_census_model

ATTRS = ("input_mix_weight_up", "input_mix_weight_down_block_inject", "input_mix_weight_down")


def _fps(jitter, n=5):
    base = [-1.0, -2.0, -3.0, -4.0]
    return [[{"logp": [v + (jitter if i % 2 else 0.0) for v in base]}] for i in range(n)]


# ---- 上游 Task 10 Step 1 五案（判据值原样） ----

def test_t_l2_is_max_of_3j_and_floor_not_3j_alone():
    """★B11：J>0 但 3J≪T_floor 时只返回 3J ⇒ 正确归约顺序变化被误判红。"""
    from tools.hc_tp_calibrate import calibrate, t_floor
    r = calibrate(_fps(1e-9))
    assert r["J"] > 0
    assert 3 * r["J"] < t_floor("down")
    assert r["T_L2_down"] == pytest.approx(t_floor("down"))
    assert r["T_L2_up"] == pytest.approx(t_floor("up"))


def test_t_l2_uses_3j_when_jitter_dominates():
    from tools.hc_tp_calibrate import calibrate, t_floor
    r = calibrate(_fps(0.5))
    assert r["T_L2_down"] == pytest.approx(3 * r["J"])
    assert r["T_L2_down"] > t_floor("down")


def test_up_and_down_floors_differ():
    """★W8：up 是 all-gather 无累加（K_eff=1），down 是 all-reduce（K_eff=8）。"""
    from tools.hc_tp_calibrate import t_floor
    assert t_floor("down") == pytest.approx(2 ** -11 * math.sqrt(8))
    assert t_floor("up") == pytest.approx(2 ** -11)
    assert t_floor("down") > t_floor("up")


def test_calibrate_requires_five_runs():
    from tools.hc_tp_calibrate import calibrate
    with pytest.raises(ValueError, match="5"):
        calibrate(_fps(0.0, n=2))


def test_l2rel_rejects_length_mismatch():
    """★O6：长度不等须报错，不得静默比公共前缀。"""
    from tools.hc_tp_calibrate import l2rel
    with pytest.raises(ValueError, match="长度"):
        l2rel([1.0, 2.0], [1.0])


def test_ppl_formula():
    from tools.hc_tp_calibrate import ppl
    assert ppl([-1.0, -1.0]) == pytest.approx(math.e)
    with pytest.raises(ValueError):
        ppl([])


def test_calibrate_ppl_requires_five_and_floor():
    """抓：T_PPL 用 <5 次跑或漏 1e-6 下限。手推 J_ppl=0.1 ⇒ T_PPL=0.3。"""
    from tools.hc_tp_calibrate import calibrate_ppl
    r = calibrate_ppl([10.0, 11.0, 10.0, 11.0, 10.0])
    assert r["J_ppl"] == pytest.approx(0.1)
    assert r["T_PPL"] == pytest.approx(0.3)
    with pytest.raises(ValueError, match="5"):
        calibrate_ppl([10.0, 11.0])


# ---- 探针步1：前向入口存在性核实 ----

def test_entry_unverified_raises_not_claims_implemented():
    """抓：无任何前向入口时仍声称逐模块对拍已实现（W9 明令禁止）。"""
    from tools.hc_tp_calibrate import ForwardEntryUnverified, make_probe_fn
    model, cls, torch = build_census_model(n_layers=1)
    w = WorkerDouble(model, torch, entry_kind="none")
    with pytest.raises(ForwardEntryUnverified):
        make_probe_fn(gated_residual_cls=cls)(w)


def test_hasattr_model_runner_reported_truthfully():
    """抓：把 worker 级入口误报成 model_runner.execute_dummy_batch 存在。

    本地证据：docker/speculative/vllm/v1/worker/gpu_worker.py:1322 的
    execute_dummy_batch 定义在 Worker 上，其体调 model_runner._dummy_run。
    """
    from tools.hc_tp_calibrate import resolve_forward_entry
    model, cls, torch = build_census_model(n_layers=1)
    w = WorkerDouble(model, torch, entry_kind="worker_edb")
    r = resolve_forward_entry(w)
    assert r["has_model_runner_execute_dummy_batch"] is False
    assert r["entry"] == "worker.execute_dummy_batch"
    assert r["verified"] is True
    w2 = WorkerDouble(model, torch, entry_kind="mr_edb")
    r2 = resolve_forward_entry(w2)
    assert r2["has_model_runner_execute_dummy_batch"] is True
    assert r2["entry"] == "model_runner.execute_dummy_batch"


# ---- 探针步3：194 投影与 census 97 身份 ----

def test_probe_rows_cover_194_projections_and_97_identities():
    """抓：hook 漏挂某 attr／身份集合不足 97（对拍覆盖假象）。"""
    from tools.hc_tp_calibrate import assert_projection_coverage, make_probe_fn
    model, cls, torch = build_census_model(n_layers=48)
    w = WorkerDouble(model, torch, entry_kind="worker_edb")
    rows = make_probe_fn(gated_residual_cls=cls)(w)
    assert len(rows) == 194
    cov = assert_projection_coverage(rows)
    assert cov["by_attr"] == {"input_mix_weight_up": 97,
                              "input_mix_weight_down_block_inject": 96,
                              "input_mix_weight_down": 1}
    assert cov["n_identities"] == 97
    assert cov["total"] == 194


def test_coverage_gate_red_when_one_projection_missing():
    """抓：少一个投影仍判覆盖（194 门恒真）。"""
    from tools.hc_tp_calibrate import assert_projection_coverage, make_probe_fn
    model, cls, torch = build_census_model(n_layers=48)
    rows = make_probe_fn(gated_residual_cls=cls)(WorkerDouble(model, torch))
    with pytest.raises(ValueError, match="194"):
        assert_projection_coverage(rows[:-1])


def test_coverage_gate_red_when_identity_set_short():
    """抓：某模块整体漏采但投影总数凑巧对（身份门须独立判）。"""
    from tools.hc_tp_calibrate import assert_projection_coverage, make_probe_fn
    model, cls, torch = build_census_model(n_layers=48)
    rows = make_probe_fn(gated_residual_cls=cls)(WorkerDouble(model, torch))
    victim = rows[0]["name"]
    kept = [r for r in rows if r["name"] != victim]
    with pytest.raises(ValueError, match="97"):
        assert_projection_coverage(kept)


def test_attr_filter_narrows_rows():
    """抓：attr_filter 形同虚设（诊断面无法收窄）。"""
    from tools.hc_tp_calibrate import make_probe_fn
    model, cls, torch = build_census_model(n_layers=2)
    rows = make_probe_fn(gated_residual_cls=cls,
                         attr_filter=("input_mix_weight_up",))(WorkerDouble(model, torch))
    assert len(rows) == 5
    assert {r["attr"] for r in rows} == {"input_mix_weight_up"}


# ---- 探针步2/步4：3 次取中位与 timeout 推导 ----

def test_median_of_three_literal():
    """抓：取均值或首次值而非中位（单次抖动会把 timeout 定歪）。"""
    from tools.hc_tp_calibrate import median_of_three
    assert median_of_three([0.1, 0.3, 0.2]) == pytest.approx(0.2)
    with pytest.raises(ValueError):
        median_of_three([0.1, 0.2])


def test_probe_timing_repeats_three_and_reports_median():
    """抓：只跑一次就定耗时（裁13①步2 须重复3次取中位）。"""
    from tools.hc_tp_calibrate import probe_timing
    ticks = iter([0.0, 0.10, 1.0, 1.30, 2.0, 2.20])
    r = probe_timing(lambda: None, repeat=3, clock=lambda: next(ticks))
    assert r["samples"] == pytest.approx([0.10, 0.30, 0.20])
    assert r["median_s"] == pytest.approx(0.20)


def test_derive_timeout_literal():
    """抓：凭推断填 900s（裁13①步4 须实测×(5off+5on)×安全系数2）。"""
    from tools.hc_tp_calibrate import derive_timeout
    assert derive_timeout(0.5) == pytest.approx(10.0)
    assert derive_timeout(0.5, n_off=5, n_on=5, safety=2) == pytest.approx(10.0)
    with pytest.raises(ValueError):
        derive_timeout(0.0)


# ---- 探针步5：前缀不命中手段可行性（B4 三重控＋运行时前提门） ----

BLOCK_RUNTIME = 784     # 裁29§五 权威运行时值（行48 /metrics cache_config_info・≠argv --block-size=16）
HIT_RUNTIME = 2352      # slot B G-6 真机正控 cached_tokens 实测值（3×784）


class SaltEngine(FakeEngine):
    """四模型盐语义回环假引擎（仅测试用・127.0.0.1・不连服务器・不对行48 发请求）。

    respect 盐被尊重（新盐不命中・同盐复送命中）／ignore 盐被忽略（首请求冷・其后一律命中）
    ／dead 缓存死（未启用或池压力⇒恒不命中）／warm 在役预热（首请求即命中・其后异盐不命中）。
    只改「引擎返回的数据」，被验判据（三重控＋前提门）逐字真跑。
    """

    def __init__(self, mode="respect", block=BLOCK_RUNTIME, export_config=True,
                 usage_prompt_tokens=None, omit_usage=False, faults=None):
        super().__init__(faults=faults)
        self.mode = mode
        self.block = block
        self.export_config = export_config
        self.usage_prompt_tokens = usage_prompt_tokens
        self.omit_usage = omit_usage
        self.seen = set()
        self.nreq = 0

    def metrics_text(self):
        base = super().metrics_text()
        if not self.export_config:
            return base
        return base + ('vllm:cache_config_info{block_size="%d",_block_size_resolved="True",'
                       'mamba_block_size="16"} 1.0\n' % self.block)

    def completion(self, body):
        text = body.get("prompt") or ""
        n = len(text)
        salt = body.get("cache_salt")
        with self.lock:
            self.nreq += 1
            first_ever = self.nreq == 1
            repeated = salt in self.seen
            self.seen.add(salt)
            if n < self.block:
                hits = 0.0                  # 不足一个 block⇒结构性无法缓存
            elif self.mode == "dead":
                hits = 0.0
            elif self.mode == "ignore":
                hits = 0.0 if first_ever else float(HIT_RUNTIME)
            elif self.mode == "warm":
                hits = float(HIT_RUNTIME) if first_ever else (float(HIT_RUNTIME) if repeated else 0.0)
            else:
                hits = float(HIT_RUNTIME) if repeated else 0.0
            self.faults["prefix_hits"] = hits
            self.faults["cached_tokens"] = int(hits)
        resp = super().completion(body)
        if self.omit_usage:
            resp.pop("usage", None)
        elif self.usage_prompt_tokens is not None:
            resp["usage"]["prompt_tokens"] = self.usage_prompt_tokens
        return resp


def _long_prompt(n=900):
    return {"text": "x" * n, "n_tokens": n, "sha256": "s%d" % n}


def _run(mode="respect", n=900, **kw):
    from tools import hc_tp_calibrate as cal
    with SaltEngine(mode, **kw) as eng:
        return cal.probe_prefix_miss(eng.base_url, eng.model, _long_prompt(n))


def _check_dead():
    r = _run("dead")
    assert r["third_hits"] == 0.0
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "NOT-VERIFIABLE"


def _check_warm():
    r = _run("warm")
    assert r["first_hits"] == float(HIT_RUNTIME)
    assert r["second_hits"] == 0.0
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "HITS-NOT-ZERO"


def _check_short():
    r = _run("respect", n=100)
    assert r["prompt_tokens"] == 100 and r["block_size"] == BLOCK_RUNTIME
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "NOT-VERIFIABLE"


def _check_ignore():
    r = _run("ignore")
    assert r["second_hits"] == float(HIT_RUNTIME)
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "HITS-NOT-ZERO"


def test_prefix_miss_probe_resolved_with_unique_salt():
    """抓：把「加了盐」当成「已不命中」而不读 hits 增量。

    B4 后载体须满足前提门：引擎导出运行时 cache_config_info＋prompt token 数≥block_size。
    """
    r = _run("respect")
    assert r["second_hits"] == 0.0
    assert r["resolved"] is True
    assert r["stop_and_ask"] is False


def test_prefix_miss_probe_stops_when_cannot_zero():
    """抓：命中无法置 0 仍继续标定（J 假绿・裁13①附条件3 须停手候裁）。"""
    r = _run("ignore")
    assert r["second_hits"] == float(HIT_RUNTIME)
    assert r["resolved"] is False
    assert r["stop_and_ask"] is True
    assert "候裁" in r["action"]


def test_b4_positive_control_same_salt_resend_hits():
    """★B4 正控：同盐复送须 hits>0（证缓存机制被行使且盐被引擎消费）⇒门非恒红。"""
    r = _run("respect")
    assert r["third_hits"] == float(HIT_RUNTIME)
    assert r["third_hits"] > 0
    assert r["first_hits"] == 0.0 and r["second_hits"] == 0.0
    assert r["resolved"] is True and r["stop_and_ask"] is False
    assert r["verdict"] == "SALT-EFFECTIVE"
    assert r["block_size"] == BLOCK_RUNTIME and r["prompt_tokens"] == 900


def test_b4_dead_cache_arm_red():
    """★假绿臂①：缓存死（未启用/池压力）⇒三送均 0；修前 resolved=True，修后须停手。"""
    _check_dead()
    r = _run("dead")
    assert r["first_hits"] == 0.0 and r["second_hits"] == 0.0
    assert "候裁" in r["action"]


def test_b4_warm_arm_first_hits_participates():
    """★假绿臂②：在役预热 first=2352>0 而 second=0⇒first 须参与判定（不得死读数）。"""
    _check_warm()
    r = _run("warm")
    assert r["third_hits"] == float(HIT_RUNTIME)   # 同盐复送仍命中⇒正控过，红因 first 非 0
    assert "候裁" in r["action"]


def test_b4_short_prompt_below_runtime_block_size_fail_closed():
    """★假绿臂③：prompt 100 token<784⇒缓存结构性不可命中，须 NOT-VERIFIABLE 停手。

    结构性可达：正式语料 512 档＝512 token<784，操作者取该档跑步5 则修前假绿必然发生。
    """
    _check_short()
    r = _run("respect", n=100)
    assert "候裁" in r["action"]


def test_b4_ignore_salt_arm_still_red():
    """既有判别力不得因修假绿而弱化：盐被忽略⇒异盐第二送命中⇒须红。"""
    _check_ignore()


def test_b4_missing_cache_config_info_fail_closed():
    """★前提源缺失：引擎未导出 cache_config_info⇒不得放行（禁从 argv --block-size 反推）。"""
    r = _run("respect", export_config=False)
    assert r["block_size"] is None
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "NOT-VERIFIABLE"
    assert "argv" in r["reason"]


def test_b4_block_size_comes_from_runtime_metrics_not_argv():
    """★前提源须是运行时 /metrics：引擎导出 1024 时 900 token 须判不足。

    若从 argv --block-size=16 反推、或写死 784，则此臂假绿⇒本案抓该两条错路径。
    """
    r = _run("respect", block=1024)
    assert r["block_size"] == 1024
    assert r["prompt_tokens"] == 900
    assert r["resolved"] is False and r["verdict"] == "NOT-VERIFIABLE"


def test_b4_runtime_block_size_smaller_than_prompt_green():
    """双向：运行时 block_size=512 且 prompt 900≥512⇒前提成立须真绿（证门读运行时值非写死784）。"""
    r = _run("respect", block=512)
    assert r["block_size"] == 512
    assert r["resolved"] is True
    assert r["third_hits"] == float(HIT_RUNTIME)


def test_b4_prompt_tokens_from_usage_not_char_count():
    """★prompt token 数须取 usage.prompt_tokens：文本 900 字符但引擎报 100 token⇒须判不足。"""
    r = _run("respect", usage_prompt_tokens=100)
    assert r["prompt_tokens"] == 100
    assert r["resolved"] is False and r["verdict"] == "NOT-VERIFIABLE"


def test_b4_missing_usage_prompt_tokens_fail_closed():
    """响应缺 usage.prompt_tokens⇒前提不可核，不得以字符数推断、不得当 0 放行。"""
    r = _run("respect", omit_usage=True)
    assert r["prompt_tokens"] is None
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "NOT-VERIFIABLE"


def test_b4_missing_hits_metric_fail_closed():
    """引擎未导出 prefix_cache_hits_total⇒不得当 0 放行（既有 fail-closed 须保留）。"""
    r = _run("respect", faults={"omit_metric": "vllm:prefix_cache_hits"})
    assert r["resolved"] is False and r["stop_and_ask"] is True
    assert r["verdict"] == "NOT-VERIFIABLE"
    assert r["first_hits"] is None and r["second_hits"] is None


def test_b4_negative_controls_discrimination(monkeypatch):
    """★双向自测：把门换成恒真 stub⇒四负控断言须全红；复原⇒全绿（证案有判别力非空洞）。"""
    import pytest as _pytest
    from tools import hc_tp_calibrate as cal

    def always_green(base_url, model, prompt, timeout=60):
        return {"resolved": True, "stop_and_ask": False, "verdict": "SALT-EFFECTIVE",
                "first_hits": 0.0, "second_hits": 0.0, "third_hits": float(HIT_RUNTIME),
                "prompt_tokens": 900, "block_size": BLOCK_RUNTIME,
                "action": "ok", "reason": None}

    checks = (_check_dead, _check_warm, _check_short, _check_ignore)
    real = cal.probe_prefix_miss
    monkeypatch.setattr(cal, "probe_prefix_miss", always_green)
    for chk in checks:
        with _pytest.raises(AssertionError):
            chk()
    monkeypatch.undo()
    assert cal.probe_prefix_miss is real
    for chk in checks:
        chk()


# ---- 逐模块比对：阈值按 kind 分开，不套端到端 ----

def test_per_module_compare_uses_kind_specific_thresholds():
    """抓：用单一端到端阈值套所有模块（up 与 down 的 K_eff 不同）。"""
    from tools.hc_tp_calibrate import per_module_compare
    off = [{"name": "m0", "attr": "input_mix_weight_up", "out_fp": [1.0, 2.0]},
           {"name": "m0", "attr": "input_mix_weight_down_block_inject", "out_fp": [1.0, 2.0]}]
    on = [{"name": "m0", "attr": "input_mix_weight_up", "out_fp": [1.001, 2.0]},
          {"name": "m0", "attr": "input_mix_weight_down_block_inject", "out_fp": [1.001, 2.0]}]
    r = per_module_compare(off, on, {"up": 1.0, "down": 1e-9})
    assert r["ok"] is False
    assert [d["attr"] for d in r["diff"]] == ["input_mix_weight_down_block_inject"]
    assert r["n_pairs"] == 2


def test_per_module_compare_missing_pair_raises():
    """抓：on 侧漏采某模块时静默跳过（覆盖率假象）。"""
    from tools.hc_tp_calibrate import per_module_compare
    off = [{"name": "m0", "attr": "input_mix_weight_up", "out_fp": [1.0]}]
    with pytest.raises(ValueError, match="缺"):
        per_module_compare(off, [], {"up": 1.0, "down": 1.0})


def test_per_module_compare_identical_green():
    from tools.hc_tp_calibrate import per_module_compare
    rows = [{"name": "m0", "attr": "input_mix_weight_up", "out_fp": [1.0, 2.0]}]
    r = per_module_compare(rows, [dict(rows[0])], {"up": 1e-6, "down": 1e-6})
    assert r["ok"] is True and r["n_diff"] == 0