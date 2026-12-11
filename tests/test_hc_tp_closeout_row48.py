"""行48 收口态断言件测试（AB1 其余脚本派生单・新增件）。

判据源：plan v7 §四 GC-W⑦（:608）／§2.2 第7条分类连续态断言（:253-273）／
  §十一 W4cd 步4 期末原态 13 项（:1554）／§2.2 第5条（:250・2 次恢复各须 verify 全档全绿）；
  帽表v3 §三.一（:101-117・B1 安全替代门验收判据）。
容器残留过滤口径逐字对齐 verify v2 第14项（:310-313・只读参照）。
"""
import os
_ARCHIVE_ROOT = os.environ.get("SM75_ARCHIVE_ROOT", "/nonexistent-archive（设置 SM75_ARCHIVE_ROOT 以运行内部治理件）")
import ast
import json
import pathlib

import pytest

from tests.row48_test_utils import MODEL_ID_ROW, build_restore_point
from tools import hc_tp_closeout_row48 as co
from tools import hc_tp_restore_row48 as rs

VERIFY_V2 = pathlib.Path(
    f"{_ARCHIVE_ROOT}/20261117-AB1plan退修/"
    "verify-restore-行48-20261117-v2.py")
VERIFY_V3 = pathlib.Path(
    f"{_ARCHIVE_ROOT}/20261118-仪器轨/"
    "verify-restore-行48-20261117-v3.py")
SRV = "sm75-gpustack-server-v231"

# ── B-new11（裁82§三）：真形制夹具升级＋平台面注入工具 ──
# ★为什么必须升级：utils 原夹具 engine-argv.json 只有 29 token（[python3,vllm,serve,model]＋25
#   参数），**无 PID・无 --host/--port/--served-model-name 尾段**⇒比真机形制弱，承载不了
#   「平台面剔除」判据（正是 B-new11 结构性必红长期未被 tests 捕获的原因）。
#   utils 件属本单禁改面⇒升级只在本件内做（utils sha 前后全等由三面回归仪器核）。
#   真机形制证据（只读）：<内部档案>/20261118-部署窗演练/恢复点-w0-本地副本/engine-argv.json
#   ＝36 token；重跑v2/argv端口显存差异穷尽核-v2.json＝差异恰位置0 PID＋位置33 端口值。
REAL_PID = 181


def build_real_rp(dirpath, perturb=False, extra_env=None):
    """在 utils 夹具之上把 engine-argv.json 升级为真机 36 token 形制（其余件一字不动）。"""
    d = build_restore_point(dirpath, perturb=perturb, extra_env=extra_env)
    rp0 = rs.RestorePoint(d)
    base = rp0.base()
    argv = ([str(REAL_PID), "/usr/bin/python3", "/usr/local/bin/vllm", "serve",
             "/var/lib/gpustack/cache/model_scope/" + MODEL_ID_ROW]
            + list(base["backend_parameters"])
            + ["--host", rs.HOST, "--port", str(rp0.port()),
               "--served-model-name", base["name"]])
    (d / "engine-argv.json").write_text(json.dumps(argv, ensure_ascii=False, indent=1),
                                       encoding="utf-8")
    return rs.RestorePoint(d)


def with_platform(argv, pid=None, port=None):
    """平台面注入（PID／--port 值）・配置面 token 一字不动。

    ★定位独立于被测件（不用 co.platform_face_positions）⇒避免「夹具用被测逻辑造」的恒真环。
    """
    out = list(argv)
    if pid is not None:
        out[0] = str(pid)
    if port is not None:
        out[out.index("--port") + 1] = str(port)
    return out


@pytest.fixture
def rp(tmp_path):
    return build_real_rp(tmp_path / "rp")


def readings(**kw):
    base = {
        "pid1": 181, "restart_count": 0,
        "digest": "sha256:" + "a" * 64,
        "argv": ["vllm", "serve", "m", "--tensor-parallel-size=8"],
        "hc_tp_env": "0",
        "kv_tokens": 339110, "concurrency": 1.29,
        "source": "MODEL_SCOPE", "local_path": None,
        "model_scope_model_id": "ukisai/x", "huggingface_repo_id": None,
        "mem_mib": [15102] * 8, "throttle": ["0x0000000000000000"] * 8,
    }
    base.update(kw)
    return base


# ── GC-W⑦ 三条收口断言 ──

def test_no_probe_containers_positive():
    ok, _ = co.assert_no_probe_containers([SRV, "searxng-v4"], query_rc=0)
    assert ok is True


@pytest.mark.parametrize("resid", ["probe-hc-x", "ab1-diag-1", "exp-moe-tp8-run"])
def test_no_probe_containers_catches_each_residual_family(resid):
    ok, why = co.assert_no_probe_containers([SRV, resid], query_rc=0)
    assert ok is False
    assert resid in why


def test_no_probe_containers_fail_closed_when_query_failed():
    # verify 第14项修过的 fail-open：docker 不可用时 not resid 恒真⇒须 rc==0 才判
    ok, _ = co.assert_no_probe_containers([], query_rc=1)
    assert ok is False


def test_no_probe_containers_requires_server_in_list():
    ok, _ = co.assert_no_probe_containers(["searxng-v4"], query_rc=0)
    assert ok is False


def test_locks_idle_positive(tmp_path):
    ok, _ = co.assert_locks_idle([tmp_path / "window.lock", tmp_path / "restore.lock"])
    assert ok is True


def test_locks_idle_rejects_held_window_lock(tmp_path):
    from tools import hc_tp_watchdog_row48 as wd
    p = tmp_path / "window.lock"
    h = wd.FileLock(p, timeout_s=1)
    h.acquire()
    try:
        ok, why = co.assert_locks_idle([p])
        assert ok is False
        assert "window.lock" in why
    finally:
        h.release()


def test_locks_idle_rejects_held_restore_lock(tmp_path):
    from tools import hc_tp_watchdog_row48 as wd
    p = tmp_path / "restore.lock"
    h = wd.FileLock(p, timeout_s=1)
    h.acquire()
    try:
        ok, _ = co.assert_locks_idle([p])
        assert ok is False
    finally:
        h.release()


def test_processes_dead_positive(tmp_path):
    import subprocess
    import sys
    c = subprocess.Popen([sys.executable, "-c", "pass"])
    c.wait()
    p = tmp_path / "window.pid"
    p.write_text(str(c.pid), encoding="utf-8")
    ok, _ = co.assert_processes_dead([p])
    assert ok is True


def test_processes_dead_rejects_live_pid(tmp_path):
    import subprocess
    import sys
    c = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        p = tmp_path / "watchdog.pid"
        p.write_text(str(c.pid), encoding="utf-8")
        ok, why = co.assert_processes_dead([p])
        assert ok is False
        assert "watchdog.pid" in why
    finally:
        c.kill()
        c.wait()


def test_processes_dead_missing_pid_file_is_dead(tmp_path):
    ok, _ = co.assert_processes_dead([tmp_path / "absent.pid"])
    assert ok is True


def test_closeout_three_all_green(tmp_path):
    import subprocess
    import sys
    c = subprocess.Popen([sys.executable, "-c", "pass"])
    c.wait()
    (tmp_path / "window.pid").write_text(str(c.pid), encoding="utf-8")
    (tmp_path / "watchdog.pid").write_text(str(c.pid), encoding="utf-8")
    ok, details = co.closeout_three([SRV], 0, tmp_path)
    assert ok is True, details
    assert len(details) == 3


def test_closeout_three_red_when_any_one_red(tmp_path):
    ok, details = co.closeout_three([SRV, "probe-hc-x"], 0, tmp_path)
    assert ok is False
    assert sum(1 for d in details if not d[1]) == 1


# ── 期末原态 13 项逐串（含 RestartPolicy=no 不得漂移） ──

def actual_from_rp(rp, **kw):
    e = rp.expectations()
    a = {
        "mem_mib": e["mem_baseline_mib"],
        "port": e["port"],
        "restart_policy_run": e["run_identity"]["RestartPolicy"],
        "restart_policy_pause": e["pause_form"]["RestartPolicy"],
        "digest": e["run_identity"]["Image"],
        "argv": e["argv"],
        "env_keys": e["env_keys"],
        "kv_tokens": e["kv_tokens"],
        "concurrency": e["concurrency"],
        "row_ids": e["row_ids"],
    }
    a.update(e["source_columns"])
    a.update(kw)
    return a


def test_final_state_has_exactly_13_items(rp):
    got = co.final_state_13(rp, actual_from_rp(rp))
    assert len(got) == 13
    assert all(ok for _, ok, _ in got), got


def test_final_state_item_names_cover_source_four_columns(rp):
    names = [n for n, _, _ in co.final_state_13(rp, actual_from_rp(rp))]
    for k in ("source", "local_path", "model_scope_model_id",
              "huggingface_repo_id"):
        assert k in names


@pytest.mark.parametrize("drift", ["always", "unless-stopped"])
def test_final_state_rejects_restart_policy_drift_run(rp, drift):
    got = co.final_state_13(rp, actual_from_rp(rp, restart_policy_run=drift))
    bad = [n for n, ok, _ in got if not ok]
    assert "restart_policy" in bad


@pytest.mark.parametrize("drift", ["always", "unless-stopped"])
def test_final_state_rejects_restart_policy_drift_pause(rp, drift):
    got = co.final_state_13(rp, actual_from_rp(rp, restart_policy_pause=drift))
    bad = [n for n, ok, _ in got if not ok]
    assert "restart_policy" in bad


def test_final_state_rejects_port_drift(rp):
    got = co.final_state_13(rp, actual_from_rp(rp, port=rp.port() + 1))
    assert "port" in [n for n, ok, _ in got if not ok]


def test_final_state_rejects_mem_drift(rp):
    mem = list(rp.mem_baseline_mib())
    mem[3] += 100
    got = co.final_state_13(rp, actual_from_rp(rp, mem_mib=mem))
    assert "mem_mib" in [n for n, ok, _ in got if not ok]


def test_final_state_rejects_argv_order_change(rp):
    argv = list(rp.argv())
    argv[-1], argv[-2] = argv[-2], argv[-1]
    got = co.final_state_13(rp, actual_from_rp(rp, argv=argv))
    assert "argv" in [n for n, ok, _ in got if not ok]


def test_final_state_rejects_env_key_set_change(rp):
    keys = list(rp.expectations()["env_keys"])[:-1]
    got = co.final_state_13(rp, actual_from_rp(rp, env_keys=keys))
    assert "env_keys" in [n for n, ok, _ in got if not ok]


def test_final_state_rejects_kv_drift(rp):
    got = co.final_state_13(rp, actual_from_rp(rp, kv_tokens=rp.kv_tokens() + 1))
    assert "kv_tokens" in [n for n, ok, _ in got if not ok]


def test_final_state_rejects_local_path_drift(rp):
    got = co.final_state_13(rp, actual_from_rp(rp, local_path="/tmp/x"))
    assert "local_path" in [n for n, ok, _ in got if not ok]


def test_final_state_rejects_row_list_drift(rp):
    got = co.final_state_13(rp, actual_from_rp(rp, row_ids=rp.row_ids()[:-1]))
    assert "row_ids" in [n for n, ok, _ in got if not ok]


def test_final_state_missing_reading_is_red_not_equal(rp):
    a = actual_from_rp(rp)
    del a["digest"]
    got = co.final_state_13(rp, a)
    assert "digest" in [n for n, ok, _ in got if not ok]


def test_final_state_concurrency_uses_verify_tolerance(rp):
    # verify 第12项 ±0.05（plan v7 §3.3）⇒收口不得另立更严口径造恒假红
    got = co.final_state_13(rp, actual_from_rp(rp, concurrency=rp.concurrency() + 0.04))
    assert "concurrency" not in [n for n, ok, _ in got if not ok]
    got = co.final_state_13(rp, actual_from_rp(rp, concurrency=rp.concurrency() + 0.2))
    assert "concurrency" in [n for n, ok, _ in got if not ok]


def test_final_state_follows_perturbed_restore_point(tmp_path):
    rp2 = build_real_rp(tmp_path / "rp2", perturb=True)
    got = co.final_state_13(rp2, actual_from_rp(rp2))
    assert all(ok for _, ok, _ in got), got
    # 用真值臂的 actual 对 perturb 恢复点⇒须红（证期望值确从恢复点派生）
    rp1 = build_real_rp(tmp_path / "rp1")
    got = co.final_state_13(rp2, actual_from_rp(rp1))
    assert not all(ok for _, ok, _ in got)


# ── 2 次恢复事件各自须过 verify 全档全绿 ──
# ★B-new1 修批同批同步：本组五案原钉 VERIFY_V2（23 项弱仪器）⇒改钉执行期权威 VERIFY_V3
#   （24 项）。**判据未弱化**：五案仍分别断言 全绿正控／green 少一项／rc≠0／缺事件／多事件，
#   只换仪器路径这一处；另增「喂 v2 须红」负控（见本节末）把旧弱仪器永久堵死。

def test_required_restore_events_are_two_named_windows():
    assert co.REQUIRED_RESTORE_EVENTS == ["W1b", "W4cd"]


def test_restore_events_green_when_both_pass():
    n = rs.expected_verify_items(VERIFY_V3)
    ev = [{"window": "W1b", "rc": 0, "items": n, "green": n},
          {"window": "W4cd", "rc": 0, "items": n, "green": n}]
    ok, _ = co.check_restore_events(ev, VERIFY_V3)
    assert ok is True


def test_restore_events_red_when_one_not_all_green():
    n = rs.expected_verify_items(VERIFY_V3)
    ev = [{"window": "W1b", "rc": 0, "items": n, "green": n},
          {"window": "W4cd", "rc": 0, "items": n, "green": n - 1}]
    ok, why = co.check_restore_events(ev, VERIFY_V3)
    assert ok is False
    assert "W4cd" in why


def test_restore_events_red_when_nonzero_rc():
    n = rs.expected_verify_items(VERIFY_V3)
    ev = [{"window": "W1b", "rc": 1, "items": n, "green": n},
          {"window": "W4cd", "rc": 0, "items": n, "green": n}]
    ok, _ = co.check_restore_events(ev, VERIFY_V3)
    assert ok is False


def test_restore_events_red_when_event_missing():
    n = rs.expected_verify_items(VERIFY_V3)
    ev = [{"window": "W1b", "rc": 0, "items": n, "green": n}]
    ok, why = co.check_restore_events(ev, VERIFY_V3)
    assert ok is False
    assert "W4cd" in why


def test_restore_events_red_when_extra_unplanned_event():
    n = rs.expected_verify_items(VERIFY_V3)
    ev = [{"window": w, "rc": 0, "items": n, "green": n}
          for w in ("W1b", "W4cd", "W3")]
    ok, _ = co.check_restore_events(ev, VERIFY_V3)
    assert ok is False


# ── §2.2 第7条 分类连续态断言（时点甲/乙・类Ⅰ/Ⅱ・具名比较臂） ──

def test_continuity_table_four_transitions_one_class_I_three_class_II():
    assert len(co.CONTINUITY) == 4
    assert [r["transition"] for r in co.CONTINUITY] == [
        "W1a→W1b", "W2fg→W3", "W3→W4ab", "W4ab→W4cd"]
    assert sum(1 for r in co.CONTINUITY if r["cls"] == "I") == 1
    assert sum(1 for r in co.CONTINUITY if r["cls"] == "II") == 3


def test_class_II_rows_do_not_apply_pid_assertion():
    for r in co.CONTINUITY:
        if r["cls"] == "II":
            assert r["pid_applies"] is False, r["transition"]
        else:
            assert r["pid_applies"] is True


def test_w4cd_compare_base_is_named_A1_not_B1():
    row = co.row_for("W4ab→W4cd")
    assert "A1" in row["yi_base"]
    assert "W4ab步2" in row["yi_base"]
    assert row["prev_arm"].startswith("W4ab步3")     # 时点甲基＝末在跑臂 B1
    assert "B1" in row["prev_arm"]


def test_jia_class_I_positive_same_process():
    ok, _ = co.continuity_jia("W1a→W1b", readings(), readings(), prev_arm_pid=181)
    assert ok is True


def test_jia_class_I_red_when_pid_changed():
    ok, why = co.continuity_jia("W1a→W1b", readings(), readings(pid1=999),
                                prev_arm_pid=181)
    assert ok is False
    assert "pid" in why.lower()


def test_jia_class_I_red_when_prev_arm_pid_missing():
    # 缺读数不得当相等（plan v7 :269）
    ok, _ = co.continuity_jia("W1a→W1b", readings(), readings(), prev_arm_pid=None)
    assert ok is False


def test_jia_class_I_red_when_restart_count_increased():
    ok, why = co.continuity_jia("W1a→W1b", readings(), readings(restart_count=1),
                                prev_arm_pid=181)
    assert ok is False
    assert "RestartCount" in why


def test_jia_class_II_positive_even_though_pid_will_change_later():
    # 类Ⅱ时点甲只作窗内自崩检测：本窗臂起臂后→本窗末同进程即绿
    ok, _ = co.continuity_jia("W2fg→W3", readings(), readings())
    assert ok is True


def test_jia_class_II_does_not_apply_prev_window_pid_assertion():
    # ★类Ⅱ不套①：即使给了前窗 pid 且不等，也不得据此判红（进程必重建属计划内）
    ok, _ = co.continuity_jia("W2fg→W3", readings(), readings(), prev_arm_pid=1)
    assert ok is True


def test_jia_class_II_red_when_window_end_pid_differs_from_own_arm_start():
    ok, _ = co.continuity_jia("W2fg→W3", readings(), readings(pid1=777))
    assert ok is False


def test_jia_red_when_reading_missing():
    a = readings()
    del a["pid1"]
    ok, _ = co.continuity_jia("W2fg→W3", a, readings())
    assert ok is False


def test_jia_red_when_restart_count_reading_missing():
    a = readings()
    del a["restart_count"]
    ok, _ = co.continuity_jia("W3→W4ab", readings(), a)
    assert ok is False


def test_yi_positive_same_flag_transition():
    ok, _ = co.continuity_yi("W2fg→W3", readings(hc_tp_env="1"),
                             readings(hc_tp_env="1", pid1=999))
    assert ok is True


def test_yi_positive_declared_flag_switch():
    ok, _ = co.continuity_yi("W3→W4ab", readings(hc_tp_env="1"),
                             readings(hc_tp_env="0", pid1=999))
    assert ok is True


def test_yi_does_not_compare_pid_for_class_II():
    ok, _ = co.continuity_yi("W4ab→W4cd", readings(), readings(pid1=12345))
    assert ok is True


def test_yi_red_when_digest_differs():
    ok, why = co.continuity_yi("W2fg→W3", readings(),
                               readings(digest="sha256:" + "b" * 64))
    assert ok is False
    assert "digest" in why


def test_yi_red_when_argv_differs():
    ok, _ = co.continuity_yi("W2fg→W3", readings(),
                             readings(argv=["vllm", "serve", "m"]))
    assert ok is False


def test_yi_red_when_argv_order_differs():
    a = readings()["argv"]
    ok, _ = co.continuity_yi("W2fg→W3", readings(),
                             readings(argv=list(reversed(a))))
    assert ok is False


def test_yi_red_when_same_flag_transition_env_differs():
    ok, _ = co.continuity_yi("W2fg→W3", readings(hc_tp_env="1"),
                             readings(hc_tp_env="0"))
    assert ok is False


def test_yi_red_when_declared_switch_env_not_switched():
    ok, _ = co.continuity_yi("W3→W4ab", readings(hc_tp_env="1"),
                             readings(hc_tp_env="1"))
    assert ok is False


def test_yi_red_when_kv_differs():
    ok, _ = co.continuity_yi("W2fg→W3", readings(), readings(kv_tokens=1))
    assert ok is False


def test_yi_red_when_concurrency_differs_beyond_tolerance():
    ok, _ = co.continuity_yi("W2fg→W3", readings(), readings(concurrency=2.0))
    assert ok is False


def test_yi_red_when_source_column_differs():
    ok, _ = co.continuity_yi("W2fg→W3", readings(), readings(local_path="/tmp/x"))
    assert ok is False


def test_yi_red_when_mem_differs():
    ok, _ = co.continuity_yi("W2fg→W3", readings(), readings(mem_mib=[1] * 8))
    assert ok is False


def test_yi_red_when_throttle_differs():
    ok, _ = co.continuity_yi("W2fg→W3", readings(),
                             readings(throttle=["0x1"] * 8))
    assert ok is False


def test_yi_red_when_reading_missing():
    a = readings()
    del a["kv_tokens"]
    ok, _ = co.continuity_yi("W2fg→W3", readings(), a)
    assert ok is False


def test_yi_red_when_base_reading_missing():
    a = readings()
    del a["digest"]
    ok, _ = co.continuity_yi("W2fg→W3", a, readings())
    assert ok is False


def test_unknown_transition_is_rejected():
    with pytest.raises(KeyError):
        co.row_for("W0d→W2fg")     # plan v7 :271 明写不属本条适用面


def test_out_of_scope_transitions_named():
    # W0d→W2fg 与 W1b→W0b 不属第7条适用面（plan v7 :271）
    assert "W0d→W2fg" in co.OUT_OF_SCOPE
    assert "W1b→W0b" in co.OUT_OF_SCOPE


# ── P0-6：VLLM_ALLOW_INSECURE_SERIALIZATION=1 载体具名＋收口清除门（N17） ──

def test_diagnostic_env_carrier_is_named():
    c = co.DIAGNOSTIC_CARRIER
    assert co.DIAGNOSTIC_ENV_KEY == "VLLM_ALLOW_INSECURE_SERIALIZATION"
    assert c["value"] == "1"
    assert c["segment"] == "W2fg 步2 起 flag-off 诊断臂"
    assert "起臂" in c["script"]
    assert c["upstream"] == "14-实现计划-P1-HC切分-20261117-v4.md:3827"
    assert "仅诊断" in c["scope"]
    assert "行48" in c["scope"]
    assert c["not_verifiable"] is False
    assert c["clear_segment"]


@pytest.mark.parametrize("old", [True, "False", 0, None])
def test_diagnostic_carrier_not_verifiable_predicate_rejects_old_values(old):
    # 负控（钉旧值须红）：裁47§三 已解除「是否须另起独立诊断容器」的 NOT-VERIFIABLE
    #   （诊断臂＝新镜像臂本身）⇒本断言须严格 is False，旧值/近似值一律不得放行。
    def predicate(carrier):
        return carrier["not_verifiable"] is False

    assert predicate(co.DIAGNOSTIC_CARRIER) is True      # 正控：现态
    assert predicate(dict(co.DIAGNOSTIC_CARRIER, not_verifiable=old)) is False


def test_diagnostic_env_absent_at_closeout_positive(rp):
    sealed = rp.expectations()["env_keys"]
    ok, _ = co.assert_diagnostic_env_cleared(sealed, sealed)
    assert ok is True


def test_diagnostic_env_present_at_closeout_is_red(rp):
    sealed = rp.expectations()["env_keys"]
    live = list(sealed) + [co.DIAGNOSTIC_ENV_KEY]
    ok, why = co.assert_diagnostic_env_cleared(live, sealed)
    assert ok is False
    assert co.DIAGNOSTIC_ENV_KEY in why


def test_closeout_env_key_set_drift_is_red(rp):
    sealed = rp.expectations()["env_keys"]
    ok, _ = co.assert_diagnostic_env_cleared(sealed[:-1], sealed)
    assert ok is False


def test_closeout_env_missing_reading_is_red(rp):
    ok, _ = co.assert_diagnostic_env_cleared(None, rp.expectations()["env_keys"])
    assert ok is False


def test_diagnostic_env_not_in_sealed_restore_point(rp):
    assert co.DIAGNOSTIC_ENV_KEY not in rp.expectations()["env_keys"]


def test_set_row_env_is_not_the_diagnostic_carrier():
    # 推导链：整档派生每次只改声明的一处⇒flag-on 诊断臂须同时 HC_TP=1 与诊断 env=1（两处）
    # ⇒不可由「只改一处」的唯一切换载体承载⇒载体必在起臂段（具名・本单写入面外）
    assert co.DIAGNOSTIC_CARRIER["script"] != "tools/hc_tp_set_row_env.sh"


# ── B-new1 修批④：check_restore_events 同根修（拒绝 <24 项事件与弱仪器） ──

def test_restore_events_reject_weak_v2_instrument():
    # ★负控①：喂 v2（23 项）路径＋23 项全绿事件 ⇒ 须红（原态返回 True＝漏第24项 DB 源口径门）
    ev = [{"window": "W1b", "rc": 0, "items": 23, "green": 23},
          {"window": "W4cd", "rc": 0, "items": 23, "green": 23}]
    ok, why = co.check_restore_events(ev, VERIFY_V2)
    assert ok is False
    assert why


def test_restore_events_reject_23_item_events_even_with_v3_path():
    # 负控②：仪器对了但事件只报 23 项 ⇒ 仍须红（项数须恰等于仪器件派生值）
    ev = [{"window": "W1b", "rc": 0, "items": 23, "green": 23},
          {"window": "W4cd", "rc": 0, "items": 24, "green": 24}]
    ok, why = co.check_restore_events(ev, VERIFY_V3)
    assert ok is False
    assert "W1b" in why


def test_restore_events_missing_instrument_is_red_not_exception(tmp_path):
    # 负控③：仪器件缺件 ⇒ 返回红判据（不得抛异常逃掉・缺读数不得当相等）
    ev = [{"window": "W1b", "rc": 0, "items": 24, "green": 24},
          {"window": "W4cd", "rc": 0, "items": 24, "green": 24}]
    ok, why = co.check_restore_events(ev, tmp_path / "无此仪器.py")
    assert ok is False
    assert why


def test_check_restore_events_derives_item_count_not_hardcoded():
    # 不弱化核：项数仍由 rs.expected_verify_items 派生，本函数不得另写 23/24 字面量
    tree = ast.parse(pathlib.Path(co.__file__).read_text(encoding="utf-8"))
    fns = [n for n in ast.walk(tree)
           if isinstance(n, ast.FunctionDef) and n.name == "check_restore_events"]
    assert len(fns) == 1
    lits = sorted({c.value for c in ast.walk(fns[0])
                   if isinstance(c, ast.Constant) and type(c.value) is int})
    assert 23 not in lits and 24 not in lits, lits
    assert any(isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute)
               and c.func.attr == "expected_verify_items"
               for c in ast.walk(fns[0])), "项数不再由仪器件派生"


# ── W-new3 修批（裁51§二 收窄＝只许接线・不许删） ──
# 推导链：assert_diagnostic_env_cleared 原生产侧零调用点；审查实证「封存亦含诊断键」臂
#   env_keys 项绿而该函数红 ⇒ 它有键集全等不具备的残余判别力，删它会丢门。
#   接线宿主＝final_state_13 的 env_keys 项（**合取**：sorted 全等 ∧ 诊断键门），
#   故 13 项名实相符不变、且判别力只增不减。

def test_diagnostic_env_cleared_is_wired_into_final_state_13():
    tree = ast.parse(pathlib.Path(co.__file__).read_text(encoding="utf-8"))
    fns = [n for n in ast.walk(tree)
           if isinstance(n, ast.FunctionDef) and n.name == "final_state_13"]
    assert len(fns) == 1
    calls = [c for c in ast.walk(fns[0]) if isinstance(c, ast.Call)
             and ((isinstance(c.func, ast.Name)
                   and c.func.id == "assert_diagnostic_env_cleared")
                  or (isinstance(c.func, ast.Attribute)
                      and c.func.attr == "assert_diagnostic_env_cleared"))]
    assert calls, "assert_diagnostic_env_cleared 仍无生产调用点（只接线不删・裁51§二）"


def test_final_state_13_red_when_sealed_also_contains_diagnostic_key(tmp_path):
    # ★决定性负控臂：封存 env 亦含诊断键 ⇒ live==sealed 使等号成立（单靠键集全等会绿）
    rp_diag = build_real_rp(tmp_path / "rp-diag",
                            extra_env={co.DIAGNOSTIC_ENV_KEY: "1"})
    a = actual_from_rp(rp_diag)
    assert co.DIAGNOSTIC_ENV_KEY in a["env_keys"], "臂前提不成立：封存未含诊断键"
    got = co.final_state_13(rp_diag, a)
    assert len(got) == 13, "接线不得改变期末 13 项名实相符"
    assert "env_keys" in [n for n, ok, _ in got if not ok], got


def test_final_state_13_env_keys_duplicate_sensitivity_not_weakened(rp):
    # 不弱化核：不得以 set 全等替换 sorted 全等（重复键须仍红）
    sealed = rp.expectations()["env_keys"]
    a = actual_from_rp(rp, env_keys=list(sealed) + [sealed[0]])
    got = co.final_state_13(rp, a)
    assert "env_keys" in [n for n, ok, _ in got if not ok]


def test_final_state_13_env_keys_positive_still_green(rp):
    # 正控：正常臂（封存不含诊断键・live==sealed）⇒ env_keys 仍绿（证接线非恒假红）
    got = co.final_state_13(rp, actual_from_rp(rp))
    assert dict((n, ok) for n, ok, _ in got)["env_keys"] is True


# ── 新W②：list 型项值为 None ⇒ 返回红项而非抛 TypeError（口径与 cmp_str 一致） ──

@pytest.mark.parametrize("key", ["mem_mib", "argv", "env_keys", "row_ids"])
def test_final_state_13_list_none_is_red_item_not_exception(rp, key):
    a = actual_from_rp(rp)
    a[key] = None
    got = co.final_state_13(rp, a)
    assert len(got) == 13
    assert key in [n for n, ok, _ in got if not ok], got


@pytest.mark.parametrize("key", ["mem_mib", "argv", "env_keys", "row_ids"])
def test_final_state_13_list_missing_key_still_red(rp, key):
    # 不弱化核：原「键不在即红」口径须保留（None 守卫不得把它放宽）
    a = actual_from_rp(rp)
    del a[key]
    got = co.final_state_13(rp, a)
    assert len(got) == 13
    assert key in [n for n, ok, _ in got if not ok], got


def test_final_state_13_local_path_none_is_legitimate_reading(rp):
    # 口径辨明（**不得改**）：源口径 local_path 原值就是 NULL ⇒ None 是合法读数非缺读数；
    #   list 型项的 None 守卫不得泄漏到源口径四列（否则造恒假红・与 B6 恒真门同族反向）
    got = co.final_state_13(rp, actual_from_rp(rp, local_path=None))
    assert all(ok for _, ok, _ in got), got
    assert "只改声明的一处" in co.DIAGNOSTIC_CARRIER["why_not_set_row_env"]


# ── B-new1011 修批（裁82§三）：口径分层三处・配置面/平台面**分列**负控＋显存±64对齐 ──
# 推导链：真停真恢复后 PID 必变、端口由 GPUStack 实例池在 model_instances 重分配⇒原「13 项
#   逐字含 PID/端口＋显存零容差」结构性不可达（重跑v2 实证 10/13 红[mem_mib,port,argv]・
#   argv 逐 token 穷尽证差异恰位置0 PID＋位置33 端口值）。本组按三层分别钉判别力：
#   ①配置面 25 项真篡改仍红 ②平台面注入不算配置红、但两独立现读源须一致 ③显存±64 对齐
#   verify 第16项（G-5 差 1322 仍红・**不放宽**）。

def test_real_shape_fixture_has_pid_and_port_tail(rp):
    """夹具升级自证：真形制 36 token・首 token 为 PID・尾段含 --port（否则平台面臂无意义）。"""
    av = rp.argv()
    assert len(av) == 36
    assert av[0] == str(REAL_PID) and av[0].isdigit()
    assert av[32] == "--port" and av[33] == str(rp.port())
    assert av[5:30] == rp.backend_parameters()


def test_final_state_platform_reassignment_is_green(rp):
    """①正控（口径修正意图）：PID 变＋端口两源同变⇒配置面与平台面均绿⇒13/13。"""
    live = with_platform(rp.argv(), pid=3896543, port=40000)
    got = co.final_state_13(rp, actual_from_rp(rp, argv=live, port=40000))
    assert len(got) == 13
    assert all(ok for _, ok, _ in got), got


def test_final_state_config_face_tamper_is_red(rp):
    """②负控：配置面 25 项内真篡改（TP8→4）⇒argv 红（口径修正非弱化）。"""
    av = rp.argv()
    i = av.index("--tensor-parallel-size=8")
    live = list(av)
    live[i] = "--tensor-parallel-size=4"
    got = co.final_state_13(rp, actual_from_rp(rp, argv=live))
    bad = [(n, d) for n, ok, d in got if not ok]
    assert "argv" in [n for n, _ in bad]
    assert str(i) in dict(bad)["argv"], "红项 detail 须具名不等位置"


@pytest.mark.parametrize("pos", [4, 30, 31, 34, 35])
def test_final_state_non_platform_token_tamper_is_red(rp, pos):
    """③不弱化负控：块外**非平台面** token（模型路径/--host 旗标与值/served-model-name）仍逐字核。"""
    live = list(rp.argv())
    live[pos] = "TAMPERED"
    got = co.final_state_13(rp, actual_from_rp(rp, argv=live))
    assert "argv" in [n for n, ok, _ in got if not ok]


def test_final_state_port_requires_two_live_sources_agree(rp):
    """④平台面负控：DB 现读与 cmdline 现读不一致⇒port 红（证非自比恒真）。"""
    live = with_platform(rp.argv(), port=40000)
    got = co.final_state_13(rp, actual_from_rp(rp, argv=live, port=40001))
    d = dict((n, (ok, det)) for n, ok, det in got)
    assert d["port"][0] is False
    assert "40001" in d["port"][1] and "40000" in d["port"][1]
    # 反向臂：DB 跟着漂而 cmdline 未漂⇒仍红（证两源独立・不是只看一侧）
    got2 = co.final_state_13(rp, actual_from_rp(rp, port=40000))
    assert dict((n, ok) for n, ok, _ in got2)["port"] is False


@pytest.mark.parametrize("drop", ["port", "argv"])
def test_final_state_port_missing_reading_is_red(rp, drop):
    """⑤缺读数不得当相等：两现读源缺任一⇒port 红。"""
    a = actual_from_rp(rp)
    del a[drop]
    got = co.final_state_13(rp, a)
    assert "port" in [n for n, ok, _ in got if not ok]


def test_final_state_port_none_is_red(rp):
    got = co.final_state_13(rp, actual_from_rp(rp, port=None))
    assert "port" in [n for n, ok, _ in got if not ok]


@pytest.mark.parametrize("delta,green", [(0, True), (64, True), (-64, True),
                                         (65, False), (-65, False), (-1322, False)])
def test_mem_tolerance_aligned_with_verify_item16(rp, delta, green):
    """⑥显存±64 边界六档（与 verify 第16项同口径・对齐非放宽）：G-5 差 1322 仍红。"""
    mem = [m + delta for m in rp.mem_baseline_mib()]
    got = co.final_state_13(rp, actual_from_rp(rp, mem_mib=mem))
    assert dict((n, ok) for n, ok, _ in got)["mem_mib"] is green


def test_mem_card_count_must_be_eight_both_sides(rp):
    """⑦卡数口径与 verify v3:381 对齐（两侧须恰 8）⇒7 卡红。"""
    got = co.final_state_13(rp, actual_from_rp(rp, mem_mib=[rp.mem_baseline_mib()[0]] * 7))
    assert dict((n, ok) for n, ok, _ in got)["mem_mib"] is False


def test_mem_illegal_form_is_red_not_exception(rp):
    """⑧非法形制须返回红项而非抛异常（编排器要拿得到逐项红清单）。"""
    got = co.final_state_13(rp, actual_from_rp(rp, mem_mib=["x"] * 8))
    assert dict((n, ok) for n, ok, _ in got)["mem_mib"] is False


def test_mem_tol_constant_matches_verify_v3_ast():
    """⑨跨载体同口径门（两存沿 CONC_TOL 先例・防单侧漂移）＋G-5 未闭值不得放宽。"""
    def predicate(src_text, tool_val):
        tree = ast.parse(src_text)
        vals = [n.value.value for n in ast.walk(tree)
                if isinstance(n, ast.Assign)
                and any(isinstance(t, ast.Name) and t.id == "MEM_TOL_MIB"
                        for t in n.targets)
                and isinstance(n.value, ast.Constant)]
        return len(vals) == 1 and vals[0] == tool_val

    real = VERIFY_V3.read_text(encoding="utf-8")
    assert predicate(real, co.MEM_TOL_MIB) is True        # 正控：现态两存全等
    assert co.MEM_TOL_MIB == 64                           # G-5 未闭⇒不得为让第16项绿而放宽
    mutated = real.replace("MEM_TOL_MIB = 64", "MEM_TOL_MIB = 1400", 1)
    assert mutated != real, "负控替换未命中（仪器侧文本已变・须现读重派）"
    assert predicate(mutated, co.MEM_TOL_MIB) is False    # 负控①：仪器侧改值⇒门红
    assert predicate(real, co.MEM_TOL_MIB + 1) is False   # 负控②：本件侧改值⇒门红


def test_config_face_span_unique_anchor_fail_closed(rp):
    """⑩锚定门：唯一连续块⇒(5,30)；多锚/无锚/空⇒None（fail-closed・不盲切固定位置）。"""
    av, params = rp.argv(), rp.backend_parameters()
    assert co.config_face_span(av, params) == (5, 30)
    assert co.config_face_span(av[:5] + av[5:30] + av[5:30] + av[30:], params) is None
    assert co.config_face_span(av[:5] + av[6:30] + av[30:], params) is None
    assert co.config_face_span([], params) is None
    assert co.config_face_span(av, []) is None


def test_platform_face_positions_are_exactly_pid_and_port(rp):
    """⑪平台面恰两处（与重跑v2 逐 token 穷尽核结论全等）：PID(0)＋端口值(33)。"""
    av = rp.argv()
    span = co.config_face_span(av, rp.backend_parameters())
    assert co.platform_face_positions(av, span) == {0, 33}


def test_platform_face_scan_skips_config_block(tmp_path):
    """⑫不弱化负控：配置面块内 token 含 --port= 字样**不得被误剔**出断言（篡改它仍须红）。"""
    rp2 = build_real_rp(tmp_path / "rp-portlike")
    d = rp2.path
    base = json.loads((d / "row48-整档.json").read_text(encoding="utf-8"))
    params = list(base["backend_parameters"])
    j = params.index("--block-size=16")
    params[j] = "--block-size=16 --port=9999"
    base["backend_parameters"] = params
    (d / "row48-整档.json").write_text(json.dumps(base, ensure_ascii=False),
                                      encoding="utf-8")
    av = list(rp2.argv())
    av[5 + j] = params[j]
    (d / "engine-argv.json").write_text(json.dumps(av, ensure_ascii=False),
                                       encoding="utf-8")
    rp3 = rs.RestorePoint(d)
    span = co.config_face_span(rp3.argv(), rp3.backend_parameters())
    assert span == (5, 30)
    assert co.platform_face_positions(rp3.argv(), span) == {0, 33}
    live = list(rp3.argv())
    live[5 + j] = "--block-size=8 --port=9999"
    got = co.final_state_13(rp3, actual_from_rp(rp3, argv=live))
    assert "argv" in [n for n, ok, _ in got if not ok]


@pytest.mark.parametrize("form,expect", [
    (["--port", "40000"], "40000"), (["--port=40000"], "40000"),
    (["--port", "abc"], None), (["--port=abc"], None),
    (["--host", "1.2.3.4"], None), ([], None), (None, None)])
def test_cmdline_port_both_forms_and_fail_closed(form, expect):
    """⑬第二现读源取数：分离形制与 --port= 形制均取；非数字/缺旗标/缺读数⇒None。"""
    assert co.cmdline_port(form) == expect


def test_final_state_13_wires_layering_helpers():
    """⑭门3a 接线硬证：四个 helper 须真被 final_state_13 调用（函数存在≠被调用）。"""
    src = pathlib.Path(co.__file__).read_text(encoding="utf-8")

    def predicate(text):
        tree = ast.parse(text)
        fns = [n for n in ast.walk(tree)
               if isinstance(n, ast.FunctionDef) and n.name == "final_state_13"]
        if len(fns) != 1:
            return False
        called = {c.func.id for c in ast.walk(fns[0])
                  if isinstance(c, ast.Call) and isinstance(c.func, ast.Name)}
        return {"config_face_span", "platform_face_positions",
                "cmdline_port", "mem_within_tol"} <= called

    assert predicate(src) is True                          # 正控：现态四 helper 全接线
    # 负控＝真缺陷注入（四处各对应一种弱化写法）：盲切固定位置／硬编码平台面／端口自比恒真／
    #   显存恒真门。每处均**移除该调用**⇒门须红（证门非恒真・且钉住四种不得复发的写法）。
    for old, new in [
            ("span = config_face_span(sealed_argv, params)", "span = (5, 30)"),
            ("plat = platform_face_positions(sealed_argv, span)", "plat = {0, 33}"),
            ('port_cmd = cmdline_port(actual.get("argv"))', "port_cmd = str(port_db)"),
            ('mem_within_tol(mem_live, e["mem_baseline_mib"])', "True")]:
        mutated = src.replace(old, new, 1)
        assert mutated != src, "负控替换未命中：%s" % old
        assert predicate(mutated) is False, "注入缺陷后门仍绿＝恒真门：%s" % old


def test_final_state_13_item_names_unchanged(rp):
    """⑮13 项名实相符：项名与顺序须与改前全等（分层不得增删项）。"""
    names = [n for n, _, _ in co.final_state_13(rp, actual_from_rp(rp))]
    assert names == ["mem_mib", "port", "restart_policy", "digest", "argv", "env_keys",
                     "kv_tokens", "concurrency", "source", "local_path",
                     "model_scope_model_id", "huggingface_repo_id", "row_ids"]


def test_g5_red_is_named_not_relaxed(rp):
    """⑯G-5 具名登记：冷启空载 vs 热态 reserved 差 1322MiB/卡⇒mem_mib 红且 detail 具名容差与 G-5。"""
    got = co.final_state_13(rp, actual_from_rp(
        rp, mem_mib=[m - 1322 for m in rp.mem_baseline_mib()]))
    ok, det = [(o, d) for n, o, d in got if n == "mem_mib"][0]
    assert ok is False
    assert "64" in det and "G-5" in det
    assert co.MEM_TOL_MIB == 64


def test_module_docstring_names_three_layers_and_pending_gates():
    """⑰文档门：三层口径＋G-5 候实测＋卡4 候用户核可＋期末门不放行须具名在 docstring。"""
    for phrase in ("配置面", "平台面", "backend_parameters 25", "±64", "G-5",
                   "卡4", "期末门不放行", "冷启空载"):
        assert phrase in co.__doc__, phrase